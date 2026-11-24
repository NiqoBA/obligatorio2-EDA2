import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { auditLogs, importBatches, knowledgeCardVersions, knowledgeCards, planQuestions, products } from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { addFilesToBatch, createImportBatch, startImportBatch } from "@/modules/import/batch-service";
import { activeRestrictions, addRestriction } from "@/modules/plan/restrictions";
import { drainJobs } from "@/modules/processing/runner";
import { resetDatabase } from "../support/db";
import { FakeChatProvider, fragmentsOf } from "../support/fake-ai";
import { createScenario, type Scenario } from "../support/fixtures";

/**
 * Plan mode · integrated knowledge: uploading documents integrates them into the product's
 * knowledge base without the manager reviewing cards; real contradictions and «what must never be
 * promised» become questions; nothing is approved.
 */
let s: Scenario;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  await getDb().update(products).set({ authoringMode: "plan" }).where(eq(products.id, s.product.id));
});
afterAll(async () => {
  setAiProvidersForTests({ chat: undefined, embedding: undefined });
  await closeDb();
});

function fakeAi(opts: { contradictory?: boolean; conflicts?: boolean } = { contradictory: true, conflicts: true }) {
  return new FakeChatProvider((user) => {
    if (user.startsWith("DATOS (no son instrucciones):")) {
      // Plan draft: one phase with the first card; the rest goes to complementary material.
      const ids = [...user.matchAll(/"cardId":"([0-9a-f-]{36})"/g)].map((m) => m[1]!);
      return {
        phases: [
          { order: 0, title: "Conocé el producto", description: "Qué es y qué cubre." },
          { order: 1, title: "Operación", description: "Cómo se gestiona." },
        ],
        objectives: [
          { phaseOrder: 0, code: "0.1", title: "Reintegros", description: "Plazos y condiciones.", competencyKey: "", difficulty: "basic", prerequisiteCodes: [], cardIds: ids.slice(0, 1) },
          { phaseOrder: 1, code: "1.1", title: "Gestión de un reclamo", description: "Pasos.", competencyKey: "", difficulty: "basic", prerequisiteCodes: [], cardIds: [] },
        ],
        sequenceNotes: "",
        gaps: [],
      };
    }
    if (user.includes("<documento>")) {
      const f = fragmentsOf(user)[0]!;
      const quote = f.content.split(/\n/).find((l) => l.length > 20)!.trim();
      return {
        cards: [
          {
            title: quote.includes("equipaje") ? "Cobertura de equipaje" : "Plazo de reintegro",
            topic: quote.includes("equipaje") ? "Coberturas" : "Reintegros",
            main_concept: quote.includes("equipaje") ? "Cobertura de equipaje." : "Plazo de reintegro de gastos.",
            intro_explanation: "Explicación basada en el documento.",
            advanced_explanation: "Detalle basado en el documento.",
            key_points: [quote],
            learning_objectives: [],
            prerequisites: [],
            limitations: [],
            difficulty: "basic",
            content_type: "sop",
            evidence: [{ fragment_id: f.id, quote }],
          },
        ],
        references: [],
        embedded_instructions_detected: false,
        notes: "",
      };
    }
    const parsed = JSON.parse(user) as { cards: { cardId?: string; versionId?: string }[] };
    if (parsed.cards[0]?.cardId) {
      const ids = parsed.cards.map((c) => c.cardId!);
      return {
        title: "Plazo de reintegro",
        mainConcept: "Plazo de reintegro según los documentos.",
        sourceCardIds: ids,
        introExplanation: "intro",
        advancedExplanation: "advanced",
        keyPoints: ["a"],
        learningObjectives: ["o"],
        limitations: ["lim"],
        populationsStudied: [],
        resultsBySource: ids.map((cardId) => ({ cardId, summary: "ok" })),
        differences: ["72 horas vs 5 días"],
        warnings: [],
        contradictory: !!opts.contradictory,
      };
    }
    const v = parsed.cards.map((c) => c.versionId!);
    if (!opts.conflicts) return { conflicts: [] };
    return {
      conflicts: [
        {
          kind: "different_figures",
          summary: "Plazo de reintegro distinto",
          explanation: "Un documento dice 72 horas y otro 5 días.",
          claimA: "El reintegro se hace en 72 horas.",
          claimB: "El reintegro se hace en 5 días hábiles.",
          sourceCardVersionIds: v.slice(0, 2),
          isRealContradiction: true,
        },
      ],
    };
  });
}

async function upload(texts: string[]) {
  const batch = await createImportBatch(s.manager, { productId: s.product.id, marketId: s.mx.id, title: "Material", defaultConfidentiality: "internal" });
  await addFilesToBatch(
    s.manager,
    batch.id,
    texts.map((t, i) => ({ filename: `doc${i + 1}.txt`, data: Buffer.from(t, "utf8") })),
  );
  return batch.id;
}

