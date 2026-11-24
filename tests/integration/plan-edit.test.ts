import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import {
  cardEvidence,
  curriculumProposals,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
  planQuestions,
  products,
} from "@/db/schema";
import { activeRestrictions } from "@/modules/plan/restrictions";
import { applyPlanOp, confirmPlanChange, discardPlanChange, replaceFact } from "@/modules/plan/edit";
import type { PlanDraft } from "@/modules/plan/draft";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

let s: Scenario;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  await getDb().update(products).set({ authoringMode: "plan" }).where(eq(products.id, s.product.id));
});
afterAll(closeDb);

/** A pending card of the integrated knowledge (as extraction + integration leave it). */
async function pendingCard(title: string, mainConcept: string, keyPoints: string[] = []) {
  const db = getDb();
  const [c] = await db.insert(knowledgeCards).values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id }).returning();
  const [v] = await db
    .insert(knowledgeCardVersions)
    .values({ cardId: c!.id, versionNumber: 1, status: "pending_review", origin: "ai_extraction", title, mainConcept, introExplanation: mainConcept, advancedExplanation: "Detalle.", keyPoints, difficulty: "basic", contentType: "sop", usageClassification: "pending_review" })
    .returning();
  await db.update(knowledgeCards).set({ currentVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
  return { cardId: c!.id, versionId: v!.id };
}

async function draftWith(objectives: PlanDraft["objectives"], complementary: string[] = []) {
  const plan: PlanDraft = {
    mode: "plan",
    revision: 1,
    phases: [
      { order: 0, title: "Conocé el producto", description: "" },
      { order: 1, title: "Operación", description: "" },
    ],
    objectives,
    complementaryCardIds: complementary,
    sequenceNotes: "",
    gaps: [],
    basedOnVersionId: null,
    slideEdits: {},
    extraSlides: [],
  };
  const [row] = await getDb()
    .insert(curriculumProposals)
    .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, status: "draft", proposal: plan as unknown as Record<string, unknown>, createdById: s.manager.userId })
    .returning();
  return row!.id;
}

const obj = (code: string, phase: number, cardIds: string[]) => ({ phaseCode: `fase-${phase}`, code, title: `Tema ${code}`, description: "", competencyKey: "", difficulty: "basic" as const, prerequisiteCodes: [], cardIds });

async function current(cardId: string) {
  const db = getDb();
  const [c] = await db.select().from(knowledgeCards).where(eq(knowledgeCards.id, cardId));
  const [v] = await db.select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, c!.currentVersionId!));
  return v!;
}

async function planOf(id: string) {
  const [row] = await getDb().select().from(curriculumProposals).where(eq(curriculumProposals.id, id));
  return row!.proposal as unknown as PlanDraft & { pendingChanges?: { id: string; items: { cardId: string }[] }[] };
}

describe("reemplazo de un dato", () => {
  it("ignora mayúsculas y espacios; no toca si el dato no está", () => {
    expect(replaceFact("El reintegro se hace en 72  Horas.", "72 horas", "5 días hábiles")).toBe("El reintegro se hace en 5 días hábiles.");
    expect(replaceFact("Sin plazo", "72 horas", "5 días")).toBeNull();
  });
});

