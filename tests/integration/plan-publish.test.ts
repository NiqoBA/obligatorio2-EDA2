import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import {
  auditLogs,
  curriculumProposals,
  knowledgeCardVersions,
  knowledgeCards,
  learningPhases,
  learningProgramVersions,
  learningPrograms,
  planQuestions,
  products,
} from "@/db/schema";
import { createLearningPlan } from "@/modules/learning/plan-service";
import { getComplementaryPresentation, getPhasePresentation } from "@/modules/learning/study-service";
import type { PlanDraft } from "@/modules/plan/draft";
import { applyPlanOp, ensureEditableDraft } from "@/modules/plan/edit";
import { previewPlanPublication, publishPlan } from "@/modules/plan/publish";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

let s: Scenario;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  await getDb().update(products).set({ authoringMode: "plan" }).where(eq(products.id, s.product.id));
});
afterAll(closeDb);

const scope = () => ({ productId: s.product.id, marketId: s.mx.id });

async function pendingCard(title: string, mainConcept: string, o: { contentType?: "sop" | "pricing" | "product_information"; authorId?: string; base?: boolean } = {}) {
  const db = getDb();
  const [c] = await db
    .insert(knowledgeCards)
    .values({ organizationId: s.org.id, ...scope(), ...(o.base ? { scope: "base" as const, audienceMarketIds: [] } : {}) })
    .returning();
  const [v] = await db
    .insert(knowledgeCardVersions)
    .values({ cardId: c!.id, versionNumber: 1, status: "pending_review", origin: o.authorId ? "manager" : "ai_extraction", authorId: o.authorId ?? null, title, mainConcept, introExplanation: mainConcept, advancedExplanation: "", difficulty: "basic", contentType: o.contentType ?? "product_information", usageClassification: "pending_review" })
    .returning();
  await db.update(knowledgeCards).set({ currentVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
  return { cardId: c!.id, versionId: v!.id };
}

async function draft(phase0: string[], complementary: string[] = []) {
  const plan: PlanDraft = {
    mode: "plan",
    revision: 1,
    phases: [{ order: 0, title: "Conocé el producto", description: "Qué es y qué cubre." }],
    objectives: [{ phaseCode: "fase-0", code: "0.1", title: "Coberturas", description: "", competencyKey: "", difficulty: "basic", prerequisiteCodes: [], cardIds: phase0 }],
    complementaryCardIds: complementary,
    sequenceNotes: "",
    gaps: [],
    basedOnVersionId: null,
    slideEdits: phase0[0] ? { [`card:${phase0[0]}:1`]: { title: "Qué cubre el seguro" } } : {},
    extraSlides: [],
  };
  const [row] = await getDb()
    .insert(curriculumProposals)
    .values({ organizationId: s.org.id, ...scope(), status: "draft", proposal: plan as unknown as Record<string, unknown>, createdById: s.manager.userId })
    .returning();
  return row!.id;
}

async function version(cardId: string) {
  const db = getDb();
  const [c] = await db.select().from(knowledgeCards).where(eq(knowledgeCards.id, cardId));
  const [cur] = await db.select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, c!.currentVersionId!));
  return { card: c!, current: cur! };
}

