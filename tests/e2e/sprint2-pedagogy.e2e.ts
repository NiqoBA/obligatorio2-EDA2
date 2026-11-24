/**
 * Sprint 2 E2E against REAL Supabase + OpenAI (synthetic org only).
 *   RUN_SPRINT2_VALIDATE=1 pnpm test:e2e
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import {
  commercialClaims,
  competencyEvidence,
  competencyMastery,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeCategories,
  learningSessions,
  markets,
  organizations,
  productMarkets,
  products,
  userMarketAssignments,
  users,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import {
  answerDiagnosticItem,
  finishDiagnostic,
  getAttemptDetail,
  startOrResumeDiagnostic,
} from "@/modules/assessment/diagnostic-service";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { approveClaim, createClaimDraft, isClaimUsable, listApprovedClaims } from "@/modules/claims/service";
import { endCoachSession, replyInSession, startCoachSession } from "@/modules/learning/coach-service";
import { assertSafeForLlm } from "@/modules/learning/pii";
import { createLearningPlan } from "@/modules/learning/plan-service";
import { getAuthAdmin } from "@/modules/users/auth-admin";
import type { Actor } from "@/modules/auth/permissions";

const enabled = process.env.RUN_SPRINT2_VALIDATE === "1";
const run = randomUUID().slice(0, 8);

type UserBundle = { actor: Actor; authUserId: string; userId: string };

const ctx: {
  orgId: string;
  mxId: string;
  arId: string;
  productId: string;
  beginner: UserBundle;
  expert: UserBundle;
  manager: UserBundle;
  beginnerPlanId?: string;
  demoPlanId?: string;
  coachLatencyMs?: number;
  evidenceCount?: number;
} = {} as never;

async function makeUser(
  orgId: string,
  marketIds: string[],
  role: "representative" | "manager" | "admin",
  label: string,
): Promise<UserBundle> {
  const email = `s2-${label}-${run}@example.com`;
  const password = `${randomBytes(10).toString("base64url")}!a1`;
  const { id: authUserId } = await getAuthAdmin().createUser(email, password);
  const db = getDb();
  const [u] = await db
    .insert(users)
    .values({ authUserId, organizationId: orgId, email, name: `[S2] ${label}`, role })
    .returning();
  for (const marketId of marketIds) {
    await db.insert(userMarketAssignments).values({ userId: u!.id, marketId });
  }
  const actor = await loadActorByAuthUserId(authUserId);
  if (!actor) throw new Error("actor missing");
  return { actor, authUserId, userId: u!.id };
}

describe.skipIf(!enabled)("Sprint 2 · Supabase + OpenAI (sintético)", () => {
  beforeAll(async () => {
    if (!process.env.DATABASE_URL?.includes("supabase")) throw new Error("DATABASE_URL debe ser Supabase");
    if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY requerido");
    if (process.env.APP_ENV === "production") throw new Error("No en production");

    const db = getDb();
    const [org] = await db.insert(organizations).values({ name: `[S2-VAL] Org ${run}`, slug: `s2-val-${run}` }).returning();
    const [mx] = await db
      .insert(markets)
      .values({ organizationId: org!.id, code: "MX", name: "[S2] México sintético", locale: "es-MX" })
      .returning();
    const [ar] = await db
      .insert(markets)
      .values({ organizationId: org!.id, code: "AR", name: "[S2] Otro mercado", locale: "es-AR" })
      .returning();
    const [product] = await db
      .insert(products)
      .values({
        organizationId: org!.id,
        slug: `s2-synth-${run}`,
        name: "Ensayo Sintético S2 (no HER2DX)",
        internalDescription: "Producto ficticio de validación.",
      })
      .returning();
    await db.insert(productMarkets).values([
      { productId: product!.id, marketId: mx!.id },
      { productId: product!.id, marketId: ar!.id },
    ]);
    await db.insert(knowledgeCategories).values([{ organizationId: org!.id, slug: "fundamentos", name: "Fundamentos" }]);
    await seedPedagogy(db, {
      organizationId: org!.id,
      productId: product!.id,
      marketId: mx!.id,
      actorId: null,
    });

    Object.assign(ctx, {
      orgId: org!.id,
      mxId: mx!.id,
      arId: ar!.id,
      productId: product!.id,
      beginner: await makeUser(org!.id, [mx!.id], "representative", "beginner"),
      expert: await makeUser(org!.id, [mx!.id], "representative", "expert"),
      manager: await makeUser(org!.id, [mx!.id, ar!.id], "admin", "mgr"),
    });

    const [card] = await db
      .insert(knowledgeCards)
      .values({ organizationId: org!.id, productId: product!.id, marketId: mx!.id })
      .returning();
    const [ver] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: card!.id,
        versionNumber: 1,
        title: "Concepto sintético: marcador X",
        mainConcept: "El marcador X es una proteína ficticia usada solo en pruebas E2E.",
        introExplanation:
          "En capacitación sintética, el marcador X se describe como un receptor de superficie. Limitación: material de prueba sin evidencia clínica real.",
        advancedExplanation: "Limitación obligatoria: contenido sintético sin validez clínica.",
        limitations: ["Contenido sintético E2E — sin validez clínica"],
        difficulty: "basic",
        status: "approved",
        usageClassification: "scientific_educational",
        contentType: "scientific_evidence",
        origin: "manual",
        reviewerId: ctx.manager.userId,
        reviewedAt: new Date(),
        expiresAt: new Date(Date.now() + 180 * 86400000),
      })
      .returning();
    await db
      .update(knowledgeCards)
      .set({ publishedVersionId: ver!.id, currentVersionId: ver!.id })
      .where(eq(knowledgeCards.id, card!.id));
  }, 120_000);

  afterAll(async () => {
    for (const u of [ctx.beginner, ctx.expert, ctx.manager]) {
      if (u?.authUserId) await getAuthAdmin().deleteUser(u.authUserId).catch(() => undefined);
    }
    await closeDb();
  });

  it("claims: aislamiento mercado/idioma/vencimiento", async () => {
    const claimOk = await createClaimDraft(ctx.manager.actor, {
      productId: ctx.productId,
      marketId: ctx.mxId,
      locale: "es-MX",
      claimCode: `S2-OK-${run}`,
      exactText: "El Ensayo Sintético S2 es material de capacitación (texto aprobado de prueba).",
      allowedContext: "Capacitación interna",
      mandatoryLimitations: "No usar con médicos; sintético.",
    });
    await approveClaim(ctx.manager.actor, claimOk.id);

    const claimExpired = await createClaimDraft(ctx.manager.actor, {
      productId: ctx.productId,
      marketId: ctx.mxId,
      locale: "es-MX",
      claimCode: `S2-EXP-${run}`,
      exactText: "Claim vencido sintético",
      expiresAt: new Date(Date.now() - 86400000).toISOString(),
    });
    await approveClaim(ctx.manager.actor, claimExpired.id);
    await getDb()
      .update(commercialClaims)
      .set({ expiresAt: new Date(Date.now() - 86400000) })
      .where(eq(commercialClaims.id, claimExpired.id));

    const claimAr = await createClaimDraft(ctx.manager.actor, {
      productId: ctx.productId,
      marketId: ctx.arId,
      locale: "es-AR",
      claimCode: `S2-AR-${run}`,
      exactText: "Claim de otro mercado",
    });
    await approveClaim(ctx.manager.actor, claimAr.id);

    const approved = await listApprovedClaims(ctx.beginner.actor, {
      productId: ctx.productId,
      marketId: ctx.mxId,
      locale: "es-MX",
    });
    expect(approved.some((c) => c.claimCode === `S2-OK-${run}`)).toBe(true);
    expect(approved.some((c) => c.claimCode === `S2-EXP-${run}`)).toBe(false);
    expect(approved.some((c) => c.claimCode === `S2-AR-${run}`)).toBe(false);
    expect(isClaimUsable(claimAr, { productId: ctx.productId, marketId: ctx.mxId, locale: "es-MX" })).toBe(false);
  });

  it("diagnóstico principiante: inicio, omitidos, resultados, ruta personalizada", async () => {
    let attempt = await startOrResumeDiagnostic(ctx.beginner.actor, {
      productId: ctx.productId,
      marketId: ctx.mxId,
    });
    const resume = await startOrResumeDiagnostic(ctx.beginner.actor, {
      productId: ctx.productId,
      marketId: ctx.mxId,
    });
    expect(resume.attemptId).toBe(attempt.attemptId);

    await answerDiagnosticItem(ctx.beginner.actor, attempt.attemptId, {
      itemId: attempt.questions[0]!.id,
      selectedOptionIds: [attempt.questions[0]!.options[0]!.id],
    });
    await answerDiagnosticItem(ctx.beginner.actor, attempt.attemptId, {
      itemId: attempt.questions[1]!.id,
      skip: true,
      selectedOptionIds: [],
    });
    for (const q of attempt.questions.slice(2)) {
      await answerDiagnosticItem(ctx.beginner.actor, attempt.attemptId, {
        itemId: q.id,
        selectedOptionIds: [q.options[0]!.id],
      });
    }
    attempt = await finishDiagnostic(ctx.beginner.actor, attempt.attemptId);
    expect(attempt.status).toBe("completed");
    expect(attempt.results?.byCompetency.some((c) => c.itemsUnanswered > 0)).toBe(true);

    const plan = await createLearningPlan(ctx.beginner.actor, {
      productId: ctx.productId,
      marketId: ctx.mxId,
      route: "personalized",
      diagnosticAttemptId: attempt.attemptId,
    });
    expect(plan.route).toBe("personalized");
    ctx.beginnerPlanId = plan.id;
  });

  it("diagnóstico experto + desde cero conserva resultados; planes distintos", async () => {
    let ex = await startOrResumeDiagnostic(ctx.expert.actor, {
      productId: ctx.productId,
      marketId: ctx.mxId,
    });
    for (const q of ex.questions) {
      const correct = q.options.find((o) => o.id === "b")?.id ?? q.options[0]!.id;
      await answerDiagnosticItem(ctx.expert.actor, ex.attemptId, {
        itemId: q.id,
        selectedOptionIds: [correct],
      });
    }
    ex = await finishDiagnostic(ctx.expert.actor, ex.attemptId);
    expect(ex.status).toBe("completed");
    expect(ex.results?.overall ?? 0).toBeGreaterThanOrEqual(50);

    const scratch = await createLearningPlan(ctx.expert.actor, {
      productId: ctx.productId,
      marketId: ctx.mxId,
      route: "from_scratch",
      diagnosticAttemptId: ex.attemptId,
    });
    const after = await getAttemptDetail(ctx.expert.actor, ex.attemptId);
    expect(after.status).toBe("completed");
    expect(after.results).toBeTruthy();
    expect(scratch.route).toBe("from_scratch");
    expect(ctx.beginnerPlanId).toBeTruthy();
    expect(scratch.id).not.toBe(ctx.beginnerPlanId);
  });

  it("demo aislada de oficial", async () => {
    const demoAttempt = await startOrResumeDiagnostic(ctx.beginner.actor, {
      productId: ctx.productId,
      marketId: ctx.mxId,
      isDemo: true,
    });
    for (const q of demoAttempt.questions) {
      await answerDiagnosticItem(ctx.beginner.actor, demoAttempt.attemptId, {
        itemId: q.id,
        selectedOptionIds: [q.options[0]!.id],
      });
    }
    await finishDiagnostic(ctx.beginner.actor, demoAttempt.attemptId);
    const demoPlan = await createLearningPlan(ctx.beginner.actor, {
      productId: ctx.productId,
      marketId: ctx.mxId,
      route: "from_scratch",
      isDemo: true,
    });
    expect(demoPlan.isDemo).toBe(true);
    ctx.demoPlanId = demoPlan.id;
  });

  it("coach LLM real: PII, incorrecta, lateral, evidencia, resumen, demo", async () => {
    expect(ctx.beginnerPlanId).toBeTruthy();
    const t0 = Date.now();
    const session = await startCoachSession(ctx.beginner.actor, { planId: ctx.beginnerPlanId! });
    expect(session.status).toBe("active");

    await expect(
      replyInSession(ctx.beginner.actor, session.id, {
        text: "paciente María López García expediente #ABC-9999",
      }),
    ).rejects.toBeInstanceOf(DomainError);

    const wrong = await replyInSession(ctx.beginner.actor, session.id, {
      text: "Creo que HER2 es un tipo de quimioterapia intravenosa.",
    });
    const lastCoach = wrong.messages.filter((m) => m.role === "coach").at(-1)!;
    expect(lastCoach.content).not.toMatch(/Tuve un problema al generar la respuesta/);
    expect(wrong.messages.filter((m) => m.role === "coach").length).toBeGreaterThanOrEqual(2);
    ctx.coachLatencyMs = Date.now() - t0;

    await replyInSession(ctx.beginner.actor, session.id, {
      text: "Antes de seguir, ¿qué es un biomarcador predictivo en términos generales?",
    });
    await replyInSession(ctx.beginner.actor, session.id, {
      text: "Ok, volvamos: HER2 es un receptor en la superficie celular, no una quimioterapia.",
    });

    const evidence = await getDb()
      .select()
      .from(competencyEvidence)
      .where(and(eq(competencyEvidence.userId, ctx.beginner.userId), eq(competencyEvidence.isDemo, false)));
    ctx.evidenceCount = evidence.length;

    await endCoachSession(ctx.beginner.actor, session.id);
    const [ended] = await getDb().select().from(learningSessions).where(eq(learningSessions.id, session.id));
    expect(ended?.status).toBe("completed");
    expect(ended?.summary).toBeTruthy();

    const again = await startCoachSession(ctx.beginner.actor, { planId: ctx.beginnerPlanId! });
    expect(again.status).toBe("active");
    expect(again.id).not.toBe(session.id);

    expect(ctx.demoPlanId).toBeTruthy();
    const demoSession = await startCoachSession(ctx.beginner.actor, { planId: ctx.demoPlanId!, isDemo: true });
    await replyInSession(ctx.beginner.actor, demoSession.id, {
      text: "Explicame el marcador X con cuidado, sin inventar cifras.",
    });
    const demoMastery = await getDb()
      .select()
      .from(competencyMastery)
      .where(and(eq(competencyMastery.userId, ctx.beginner.userId), eq(competencyMastery.isDemo, true)));
    expect(demoMastery.length).toBe(0);

    expect(() => assertSafeForLlm("texto limpio sin PII")).not.toThrow();

    console.log(
      `[s2-e2e] coach_turn_window_ms≈${ctx.coachLatencyMs} evidence_rows=${ctx.evidenceCount} (LLM real; contenido sintético, no HER2DX clínico)`,
    );
  }, 300_000);
});