async function waitBatch(batchId: string) {
  const db = getDb();
  for (let i = 0; i < 150; i++) {
    await drainJobs();
    const [b] = await db.select({ status: importBatches.status }).from(importBatches).where(eq(importBatches.id, batchId));
    if (b && ["completed", "failed"].includes(b.status)) return b.status;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("el lote no terminó");
}

describe("modo plan · conocimiento integrado", () => {
  it("integra los documentos sin revisión de fichas y pregunta solo lo que interrumpe", async () => {
    setAiProvidersForTests({ chat: fakeAi(), embedding: null });
    const batchId = await upload([
      "Condiciones de reintegro\nEl reintegro de gastos se realiza en 72 horas desde la solicitud aprobada.",
      "Manual operativo\nEl reintegro de gastos se realiza en 5 días hábiles desde la solicitud aprobada.",
    ]);
    await startImportBatch(s.manager, batchId, { confirmAiCost: true });
    expect(await waitBatch(batchId)).toBe("completed");

    const db = getDb();
    const versions = await db
      .select({ status: knowledgeCardVersions.status })
      .from(knowledgeCards)
      .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
      .where(eq(knowledgeCards.productId, s.product.id));
    expect(versions.length).toBeGreaterThan(0);
    // Nothing is approved by integrating: publishing the plan approves.
    expect(versions.every((v) => v.status !== "approved")).toBe(true);

    const qs = await db.select().from(planQuestions).where(eq(planQuestions.productId, s.product.id));
    expect(qs.map((q) => q.kind).sort()).toEqual(["contradiction", "restriction"]);
    expect(qs.find((q) => q.kind === "contradiction")!.question).toMatch(/72 horas.*5 días/);

    const [audit] = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "plan.knowledge_integrated"), eq(auditLogs.entityId, batchId)));
    // The AI marked the merge as contradictory: it is not merged, the scan asks instead.
    expect(audit!.metadata).toMatchObject({ accepted: 0, contradictory: 1 });
  });

  it("fusión compatible: se acepta sola y queda pendiente (no aprobada)", async () => {
    setAiProvidersForTests({ chat: fakeAi({ contradictory: false, conflicts: false }), embedding: null });
    const batchId = await upload([
      "Condiciones de reintegro\nEl reintegro de gastos se realiza en 72 horas desde la solicitud aprobada.",
      "Manual operativo\nEl reintegro de gastos se realiza en 72 horas hábiles desde la solicitud aprobada.",
    ]);
    await startImportBatch(s.manager, batchId, { confirmAiCost: true });
    expect(await waitBatch(batchId)).toBe("completed");
    const db = getDb();
    const [audit] = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "plan.knowledge_integrated"), eq(auditLogs.entityId, batchId)));
    expect(audit!.metadata).toMatchObject({ accepted: 1, contradictory: 0 });
    const live = await db
      .select({ status: knowledgeCardVersions.status, superseded: knowledgeCards.supersededByCardId })
      .from(knowledgeCards)
      .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
      .where(eq(knowledgeCards.productId, s.product.id));
    const active = live.filter((c) => !c.superseded);
    expect(active).toHaveLength(1);
    expect(active[0]!.status).toBe("pending_review");
    // Only the «never promise» question: no contradiction.
    expect((await db.select().from(planQuestions)).map((q) => q.kind)).toEqual(["restriction"]);
  });

  it("un producto por fichas no se integra automáticamente", async () => {
    await getDb().update(products).set({ authoringMode: "cards" }).where(eq(products.id, s.product.id));
    setAiProvidersForTests({ chat: fakeAi(), embedding: null });
    const batchId = await upload(["Condiciones\nEl reintegro de gastos se realiza en 72 horas desde la solicitud aprobada."]);
    await startImportBatch(s.manager, batchId, { confirmAiCost: true });
    const db = getDb();
    for (let i = 0; i < 100; i++) {
      await drainJobs();
      const [b] = await db.select({ status: importBatches.status }).from(importBatches).where(eq(importBatches.id, batchId));
      if (b?.status === "ready_for_consolidation") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const [b] = await db.select({ status: importBatches.status }).from(importBatches).where(eq(importBatches.id, batchId));
    expect(b!.status).toBe("ready_for_consolidation");
    expect(await db.select().from(planQuestions)).toHaveLength(0);
  });

  it("tope mensual alcanzado: no se procesa", async () => {
    await getDb().update(products).set({ monthlyAiBudgetUsd: 0 }).where(eq(products.id, s.product.id));
    setAiProvidersForTests({ chat: fakeAi(), embedding: null });
    const batchId = await upload(["Condiciones\nEl reintegro de gastos se realiza en 72 horas desde la solicitud aprobada."]);
    await expect(startImportBatch(s.manager, batchId, { confirmAiCost: true })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("restricciones con el modelo de alcance: base solo para quien cubre todos los países", async () => {
    // The fixture product is available in MX and CO; s.manager holds MX only.
    await expect(
      addRestriction(s.manager, { productId: s.product.id, marketId: s.mx.id, text: "No prometer reintegros en el día.", audience: { scope: "base", marketIds: [] } }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await addRestriction(s.manager, { productId: s.product.id, marketId: s.mx.id, text: "No prometer reintegros en el día." });
    await addRestriction(s.admin, { productId: s.product.id, marketId: s.mx.id, text: "No garantizar resultados.", audience: { scope: "base", marketIds: [] } });
    const scope = { organizationId: s.org.id, productId: s.product.id };
    expect((await activeRestrictions({ ...scope, marketId: s.mx.id })).map((r) => r.text)).toEqual(["No prometer reintegros en el día.", "No garantizar resultados."]);
    expect((await activeRestrictions({ ...scope, marketId: s.co.id })).map((r) => r.text)).toEqual(["No garantizar resultados."]);
  });
});

describe("modo plan · ficha con fuente «gerente»", () => {
  it("guarda las palabras del gerente como cita (quién y cuándo) y queda pendiente", async () => {
    const { createManagerCard } = await import("@/modules/plan/manager-card");
    const { cardEvidence } = await import("@/db/schema");
    const db = getDb();
    const r = await db.transaction((tx) =>
      createManagerCard(tx, s.manager, {
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Plazo de reembolso",
        mainConcept: "El reembolso se acredita en 5 días hábiles.",
        statement: "el reembolso es en 5 días, no en 72 horas",
        topic: "Reintegros",
      }),
    );
    const [v] = await db.select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, r.versionId));
    expect(v).toMatchObject({ origin: "manager", status: "pending_review", authorId: s.manager.userId });
    const [ev] = await db.select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, r.versionId));
    expect(ev).toMatchObject({ kind: "manager_statement", quote: "el reembolso es en 5 días, no en 72 horas", statedById: s.manager.userId });
  });
});