describe("modo plan · publicar el plan aprueba su conocimiento", () => {
  it("una transacción: aprueba fases y complementario (autoaprobación registrada) y publica la versión con el diseño del plan", async () => {
    const a = await pendingCard("Cobertura de equipaje", "Cubre pérdida y demora de equipaje.");
    const m = await pendingCard("Cancelación", "Se cancela sin costo hasta 7 días antes.", { authorId: s.manager.userId });
    const c = await pendingCard("Asistencia", "Asistencia 24 horas en el exterior.");
    const id = await draft([a.cardId, m.cardId], [c.cardId]);

    const preview = await previewPlanPublication(s.manager, id);
    expect(preview).toMatchObject({ cards: 3, toApprove: 3, selfApprovals: 1, needsExpiry: 0, blockers: [] });
    const r = await publishPlan(s.manager, id, { confirm: true });
    expect(r).toMatchObject({ approved: 3, selfApproved: 1, versionNumber: 1 });

    for (const x of [a, m, c]) {
      const { card, current } = await version(x.cardId);
      expect(current.status).toBe("approved");
      expect(card.publishedVersionId).toBe(current.id);
    }
    const db = getDb();
    const [prog] = await db.select().from(learningPrograms).where(eq(learningPrograms.productId, s.product.id));
    const [ver] = await db.select().from(learningProgramVersions).where(eq(learningProgramVersions.id, prog!.publishedVersionId!));
    expect(ver!.planLayout).toMatchObject({ complementaryCardIds: [c.cardId], proposalId: id });
    const phases = await db.select().from(learningPhases).where(eq(learningPhases.programVersionId, ver!.id));
    expect(phases.map((p) => p.title)).toEqual(["Conocé el producto"]);
    const [p] = await db.select().from(curriculumProposals).where(eq(curriculumProposals.id, id));
    expect(p!.status).toBe("accepted");
    const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.action, "plan.published"));
    expect(audit!.metadata).toMatchObject({ approved: 3, selfApproved: [m.cardId], separationOfDutiesWaived: true });

    // Representatives: the published layout (slide title) and the plan's complementary section.
    await createLearningPlan(s.rep, { ...scope(), route: "from_scratch" });
    const phase = await getPhasePresentation(s.rep, scope(), 0);
    expect(phase.slides.some((x) => x.kind === "card" && x.cardTitle === "Qué cubre el seguro")).toBe(true);
    const comp = await getComplementaryPresentation(s.rep, scope());
    expect(comp.blocks[0]!.cards.map((x) => x.cardId)).toEqual([c.cardId]);
  });

  it("no publica con contradicciones sin responder ni con cambios por confirmar", async () => {
    const a = await pendingCard("Plazo", "El reintegro se acredita en 72 horas.");
    const b = await pendingCard("Reclamos", "Se paga en 72 horas.");
    const id = await draft([a.cardId, b.cardId]);
    const db = getDb();
    const [q] = await db
      .insert(planQuestions)
      .values({ organizationId: s.org.id, ...scope(), kind: "contradiction", question: "¿Cuál vale?", context: { cardVersionIds: [a.versionId] } })
      .returning();
    await expect(publishPlan(s.manager, id, { confirm: true })).rejects.toMatchObject({ code: "VALIDATION" });
    await db.update(planQuestions).set({ status: "answered" }).where(eq(planQuestions.id, q!.id));

    await applyPlanOp(s.manager, id, { op: "fact_change", cardId: a.cardId, oldFact: "72 horas", newFact: "5 días", statement: "son 5 días" });
    const preview = await previewPlanPublication(s.manager, id);
    expect(preview.blockers.join(" ")).toMatch(/por confirmar/);
    await expect(publishPlan(s.manager, id, { confirm: true })).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await version(a.cardId)).current.status).toBe("pending_review"); // nothing approved
  });

  it("contenido base: solo quien cubre todos los países del producto; precios: piden vigencia", async () => {
    const base = await pendingCard("Condiciones generales", "Aplican en todos los países.", { base: true });
    const id = await draft([base.cardId]);
    expect((await previewPlanPublication(s.manager, id)).blockers.join(" ")).toMatch(/todos los países/);
    await expect(publishPlan(s.manager, id, { confirm: true })).rejects.toMatchObject({ code: "VALIDATION" });

    const price = await pendingCard("Tarifa", "La tarifa anual es de USD 120.", { contentType: "pricing" });
    const id2 = await (async () => {
      await getDb().delete(curriculumProposals).where(eq(curriculumProposals.id, id));
      return draft([price.cardId]);
    })();
    expect((await previewPlanPublication(s.manager, id2)).needsExpiry).toBe(1);
    await expect(publishPlan(s.manager, id2, { confirm: true })).rejects.toMatchObject({ code: "VALIDATION" });
    await publishPlan(s.manager, id2, { confirm: true, expiresAt: "2027-06-30" });
    const { current } = await version(price.cardId);
    expect(current).toMatchObject({ status: "approved", usageClassification: "internal_operational" });
    expect(current.expiresAt!.toISOString().slice(0, 10)).toBe("2027-06-30");
  });

  it("iterar un plan publicado abre un borrador nuevo; el publicado sigue vigente hasta publicar la versión 2", async () => {
    const a = await pendingCard("Cobertura", "Cubre pérdida de equipaje.");
    const id = await draft([a.cardId]);
    await publishPlan(s.manager, id, { confirm: true });
    const published = (await version(a.cardId)).current.id;

    const next = await ensureEditableDraft(s.manager, scope());
    expect(next).not.toBe(id);
    const db = getDb();
    const [row] = await db.select().from(curriculumProposals).where(eq(curriculumProposals.id, next!));
    const plan = row!.proposal as unknown as PlanDraft;
    expect(plan.basedOnVersionId).not.toBeNull();
    expect(plan.objectives[0]!.cardIds).toEqual([a.cardId]);
    expect(plan.slideEdits).toEqual({ [`card:${a.cardId}:1`]: { title: "Qué cubre el seguro" } });

    await applyPlanOp(s.manager, next!, { op: "wording", cardId: a.cardId, field: "mainConcept", text: "Cubre la pérdida y la demora del equipaje." });
    const mid = await version(a.cardId);
    expect(mid.card.publishedVersionId).toBe(published); // still serving the published text
    expect(mid.current.status).toBe("pending_review");

    const r = await publishPlan(s.manager, next!, { confirm: true });
    expect(r.versionNumber).toBe(2);
    const after = await version(a.cardId);
    expect(after.current.status).toBe("approved");
    expect(after.card.publishedVersionId).toBe(after.current.id);
    const [old] = await db.select().from(knowledgeCardVersions).where(and(eq(knowledgeCardVersions.id, published)));
    expect(old!.status).toBe("superseded");
  });
});
