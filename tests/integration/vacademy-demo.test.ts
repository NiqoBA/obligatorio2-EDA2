import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import {
  assessmentBlueprints,
  commercialClaims,
  knowledgeCardVersions,
  knowledgeCards,
  learningPrograms,
  roleplayScenarios,
  users,
} from "@/db/schema";
import { brandFor } from "@/lib/brand";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { withCompany } from "@/modules/branding/company";
import { getCardDetail, listCards } from "@/modules/cards/service";
import { contentAvailability } from "@/modules/catalog/availability";
import { listAccessibleScopes, requireScope } from "@/modules/catalog/service";
import { DEMO_ORG_SLUG, ensureDemoAccount, ensureDemoContent, ensureDemoTeam } from "@/modules/demo/vacademy";
import { getScenarioForManager, listPublishedScenarios } from "@/modules/roleplay/scenario-service";
import { listTeam } from "@/modules/supervision/service";
import type { AuthAccountStatus, AuthAdminGateway } from "@/modules/users/auth-admin";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

class FakeAuthAdmin implements AuthAdminGateway {
  accounts = new Map<string, AuthAccountStatus & { password?: string }>();
  async createUser(email: string, password: string) {
    const id = randomUUID();
    this.accounts.set(id, { id, email, password, emailConfirmedAt: new Date().toISOString(), lastSignInAt: null, bannedUntil: null });
    return { id };
  }
  async findUserByEmail(email: string) {
    return [...this.accounts.values()].find((a) => a.email === email) ?? null;
  }
  async getUser(id: string) {
    return this.accounts.get(id) ?? null;
  }
  async setPassword() {}
  async setBanned() {}
  async deleteUser(id: string) {
    this.accounts.delete(id);
  }
}

let s: Scenario;
let auth: FakeAuthAdmin;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  auth = new FakeAuthAdmin();
});
afterAll(closeDb);

async function demoActor(email = "demo@vacademy.test") {
  const acc = await ensureDemoAccount(email, { authAdmin: auth });
  return { acc, actor: (await loadActorByAuthUserId(acc.authUserId))! };
}

describe("demo V.Academy · cuenta y marca", () => {
  it("una sola cuenta: gerente de la organización de demo, marca V.Academy, contraseña temporal a cambiar", async () => {
    const { acc, actor } = await demoActor();
    expect(acc.created).toBe(true);
    expect(acc.temporaryPassword).toBeTruthy();
    expect(auth.accounts.size).toBe(1);
    const [row] = await getDb().select().from(users).where(eq(users.id, acc.userId));
    expect(row).toMatchObject({ role: "manager", uiBrand: "vacademy", mustChangePassword: true });
    expect(actor.brand).toBe("vacademy");
    expect(brandFor(actor).name).toBe("V.Academy");
    // Idempotent: same account, no new Auth user, no new password.
    const again = await ensureDemoAccount("DEMO@vacademy.test", { authAdmin: auth });
    expect(again).toMatchObject({ userId: acc.userId, created: false, temporaryPassword: null });
    expect(auth.accounts.size).toBe(1);
  });

  it("la marca depende de la cuenta (servidor), no del correo: las demás cuentas conservan SouthGenetics", async () => {
    expect(s.manager.brand ?? null).toBeNull();
    expect(brandFor(s.manager).name).toBe("SouthGenetics");
    expect(brandFor({ brand: "otra" }).name).toBe("SouthGenetics");
    expect(withCompany("Coach de SouthGenetics Sales Academy", "V.Academy")).toBe("Coach de V.Academy Sales Academy");
    expect(withCompany("Coach de SouthGenetics", "SouthGenetics")).toBe("Coach de SouthGenetics");
  });

  it("nunca convierte una cuenta real en la de demo", async () => {
    await expect(ensureDemoAccount(s.manager.email, { authAdmin: auth })).rejects.toMatchObject({ code: "CONFLICT" });
    await auth.createUser("ya-existe@vacademy.test", "x");
    await expect(ensureDemoAccount("ya-existe@vacademy.test", { authAdmin: auth })).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("demo V.Academy · contenido de ejemplo y aislamiento", () => {
  it("demo completa: fichas, programa, diagnóstico, escenarios (uno con voz), mensaje aprobado y equipo de ejemplo", async () => {
    const { acc, actor } = await demoActor();
    const r = await ensureDemoContent(acc.userId);
    await ensureDemoTeam();
    // Running it again does not duplicate anything.
    await ensureDemoContent(acc.userId);
    await ensureDemoTeam();
    const db = getDb();
    const scope = { productId: r.productId, marketId: r.marketId };
    expect(await db.select().from(knowledgeCards).where(eq(knowledgeCards.organizationId, r.orgId))).toHaveLength(6);
    expect((await listCards(actor, scope)).length).toBe(6);
    expect(await db.select().from(learningPrograms).where(eq(learningPrograms.organizationId, r.orgId))).toHaveLength(1);
    expect(await db.select().from(assessmentBlueprints).where(eq(assessmentBlueprints.organizationId, r.orgId))).toHaveLength(1);
    const scenarios = await db.select().from(roleplayScenarios).where(eq(roleplayScenarios.organizationId, r.orgId));
    expect(scenarios.map((x) => x.status)).toEqual(["published", "published"]);
    expect(scenarios.filter((x) => x.voiceConfig?.enabled)).toHaveLength(1);
    expect(await listPublishedScenarios(actor, scope)).toHaveLength(2);
    expect(await db.select().from(commercialClaims).where(and(eq(commercialClaims.organizationId, r.orgId), eq(commercialClaims.status, "approved")))).toHaveLength(1);
    expect(await contentAvailability(actor, scope)).toEqual({ cards: 6, program: true, diagnostic: true, scenarios: 2 });
    expect((await listTeam(actor, r.marketId)).map((t) => t.name)).toEqual(["Ana Ruiz (ejemplo)", "Bruno Sosa (ejemplo)"]);
    const v = await db.select().from(knowledgeCardVersions).innerJoin(knowledgeCards, eq(knowledgeCards.id, knowledgeCardVersions.cardId)).where(eq(knowledgeCards.organizationId, r.orgId));
    expect(v.every((x) => x.knowledge_card_versions.status === "approved")).toBe(true);
  });

  it("aislamiento: la cuenta de demo no alcanza nada de la organización real", async () => {
    const { acc, actor } = await demoActor();
    await ensureDemoContent(acc.userId);
    // Only the demo product × market.
    expect((await listAccessibleScopes(actor)).map((x) => x.productName)).toEqual(["Orvexa"]);
    // Real product / market / records: rejected by the server.
    await expect(requireScope(actor, { productId: s.product.id, marketId: s.mx.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(listCards(actor, { productId: s.product.id, marketId: s.mx.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(listTeam(actor, s.mx.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const [realCard] = await getDb().insert(knowledgeCards).values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id }).returning();
    await expect(getCardDetail(actor, realCard!.id)).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
    const [realScenario] = await getDb()
      .insert(roleplayScenarios)
      .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, slug: "real", title: "Real" })
      .returning();
    await expect(getScenarioForManager(actor, realScenario!.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // And the real organization does not see the demo.
    expect((await listAccessibleScopes(s.admin)).map((x) => x.productName)).not.toContain("Orvexa");
    const [org] = await getDb().select().from(users).where(eq(users.id, acc.userId));
    expect(org!.organizationId).not.toBe(s.org.id);
    expect(DEMO_ORG_SLUG).toBe("vacademy-demo");
  });
});