describe("Asistente sobre el plan · operaciones", () => {
  it("cambio de dato: corrige la ficha de fondo y deja «esto también cambia» para confirmar", async () => {
    const a = await pendingCard("Plazo de reintegro", "El reintegro se acredita en 72 horas.");
    const b = await pendingCard("Reclamos", "Un reclamo aprobado se paga en 72 horas.", ["Pago en 72 horas"]);
    const c = await pendingCard("Coberturas", "La cobertura incluye equipaje.");
    const id = await draftWith([obj("0.1", 0, [a.cardId, c.cardId])], [b.cardId]);

    const r = await applyPlanOp(s.manager, id, { op: "fact_change", cardId: a.cardId, oldFact: "72 horas", newFact: "5 días hábiles", statement: "el reembolso es en 5 días hábiles, no en 72 horas" });
    expect(r.notes.join(" ")).toMatch(/Corregí el dato/);
    expect(r.notes.join(" ")).toMatch(/Esto también cambia/);

    // The card behind the slide changed (new version, with the manager's words as a citation).
    const va = await current(a.cardId);
    expect(va.mainConcept).toBe("El reintegro se acredita en 5 días hábiles.");
    const ev = await getDb().select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, va.id));
    expect(ev.some((e) => e.kind === "manager_statement" && e.statedById === s.manager.userId)).toBe(true);
    // The other card is NOT changed until the manager confirms.
    expect((await current(b.cardId)).mainConcept).toBe("Un reclamo aprobado se paga en 72 horas.");
    const plan = await planOf(id);
    expect(plan.pendingChanges).toHaveLength(1);
    expect(new Set(plan.pendingChanges![0]!.items.map((i) => i.cardId))).toEqual(new Set([b.cardId]));

    await confirmPlanChange(s.manager, id, plan.pendingChanges![0]!.id, [b.cardId]);
    const vb = await current(b.cardId);
    expect(vb.mainConcept).toBe("Un reclamo aprobado se paga en 5 días hábiles.");
    expect(vb.keyPoints).toEqual(["Pago en 5 días hábiles"]);
    expect((await planOf(id)).pendingChanges).toEqual([]);
  });

  it("el gerente puede descartar «esto también cambia» (no se aplica nada)", async () => {
    const a = await pendingCard("Plazo", "El reintegro se acredita en 72 horas.");
    const b = await pendingCard("Reclamos", "Se paga en 72 horas.");
    const id = await draftWith([obj("0.1", 0, [a.cardId, b.cardId])]);
    await applyPlanOp(s.manager, id, { op: "fact_change", cardId: a.cardId, oldFact: "72 horas", newFact: "5 días", statement: "son 5 días" });
    const change = (await planOf(id)).pendingChanges![0]!;
    await discardPlanChange(s.manager, id, change.id);
    expect((await current(b.cardId)).mainConcept).toBe("Se paga en 72 horas.");
  });

  it("redacción, títulos, ocultar, mover y renombrar fase: el contenido queda en las fichas", async () => {
    const a = await pendingCard("Plazo", "El reintegro se acredita en 72 horas.");
    const b = await pendingCard("Coberturas", "La cobertura incluye equipaje.");
    const id = await draftWith([obj("0.1", 0, [a.cardId]), obj("1.1", 1, [])], [b.cardId]);
    await applyPlanOp(s.manager, id, { op: "wording", cardId: a.cardId, field: "mainConcept", text: "El reintegro tarda 72 horas desde que se aprueba." });
    expect((await current(a.cardId)).mainConcept).toBe("El reintegro tarda 72 horas desde que se aprueba.");
    await applyPlanOp(s.manager, id, { op: "slide_title", slideKey: `card:${a.cardId}:1`, title: "¿Cuánto tarda?" });
    await applyPlanOp(s.manager, id, { op: "hide_slide", slideKey: `card:${a.cardId}:2`, hidden: true });
    await applyPlanOp(s.manager, id, { op: "move_card", cardId: b.cardId, toObjectiveCode: "1.1" });
    await applyPlanOp(s.manager, id, { op: "rename_phase", phaseOrder: 1, title: "Gestión de reclamos" });
    const plan = await planOf(id);
    expect(plan.slideEdits).toEqual({ [`card:${a.cardId}:1`]: { title: "¿Cuánto tarda?" }, [`card:${a.cardId}:2`]: { hidden: true } });
    expect(plan.objectives.find((o) => o.code === "1.1")!.cardIds).toEqual([b.cardId]);
    expect(plan.complementaryCardIds).toEqual([]);
    expect(plan.phases[1]!.title).toBe("Gestión de reclamos");
    expect(plan.revision).toBe(6);
  });

  it("tema que no puede faltar sin material → hueco; información nueva del gerente lo cubre (fuente «gerente»)", async () => {
    const id = await draftWith([obj("0.1", 0, [])]);
    const r = await applyPlanOp(s.manager, id, { op: "add_topic", phaseOrder: 1, title: "Política de cancelación" });
    expect(r.notes.join(" ")).toMatch(/no hay material/);
    let plan = await planOf(id);
    expect(plan.gaps.join(" ")).toMatch(/Política de cancelación/);
    await applyPlanOp(s.manager, id, { op: "add_info", title: "Cancelación", mainConcept: "Se puede cancelar sin costo hasta 7 días antes.", statement: "cancelan gratis hasta 7 días antes", objectiveCode: "1.1" });
    plan = await planOf(id);
    const cardId = plan.objectives.find((o) => o.code === "1.1")!.cardIds![0]!;
    expect((await current(cardId)).origin).toBe("manager");
    expect(plan.gaps.join(" ")).not.toMatch(/Política de cancelación/);
  });

  it("respuesta a una contradicción: resuelve el conflicto y corrige las fichas en conflicto", async () => {
    const a = await pendingCard("Plazo A", "El reintegro se acredita en 72 horas.");
    const b = await pendingCard("Plazo B", "El reintegro se acredita en 5 días.");
    const id = await draftWith([obj("0.1", 0, [a.cardId, b.cardId])]);
    const db = getDb();
    const [conflict] = await db
      .insert(knowledgeConflicts)
      .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, kind: "different_figures", summary: "Plazo", explanation: "[contradicción potencial] x", claimA: "72 horas", claimB: "5 días", sourceCardVersionIds: [a.versionId, b.versionId] })
      .returning();
    const [q] = await db
      .insert(planQuestions)
      .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, kind: "contradiction", conflictId: conflict!.id, question: "¿Cuál vale?", context: { cardVersionIds: [a.versionId, b.versionId] } })
      .returning();
    await applyPlanOp(s.manager, id, { op: "answer_contradiction", questionId: q!.id, answer: "Vale 5 días", oldFact: "72 horas", newFact: "5 días" });
    expect((await current(a.cardId)).mainConcept).toBe("El reintegro se acredita en 5 días.");
    const [qa] = await db.select().from(planQuestions).where(eq(planQuestions.id, q!.id));
    expect(qa).toMatchObject({ status: "answered", answer: "Vale 5 días" });
    const [ca] = await db.select().from(knowledgeConflicts).where(eq(knowledgeConflicts.id, conflict!.id));
    expect(ca!.status).toBe("resolved");
  });

  it("«qué no se puede prometer»: se registra como restricción y cierra la pregunta", async () => {
    const id = await draftWith([obj("0.1", 0, [])]);
    const [q] = await getDb()
      .insert(planQuestions)
      .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, kind: "restriction", question: "¿Qué no se puede prometer?" })
      .returning();
    await applyPlanOp(s.manager, id, { op: "add_restrictions", questionId: q!.id, items: ["No prometer reintegros en el día", "No garantizar aprobación de reclamos"] });
    expect((await activeRestrictions({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id })).map((r) => r.text)).toEqual([
      "No prometer reintegros en el día",
      "No garantizar aprobación de reclamos",
    ]);
    const [qa] = await getDb().select().from(planQuestions).where(eq(planQuestions.id, q!.id));
    expect(qa!.status).toBe("answered");
  });

  it("un representante no puede editar el plan", async () => {
    const id = await draftWith([obj("0.1", 0, [])]);
    await expect(applyPlanOp(s.rep, id, { op: "rename_phase", phaseOrder: 0, title: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
