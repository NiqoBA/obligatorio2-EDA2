import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import {
  assistantArtifacts,
  assistantConversations,
  auditLogs,
  commercialClaims,
  curriculumProposals,
  knowledgeCardVersions,
  knowledgeCards,
  learningPrograms,
  learningSessions,
  organizations,
  productMarkets,
  products,
  roleplayScenarios,
} from "@/db/schema";
import { createProductFromTask } from "@/modules/assistant/service";
import { contentAvailability, missingContent } from "@/modules/catalog/availability";
import { createProduct, listAccessibleScopes, requireScope, resolveScope } from "@/modules/catalog/service";
import { createClaimDraft, listApprovedClaims } from "@/modules/claims/service";
import { createConsultChat, listConsultChats } from "@/modules/learning/coach-consult";
import { previewCurriculumPublication, publishCurriculumProposal } from "@/modules/learning/program-service";
import { createScenario as createRoleplayScenario } from "@/modules/roleplay/scenario-service";
import { listCards } from "@/modules/cards/service";
import { recentActivity, teamTraining } from "@/modules/supervision/service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

let s: Scenario;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
});
afterAll(closeDb);

const scenarioInput = (productId: string, marketId: string) => ({
  productId,
  marketId,
  slug: `visita-${randomUUID().slice(0, 8)}`,
  title: "Visita de prueba",
  publicConfig: {
    specialty: "Oncología",
    physicianDisplayName: "Dra. Ficticia",
    physicianInitials: "DF",
    personalitySummary: "x",
    consultationContext: "x",
    priorProductKnowledge: "x",
    initialAttitude: "neutral" as const,
    explicitNeeds: [],
    visitObjective: "x",
    estimatedMinutes: 10,
    barriersVisible: [],
  },
  hiddenConfig: {
    personalityInternal: "x",
    hiddenNeeds: [],
    hiddenObjections: [],
    adoptionBarriers: [],
    knowledgeLimits: [],
    acceptableOutcomes: [],
    systemGuardrails: [],
  },
});