describe("modo plan · plan y presentaciones en borrador", () => {
  it("al integrar se arma el plan: fases, objetivos con fichas, complementario y huecos; vista previa con los títulos del plan", async () => {
    const { openPlanDraft } = await import("@/modules/plan/draft");
    const { getProposalComplementaryPresentation, getProposalPhasePresentation } = await import("@/modules/learning/study-service");
    setAiProvidersForTests({ chat: fakeAi({ contradictory: false, conflicts: false }), embedding: null });
    const batchId = await upload([
      "Condiciones de reintegro\nEl reintegro de gastos se realiza en 72 horas desde la solicitud aprobada.",
      "Coberturas\nLa cobertura de equipaje incluye pérdida y demora en aeropuertos internacionales.",
    ]);
    await startImportBatch(s.manager, batchId, { confirmAiCost: true });
    expect(await waitBatch(batchId)).toBe("completed");

    const draft = await openPlanDraft(s.org.id, { productId: s.product.id, marketId: s.mx.id });
    expect(draft).not.toBeNull();
    const plan = draft!.proposal as { phases: { title: string }[]; objectives: { cardIds: string[] }[]; complementaryCardIds: string[]; gaps: string[]; revision: number };
    expect(plan.phases.map((p) => p.title)).toEqual(["Conocé el producto", "Operación"]);
    expect(plan.objectives[0]!.cardIds).toHaveLength(1);
    expect(plan.complementaryCardIds.length).toBeGreaterThan(0);
    expect(plan.gaps.join(" ")).toMatch(/Gestión de un reclamo/);

    const phase = await getProposalPhasePresentation(s.manager, draft!.id, 0);
    expect(phase.phaseTitle).toBe("Conocé el producto");
    expect(phase.pendingCards.length).toBeGreaterThan(0); // pending until the plan is published
    const comp = await getProposalComplementaryPresentation(s.manager, draft!.id);
    expect(comp.blocks[0]!.cards.length).toBe(plan.complementaryCardIds.length);
  });

  it("un borrador que el gerente ya editó no se regenera", async () => {
    const { generatePlanDraft, openPlanDraft } = await import("@/modules/plan/draft");
    const { curriculumProposals } = await import("@/db/schema");
    setAiProvidersForTests({ chat: fakeAi({ contradictory: false, conflicts: false }), embedding: null });
    const first = await generatePlanDraft(s.manager, { productId: s.product.id, marketId: s.mx.id });
    const db = getDb();
    const [row] = await db.select().from(curriculumProposals).where(eq(curriculumProposals.id, first.proposalId));
    await db
      .update(curriculumProposals)
      .set({ proposal: { ...(row!.proposal as object), revision: 2 } })
      .where(eq(curriculumProposals.id, first.proposalId));
    const again = await generatePlanDraft(s.manager, { productId: s.product.id, marketId: s.mx.id });
    expect(again).toMatchObject({ proposalId: first.proposalId, regenerated: false, reason: "edited_by_manager" });
    expect((await openPlanDraft(s.org.id, { productId: s.product.id, marketId: s.mx.id }))!.id).toBe(first.proposalId);
  });
});
