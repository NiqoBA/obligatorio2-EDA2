import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import {
  aiInvocations,
  cardConsolidationGroups,
  cardConsolidationProposals,
  cardEmbeddings,
  cardEvidence,
  documentChunks,
  documentVersions,
  documents,
  importBatchItems,
  importBatches,
  knowledgeCardVersions,
  knowledgeCards,
  processingJobs,
} from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { approveVersion } from "@/modules/cards/service";
import { remainingBudgetUsd } from "@/modules/import/consolidate";
import { acceptConsolidationProposal } from "@/modules/import/consolidation-review";
import {
  authorizeBatchAiPurpose,
  authorizeBatchEmbeddings,
  canEmbedCardVersion,
  revokeBatchEmbeddings,
  setBatchAiBudget,
} from "@/modules/import/embeddings-authorization";
import { auditLogs, knowledgeConflicts } from "@/db/schema";
import { enqueueSemanticConsolidation } from "@/modules/import/semantic-consolidation";
import {
  enqueueSemanticEmbeddings,
  previewSemanticConsolidation,
  runSemanticConsolidation,
  runSemanticEmbeddings,
} from "@/modules/import/semantic-consolidation";
import { indexCardVersion } from "@/modules/retrieval/indexer";
import { searchByVector } from "@/modules/retrieval/search";
import { FakeChatProvider, FakeEmbeddingProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

class CountingEmbeddings extends FakeEmbeddingProvider {
  texts = 0;
  override async embed(texts: string[]) {
    this.texts += texts.length;
    return super.embed(texts);
  }
}

const GRANT = {
  purpose: "Embeddings de fichas para consolidación semántica y búsqueda del coach",
  scope: "Fichas del lote de prueba",
  confirm: true as const,
};

describe("Segunda pasada · embeddings reales, autorización y coach", () => {
  let s: Scenario;
  let emb: CountingEmbeddings;
  let chat: FakeChatProvider;
  let verdict = "consolidate";

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
    emb = new CountingEmbeddings("text-embedding-3-small");
    verdict = "consolidate";
    chat = new FakeChatProvider((user) => {
      const ids = (JSON.parse(user) as { cards: { cardId: string }[] }).cards.map((c) => c.cardId);
      return {
        verdict,
        acceptedCardIds: ids,
        excluded: [],
        relation: "complementary",
        title: "Consolidada",
        mainConcept: "Concepto",
        introExplanation: "Intro",
        advancedExplanation: "Adv",
        keyPoints: [],
        learningObjectives: [],
        limitations: [],
        populationsStudied: [],
        resultsBySource: [],
        differences: [],
        warnings: [],
        evidenceNature: "descriptive",
        claimStrength: "demonstrated",
        usageSuggestion: "scientific_educational",
        contradictory: verdict === "contradictory",
      };
    });
    setAiProvidersForTests({ chat, embedding: emb });
  });

  afterAll(async () => {
    setAiProvidersForTests({ chat: undefined, embedding: undefined });
    await closeDb();
  });

  async function seed(confidentiality: "confidential" | "internal" = "confidential") {
    const db = getDb();
    const [batch] = await db
      .insert(importBatches)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Lote confidencial",
        status: "pending_review",
        createdById: s.manager.userId,
        aiBudgetUsd: 5,
      })
      .returning();
    const [doc] = await db
      .insert(documents)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Paper",
        documentType: "publication",
        confidentiality,
        createdById: s.manager.userId,
      })
      .returning();
    const [ver] = await db
      .insert(documentVersions)
      .values({
        documentId: doc!.id,
        versionNumber: 1,
        storageKey: "k",
        originalFilename: "p.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        sha256: "e".repeat(64),
        status: "processed",
        uploadedById: s.manager.userId,
      })
      .returning();
    await db.insert(importBatchItems).values({
      batchId: batch!.id,
      originalFilename: "p.pdf",
      stage: "pending_review",
      documentId: doc!.id,
      documentVersionId: ver!.id,
      sha256: "e".repeat(64),
    });
    const [chunk] = await db
      .insert(documentChunks)
      .values({ documentVersionId: ver!.id, chunkIndex: 0, content: "x", charStart: 0, charEnd: 1, contentSha256: "b".repeat(64) })
      .returning();
    const mk = async (title: string, mainConcept: string) => {
      const [card] = await db
        .insert(knowledgeCards)
        .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, originDocumentVersionId: ver!.id })
        .returning();
      const [v] = await db
        .insert(knowledgeCardVersions)
        .values({
          cardId: card!.id,
          versionNumber: 1,
          status: "pending_review",
          origin: "ai_extraction",
          title,
          mainConcept,
          introExplanation: mainConcept,
          advancedExplanation: "adv",
          difficulty: "intermediate",
          contentType: "scientific_evidence",
        })
        .returning();
      await db.update(knowledgeCards).set({ currentVersionId: v!.id }).where(eq(knowledgeCards.id, card!.id));
      await db.insert(cardEvidence).values({ cardVersionId: v!.id, kind: "document_chunk", chunkId: chunk!.id, quote: title, locator: "p. 1" });
      return { cardId: card!.id, versionId: v!.id };
    };
    const cards = [
      await mk("Componentes biológicos de HER2DX", "HER2DX integra firmas de inmunidad, luminal, proliferación y amplicón HER2."),
      await mk("Firmas biológicas que componen HER2DX", "HER2DX combina firmas de inmunidad, diferenciación luminal, proliferación y amplicón HER2."),
      await mk("Muestras TCGA en la biología del puntaje pCR", "Se usaron muestras TCGA para explorar la biología del puntaje pCR."),
      await mk("Muestras de TCGA en la exploración biológica del puntaje pCR", "Se usaron muestras de TCGA para explorar la biología del puntaje pCR."),
    ];
    for (const [t, m] of [
      ["Ki67 y variabilidad", "Ki67 aporta información con alta variabilidad entre observadores."],
      ["Cardiotoxicidad", "Las antraciclinas se asocian a deterioro de la función ventricular."],
      ["Calidad de vida", "Se describen cuestionarios de calidad de vida durante el seguimiento."],
      ["Historia del ensayo", "El ensayo se desarrolló con cohortes retrospectivas europeas."],
      ["Muestra en parafina", "La muestra se envía en bloque de parafina al laboratorio central."],
    ]) {
      cards.push(await mk(t!, m!));
    }
    return { batch: batch!, cards };
  }

  async function consolidated(batchId: string, a: { cardId: string; versionId: string }, b: { cardId: string; versionId: string }) {
    const [p] = await getDb()
      .insert(cardConsolidationProposals)
      .values({
        organizationId: s.org.id,
        batchId,
        productId: s.product.id,
        marketId: s.mx.id,
        status: "proposed",
        title: "Consolidada firmas",
        mainConcept: "HER2DX integra firmas biológicas.",
        proposal: { introExplanation: "Intro suficiente", keyPoints: ["k"], limitations: [] },
        sourceCardIds: [a.cardId, b.cardId],
        sourceVersionIds: [a.versionId, b.versionId],
      })
      .returning();
    return acceptConsolidationProposal(s.manager, p!.id);
  }

  const job = async (batchId: string, mode: string) => {
    const [j] = await getDb()
      .insert(processingJobs)
      .values({ organizationId: s.org.id, kind: "batch_consolidate", status: "running", result: { batchId, mode } })
      .returning();
    return { id: j!.id, organizationId: s.org.id, result: { batchId, mode } };
  };

  it("confidencialidad: originales y consolidadas (sin documento de origen) requieren autorización explícita", async () => {
    const { batch, cards } = await seed();
    const cons = await consolidated(batch.id, cards[0]!, cards[1]!);
    const [c] = await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.id, cons.cardId));
    expect(c!.originDocumentVersionId).toBeNull();

    expect((await canEmbedCardVersion(getDb(), cards[2]!.versionId)).allowed).toBe(false);
    expect((await canEmbedCardVersion(getDb(), c!.currentVersionId!)).allowed).toBe(false); // antes: fuga

    await authorizeBatchEmbeddings(s.manager, batch.id, GRANT);
    expect((await canEmbedCardVersion(getDb(), cards[2]!.versionId)).allowed).toBe(true);
    expect((await canEmbedCardVersion(getDb(), c!.currentVersionId!)).allowed).toBe(true);

    await revokeBatchEmbeddings(s.manager, batch.id);
    expect((await canEmbedCardVersion(getDb(), cards[2]!.versionId)).allowed).toBe(false);
  });

  it("la autorización exige confirmación explícita y propósito", async () => {
    const { batch } = await seed();
    await expect(authorizeBatchEmbeddings(s.manager, batch.id, { ...GRANT, confirm: false as never })).rejects.toThrow();
    await expect(authorizeBatchEmbeddings(s.manager, batch.id, { ...GRANT, purpose: "corto" })).rejects.toThrow();
    await expect(authorizeBatchEmbeddings(s.rep, batch.id, GRANT)).rejects.toThrow();
  });

  it("sin autorización no se envía nada; la vista previa estima costo sin llamar al proveedor", async () => {
    const { batch } = await seed();
    const p = await previewSemanticConsolidation(s.manager, batch.id);
    expect(p.embeddingStep.versionsMissing).toBe(9);
    expect(p.embeddingStep.versionsBlockedConfidential).toBe(9);
    expect(p.embeddingStep.estimatedCostUsd).toBeGreaterThan(0);
    expect(p.summary.vectorSource).toBe("lexical_tfidf");
    await expect(enqueueSemanticEmbeddings(s.manager, batch.id)).rejects.toThrow(/no está autorizado/);
    expect(emb.texts).toBe(0);
    expect(chat.calls).toHaveLength(0);
  });

  it("con autorización calcula solo los embeddings faltantes, es idempotente y activa el modo híbrido", async () => {
    const { batch } = await seed();
    await authorizeBatchEmbeddings(s.manager, batch.id, GRANT);
    const r1 = await runSemanticEmbeddings(await job(batch.id, "semantic_embeddings"));
    expect(r1.versions).toBe(9);
    expect(emb.texts).toBe(9);
    const r2 = await runSemanticEmbeddings(await job(batch.id, "semantic_embeddings"));
    expect(r2.versions).toBe(0);
    expect(emb.texts).toBe(9);
    const p = await previewSemanticConsolidation(s.manager, batch.id);
    expect(p.summary.vectorSource).toBe("hybrid_embeddings");
    expect(p.summary.embeddingCoverage).toEqual({ withEmbeddings: 9, total: 9 });
    expect(p.embeddingStep.versionsMissing).toBe(0);
  });

  it("respeta el tope de gasto de la autorización: se detiene antes de enviar", async () => {
    const { batch } = await seed();
    await authorizeBatchEmbeddings(s.manager, batch.id, { ...GRANT, maxCostUsd: 0.0000001 });
    await expect(runSemanticEmbeddings(await job(batch.id, "semantic_embeddings"))).rejects.toThrow(/tope autorizado/);
    await expect(enqueueSemanticEmbeddings(s.manager, batch.id)).rejects.toThrow(/tope autorizado/);
    expect(emb.texts).toBe(0);
    expect(await getDb().select().from(cardEmbeddings)).toHaveLength(0);
  });

  it("coach: indexar al aprobar reutiliza el embedding y la ficha aprobada se recupera", async () => {
    const { batch, cards } = await seed();
    const cons = await consolidated(batch.id, cards[0]!, cards[1]!);
    const [c] = await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.id, cons.cardId));
    const versionId = c!.currentVersionId!;
    await approveVersion(s.manager2, versionId, { usageClassification: "scientific_educational", contentType: "scientific_evidence" });

    // Sin autorización: no se indexa (no se envía texto confidencial).
    await expect(indexCardVersion(versionId, { organizationId: s.org.id })).rejects.toThrow(/CONFIDENCIALES/);

    await authorizeBatchEmbeddings(s.manager, batch.id, GRANT);
    await runSemanticEmbeddings(await job(batch.id, "semantic_embeddings"));
    const before = emb.texts;
    const idx = await indexCardVersion(versionId, { organizationId: s.org.id });
    expect(idx.skipped).toBe("already_indexed");
    expect(emb.texts).toBe(before);

    const [row] = await getDb().select().from(cardEmbeddings).where(eq(cardEmbeddings.cardVersionId, versionId));
    const results = await searchByVector(
      s.rep,
      { query: "firmas", productId: s.product.id, marketId: s.mx.id, usageClassifications: ["scientific_educational"], limit: 8 } as never,
      row!.embedding as number[],
      "text-embedding-3-small",
    );
    expect(results.map((r) => r.cardId)).toEqual([cons.cardId]);
  });

  it("presupuesto: los embeddings se valúan a su tarifa, no a la de chat", async () => {
    const { batch } = await seed();
    const j = await job(batch.id, "semantic_embeddings");
    const before = await remainingBudgetUsd(batch.id, 5);
    await getDb().insert(aiInvocations).values({
      organizationId: s.org.id,
      processingJobId: j.id,
      purpose: "semantic_consolidation_embeddings",
      provider: "openai",
      model: "text-embedding-3-small",
      status: "succeeded",
      inputTokens: 1_000_000,
    });
    const after = await remainingBudgetUsd(batch.id, 5);
    expect(before! - after!).toBeCloseTo(0.02, 5);
  });

  it("presupuesto corto: informa diferidos antes de ejecutar y difiere lo que no entra", async () => {
    const { batch } = await seed("internal");
    const full = await previewSemanticConsolidation(s.manager, batch.id);
    expect(full.candidates.length).toBeGreaterThanOrEqual(2);
    expect(full.deferredCandidates).toBe(0);
    await getDb()
      .update(importBatches)
      .set({ aiBudgetUsd: full.candidates[0]!.estimatedCostUsd! * 1.01 })
      .where(eq(importBatches.id, batch.id));
    const short = await previewSemanticConsolidation(s.manager, batch.id);
    expect(short.candidates[0]!.fitsBudget).toBe(true);
    expect(short.deferredCandidates).toBe(full.candidates.length - 1);
    expect(short.deferredCostUsd).toBeGreaterThan(0);

    const r = await runSemanticConsolidation(await job(batch.id, "semantic"));
    expect(r.proposed).toBe(1);
    expect(r.deferred).toBe(full.candidates.length - 1);
    const groups = await getDb()
      .select()
      .from(cardConsolidationGroups)
      .where(inArray(cardConsolidationGroups.batchId, [batch.id]));
    expect(groups.filter((g) => g.status === "deferred_budget")).toHaveLength(full.candidates.length - 1);
  });

  it("validación IA: bloqueada en lote confidencial sin autorización específica (la de embeddings no alcanza)", async () => {
    const { batch } = await seed();
    await authorizeBatchEmbeddings(s.manager, batch.id, GRANT);
    await expect(enqueueSemanticConsolidation(s.manager, batch.id)).rejects.toThrow(/autorización específica/);
    await expect(runSemanticConsolidation(await job(batch.id, "semantic"))).rejects.toThrow(/autorización específica/);
    expect(chat.calls).toHaveLength(0);
  });

  it("validación IA: respeta el tope de la autorización y difiere lo que no entra", async () => {
    const { batch } = await seed();
    const p = await previewSemanticConsolidation(s.manager, batch.id);
    expect(p.candidates.length).toBeGreaterThanOrEqual(2);
    await authorizeBatchAiPurpose(s.manager, batch.id, "consolidation_validation", {
      ...GRANT,
      purpose: "Validación IA de candidatos de consolidación del lote de prueba",
      maxCostUsd: p.candidates[0]!.estimatedCostUsd! * 1.01,
    });
    const r = await runSemanticConsolidation(await job(batch.id, "semantic"));
    expect(r.proposed).toBe(1);
    expect(r.deferred).toBe(p.candidates.length - 1);
    expect(chat.calls).toHaveLength(1);
  });

  it("validación IA: una contradicción detectada por la IA se registra como conflicto abierto", async () => {
    const { batch } = await seed();
    await authorizeBatchAiPurpose(s.manager, batch.id, "consolidation_validation", {
      ...GRANT,
      purpose: "Validación IA de candidatos de consolidación del lote de prueba",
    });
    verdict = "contradictory";
    const r = await runSemanticConsolidation(await job(batch.id, "semantic"));
    expect(r.proposed).toBe(0);
    expect(r.aiConflicts).toBeGreaterThan(0);
    const conflicts = await getDb().select().from(knowledgeConflicts).where(eq(knowledgeConflicts.batchId, batch.id));
    expect(conflicts.every((c) => c.status === "open")).toBe(true);
    expect(await getDb().select().from(cardConsolidationProposals)).toHaveLength(0);
  });

  it("cambio de presupuesto auditado", async () => {
    const { batch } = await seed();
    await setBatchAiBudget(s.manager, batch.id, { budgetUsd: 7.5, reason: "Ampliación autorizada por PM" });
    const [b] = await getDb().select().from(importBatches).where(eq(importBatches.id, batch.id));
    expect(b!.aiBudgetUsd).toBe(7.5);
    const audit = await getDb().select().from(auditLogs).where(eq(auditLogs.action, "import_batch.ai_budget_changed"));
    expect(audit[0]!.metadata).toMatchObject({ from: 5, to: 7.5 });
  });

  it("reanudación: procesa solo la lista cerrada de candidatos y respeta la reserva por gasto no registrado", async () => {
    const { batch } = await seed("internal");
    const p = await previewSemanticConsolidation(s.manager, batch.id);
    expect(p.candidates.length).toBeGreaterThanOrEqual(2);
    const only = p.candidates[1]!;
    const j = await job(batch.id, "semantic");
    const r = await runSemanticConsolidation({ ...j, result: { ...j.result, allowedKeys: [only.key] } });
    expect(r.proposed).toBe(1);
    expect(chat.calls).toHaveLength(1);
    const props = await getDb().select().from(cardConsolidationProposals).where(eq(cardConsolidationProposals.batchId, batch.id));
    expect(props[0]!.sourceCardIds.sort()).toEqual([...only.cardIds].sort());

    // Reserve larger than the budget → everything else deferred, no calls.
    const j2 = await job(batch.id, "semantic");
    const r2 = await runSemanticConsolidation({ ...j2, result: { ...j2.result, reserveUsd: 1000 } });
    expect(r2.proposed).toBe(0);
    expect(r2.deferred).toBe(p.candidates.length - 1);
    expect(chat.calls).toHaveLength(1);
  });

  it("presupuesto: un job completado conserva batchId y su gasto sigue descontándose", async () => {
    const { batch } = await seed();
    const { completeJob } = await import("@/modules/processing/jobs");
    const j = await job(batch.id, "semantic");
    await getDb().insert(aiInvocations).values({
      organizationId: s.org.id,
      processingJobId: j.id,
      purpose: "card_consolidation_semantic",
      provider: "openai",
      model: "gpt-test",
      status: "succeeded",
      inputTokens: 100_000,
      outputTokens: 10_000,
    });
    const before = await remainingBudgetUsd(batch.id, 5);
    await completeJob(j.id, { proposed: 3 });
    const [row] = await getDb().select().from(processingJobs).where(eq(processingJobs.id, j.id));
    expect(row!.result).toMatchObject({ batchId: batch.id, mode: "semantic", proposed: 3 });
    expect(await remainingBudgetUsd(batch.id, 5)).toBeCloseTo(before!, 6);
    expect(before!).toBeLessThan(5);
  });
});