/** Approved, in-force, published card of a product × market (no AI involved). */
async function approvedCard(productId: string, marketId: string, title: string) {
  const db = getDb();
  const [c] = await db.insert(knowledgeCards).values({ organizationId: s.org.id, productId, marketId }).returning();
  const [v] = await db
    .insert(knowledgeCardVersions)
    .values({
      cardId: c!.id,
      versionNumber: 1,
      status: "approved",
      origin: "manual",
      title,
      mainConcept: title,
      introExplanation: title,
      advancedExplanation: "",
      difficulty: "basic",
      contentType: "scientific_evidence",
      usageClassification: "scientific_educational",
      reviewerId: s.manager2.userId,
      reviewedAt: new Date(),
      expiresAt: new Date(Date.now() + 86_400_000 * 300),
    })
    .returning();
  await db.update(knowledgeCards).set({ currentVersionId: v!.id, publishedVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
  return { cardId: c!.id, versionId: v!.id };
}

describe("multiproducto · catálogo y alcance verificado en el servidor", () => {
  it("un producto nuevo aparece como combinación propia; un mismo producto en dos mercados son dos combinaciones", async () => {
    const created = await createProduct(s.manager, { name: "Prueba Ficticia B", marketId: s.mx.id });
    expect(created.associated).toBe(false);
    const mine = await listAccessibleScopes(s.admin);
    expect(mine.map((x) => `${x.productName}·${x.marketCode}`)).toEqual(["HER2DX·CO", "HER2DX·MX", "Prueba Ficticia B·MX"]);
    // A manager of MX only sees MX combinations; CO is not offered.
    expect((await listAccessibleScopes(s.manager)).map((x) => `${x.productName}·${x.marketCode}`)).toEqual(["HER2DX·MX", "Prueba Ficticia B·MX"]);
  });

  it("un producto que ya existe en otro mercado se asocia (no se duplica) y queda auditado", async () => {
    const b = await createProduct(s.manager, { name: "Prueba Ficticia B", marketId: s.mx.id });
    // Same name, other case, other market (admin works in MX and CO).
    const again = await createProduct(s.admin, { name: "prueba ficticia b", marketId: s.co.id });
    expect(again).toMatchObject({ associated: true, product: { id: b.product.id } });
    const db = getDb();
    expect(await db.select().from(products).where(eq(products.organizationId, s.org.id))).toHaveLength(2);
    expect(await db.select().from(productMarkets).where(eq(productMarkets.productId, b.product.id))).toHaveLength(2);
    const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.action, "catalog.product_market_added"));
    expect(audit).toMatchObject({ entityId: b.product.id, marketId: s.co.id });
    // Already available there → conflict, nothing changes.
    await expect(createProduct(s.admin, { name: "Prueba Ficticia B", marketId: s.co.id })).rejects.toMatchObject({ code: "CONFLICT" });
    // A manager cannot add it to a market that is not theirs.
    await expect(createProduct(s.manager, { name: "Prueba Ficticia B", marketId: s.co.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("requireScope: producto de otra organización, no disponible en el mercado o mercado ajeno → rechazado", async () => {
    const db = getDb();
    const [otherOrg] = await db.insert(organizations).values({ name: "Otra", slug: `otra-${randomUUID()}` }).returning();
    const [foreign] = await db.insert(products).values({ organizationId: otherOrg!.id, slug: "ajeno", name: "Ajeno" }).returning();
    await db.insert(productMarkets).values({ productId: foreign!.id, marketId: s.mx.id });
    await expect(requireScope(s.manager, { productId: foreign!.id, marketId: s.mx.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const b = await createProduct(s.manager, { name: "Prueba Ficticia B", marketId: s.mx.id });
    // B exists only in MX: the CO combination is not valid even for the admin.
    await expect(requireScope(s.admin, { productId: b.product.id, marketId: s.co.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(requireScope(s.managerCo, { productId: s.product.id, marketId: s.mx.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(requireScope(s.manager, { productId: "x", marketId: s.mx.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await requireScope(s.manager, { productId: b.product.id, marketId: s.mx.id })).toMatchObject({ productName: "Prueba Ficticia B", marketLocale: "es-MX" });
    // Writes that receive the scope from a form use it: no scenario for an invalid combination.
    await expect(createRoleplayScenario(s.admin, scenarioInput(b.product.id, s.co.id))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createRoleplayScenario(s.manager, scenarioInput(foreign!.id, s.mx.id))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await db.select().from(roleplayScenarios)).toHaveLength(0);
  });

  it("selección guardada: primera combinación del catálogo al entrar; una ya no autorizada se informa como vencida", async () => {
    const first = await resolveScope(s.admin, {});
    expect(first).toMatchObject({ stale: false, current: { productName: "HER2DX", marketCode: "CO" } });
    const kept = await resolveScope(s.admin, { productId: s.product.id, marketId: s.mx.id });
    expect(kept).toMatchObject({ stale: false, current: { marketCode: "MX" } });
    // Rep of MX with a cookie pointing to CO (another combination, not authorized for them).
    const stale = await resolveScope(s.rep, { productId: s.product.id, marketId: s.co.id });
    expect(stale).toMatchObject({ stale: true, current: { marketCode: "MX" } });
    expect(stale!.all).toHaveLength(1);
  });

  it("Asistente · Agregar producto sin ningún producto previo: la conversación nace en el producto creado", async () => {
    const db = getDb();
    await db.delete(productMarkets);
    expect(await listAccessibleScopes(s.manager)).toEqual([]);
    const conversationId = randomUUID();
    const clientMessageId = randomUUID();
    const r = await createProductFromTask(s.manager, conversationId, null, { clientMessageId, name: "Primer Producto", countryCodes: ["MX"], internalDescription: "", categoryId: null });
    expect(r.artifacts[0]).toMatchObject({ kind: "product", associated: false, product: { name: "Primer Producto" } });
    const [conv] = await db.select().from(assistantConversations).where(eq(assistantConversations.id, conversationId));
    const [created] = await db.select().from(products).where(eq(products.name, "Primer Producto"));
    expect(conv).toMatchObject({ productId: created!.id, marketId: s.mx.id });
    // Retry with the same client id: same answer, no second product, no artifact rows.
    const again = await createProductFromTask(s.manager, conversationId, null, { clientMessageId, name: "Primer Producto", countryCodes: ["MX"], internalDescription: "", categoryId: null });
    expect(again.messages.map((m) => m.id)).toEqual(r.messages.map((m) => m.id));
    expect(await db.select().from(products).where(eq(products.name, "Primer Producto"))).toHaveLength(1);
    expect(await db.select().from(assistantArtifacts)).toHaveLength(0);
    expect(r.messages[1]!.content).toContain("[Seleccionar este producto](/gerente/asistente/tarea?tipo=ir");
  });
});

describe("multiproducto · los módulos no mezclan productos ni mercados", () => {
  it("dos productos en el mismo mercado: fichas, Coach, actividad y capacitación separados", async () => {
    const b = (await createProduct(s.manager, { name: "Prueba Ficticia B", marketId: s.mx.id })).product;
    const a = { productId: s.product.id, marketId: s.mx.id };
    const bScope = { productId: b.id, marketId: s.mx.id };
    const cardA = await approvedCard(a.productId, a.marketId, "Ficha de HER2DX");
    const cardB = await approvedCard(b.id, s.mx.id, "Ficha de B");
    expect((await listCards(s.manager, a)).map((c) => c.cardId)).toEqual([cardA.cardId]);
    expect((await listCards(s.manager, bScope)).map((c) => c.cardId)).toEqual([cardB.cardId]);

    // Coach chats keep the product × market they were started in.
    const chatA = await createConsultChat(s.rep, a);
    const chatB = await createConsultChat(s.rep, bScope);
    const db = getDb();
    const rows = await db.select({ id: learningSessions.id, productId: learningSessions.productId }).from(learningSessions);
    expect(rows.find((r) => r.id === chatA.id)!.productId).toBe(a.productId);
    expect(rows.find((r) => r.id === chatB.id)!.productId).toBe(b.id);
    // A chat with activity is listed only under its own product.
    await db.update(learningSessions).set({ title: "Consulta A", lastMessageAt: new Date() }).where(eq(learningSessions.id, chatA.id));
    expect((await listConsultChats(s.rep, a)).map((c) => c.id)).toContain(chatA.id);
    expect((await listConsultChats(s.rep, bScope)).map((c) => c.id)).not.toContain(chatA.id);

    const tA = (await teamTraining(s.manager, a, [s.rep.userId])).get(s.rep.userId)!;
    const tB = (await teamTraining(s.manager, bScope, [s.rep.userId])).get(s.rep.userId)!;
    expect(tA.coachLastAt).not.toBeNull();
    expect(tA.plan).toBeNull();
    expect(tB.roleplays.completed).toBe(0);

    // Dashboard activity: an audited card event of A never appears under B.
    await getDb().insert(auditLogs).values({ organizationId: s.org.id, actorId: s.manager.userId, action: "card.approved", entityType: "knowledge_card", entityId: cardA.cardId, marketId: s.mx.id, metadata: {} });
    expect(await recentActivity(s.manager, a)).toHaveLength(1);
    expect(await recentActivity(s.manager, bScope)).toHaveLength(0);

    // Availability (representative screens of a new product).
    const avB = await contentAvailability(s.rep, bScope);
    expect(avB).toEqual({ cards: 1, program: false, diagnostic: false, scenarios: 0 });
    expect(missingContent(avB)).toEqual(["el programa de capacitación", "el diagnóstico", "los escenarios de práctica"]);
  });

  it("un producto en dos mercados: mensajes aprobados en el idioma de cada mercado, sin cruzarse", async () => {
    const mxClaim = await createClaimDraft(s.admin, { productId: s.product.id, marketId: s.mx.id, claimCode: "MX-01", exactText: "Texto MX" });
    const coClaim = await createClaimDraft(s.admin, { productId: s.product.id, marketId: s.co.id, claimCode: "CO-01", exactText: "Texto CO" });
    const db = getDb();
    const [rowCo] = await db.select().from(commercialClaims).where(eq(commercialClaims.id, coClaim.id));
    expect(rowCo!.locale).toBe("es-CO");
    await db.update(commercialClaims).set({ status: "approved", approvedAt: new Date() });
    const both = { ...s.admin };
    expect((await listApprovedClaims(both, { productId: s.product.id, marketId: s.mx.id })).map((c) => c.id)).toEqual([mxClaim.id]);
    expect((await listApprovedClaims(both, { productId: s.product.id, marketId: s.co.id })).map((c) => c.id)).toEqual([coClaim.id]);
  });

  it("Programa: la primera publicación de un producto nuevo crea su programa (sin tocar el de HER2DX)", async () => {
    await seedPedagogy(getDb(), { organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, actorId: s.admin.userId });
    const db = getDb();
    const her2dxPrograms = await db.select().from(learningPrograms).where(eq(learningPrograms.productId, s.product.id));
    const b = (await createProduct(s.manager, { name: "Prueba Ficticia B", marketId: s.mx.id })).product;
    const card = await approvedCard(b.id, s.mx.id, "Ficha B aprobada");
    const [p] = await db
      .insert(curriculumProposals)
      .values({
        organizationId: s.org.id,
        productId: b.id,
        marketId: s.mx.id,
        status: "draft",
        proposal: {
          sequenceNotes: "n",
          gaps: [],
          objectives: [
            { phaseCode: "fase-0", code: "B-01", title: "Objetivo B", description: "d", competencyKey: "biomarcadores", difficulty: "basic", prerequisiteCodes: [], cardIds: [card.cardId], suggestedExercises: [] },
          ],
        },
        createdById: s.manager.userId,
      })
      .returning();
    const preview = await previewCurriculumPublication(s.manager, p!.id);
    expect(preview).toMatchObject({ program: null, canPublish: true });
    const r = await publishCurriculumProposal(s.manager, p!.id, { confirm: true });
    const [prog] = await db.select().from(learningPrograms).where(and(eq(learningPrograms.productId, b.id), eq(learningPrograms.marketId, s.mx.id)));
    expect(prog).toMatchObject({ id: r.programId, title: "Programa Prueba Ficticia B · México", locale: "es-MX", status: "published" });
    expect(r.links).toBe(1);
    expect(await db.select().from(learningPrograms).where(eq(learningPrograms.productId, s.product.id))).toEqual(her2dxPrograms);
    expect((await contentAvailability(s.rep, { productId: b.id, marketId: s.mx.id })).program).toBe(true);
  });
});
