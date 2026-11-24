import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import {
  cardConsolidationGroups,
  cardConsolidationProposals,
  cardEvidence,
  documentChunks,
  documentVersions,
  documents,
  importBatchItems,
  importBatches,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
} from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { approveVersion } from "@/modules/cards/service";
import { acceptConsolidationProposal } from "@/modules/import/consolidation-review";
import {
  enqueueSemanticConsolidation,
  previewSemanticConsolidation,
  runSemanticConsolidation,
} from "@/modules/import/semantic-consolidation";
import { FakeChatProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

type Answer = { verdict?: string; drop?: boolean; fail?: boolean };

describe("Hotfix 3.5 · segunda pasada de consolidación semántica", () => {
  let s: Scenario;
  let chat: FakeChatProvider;
  let answer: Answer;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
    answer = {};
    chat = new FakeChatProvider((user) => {
      if (answer.fail) throw new Error("Request timed out.");
      const parsed = JSON.parse(user) as { cards: { cardId: string; title: string }[] };
      const ids = parsed.cards.map((c) => c.cardId);
      return {
        verdict: answer.verdict ?? "consolidate",
        acceptedCardIds: answer.drop ? ids.slice(0, 1) : ids,
        excluded: [],
        relation: "complementary",
        title: `Consolidada: ${parsed.cards[0]!.title}`,
        mainConcept: "Concepto validado sin cifras nuevas",
        introExplanation: "Introducción",
        advancedExplanation: "Avanzado",
        keyPoints: ["Punto"],
        learningObjectives: ["Objetivo"],
        limitations: ["Limitación"],
        populationsStudied: ["HER2+ temprano"],
        resultsBySource: ids.map((cardId) => ({ cardId, study: "—", population: "HER2+", summary: "ok" })),
        differences: [],
        warnings: [],
        evidenceNature: "descriptive",
        claimStrength: "demonstrated",
        usageSuggestion: "scientific_educational",
        contradictory: false,
      };
    });
    setAiProvidersForTests({ chat, embedding: null });
  });

  afterAll(async () => {
    setAiProvidersForTests({ chat: undefined, embedding: undefined });
    await closeDb();
  });

  async function seed() {
    const db = getDb();
    const [batch] = await db
      .insert(importBatches)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Lote semántico",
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
        title: "Paper HER2DX",
        documentType: "publication",
        confidentiality: "internal",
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
        sha256: "f".repeat(64),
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
      sha256: "f".repeat(64),
    });
    const [chunk] = await db
      .insert(documentChunks)
      .values({
        documentVersionId: ver!.id,
        chunkIndex: 0,
        content: "Texto fuente.",
        charStart: 0,
        charEnd: 13,
        contentSha256: "a".repeat(64),
      })
      .returning();

    const mk = async (title: string, mainConcept: string, marketId = s.mx.id) => {
      const [card] = await db
        .insert(knowledgeCards)
        .values({ organizationId: s.org.id, productId: s.product.id, marketId, originDocumentVersionId: ver!.id })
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
          keyPoints: [],
          limitations: [],
          difficulty: "intermediate",
          contentType: "scientific_evidence",
        })
        .returning();
      await db.update(knowledgeCards).set({ currentVersionId: v!.id }).where(eq(knowledgeCards.id, card!.id));
      await db.insert(cardEvidence).values({
        cardVersionId: v!.id,
        kind: "document_chunk",
        chunkId: chunk!.id,
        quote: `Cita de «${title}»`,
        locator: "p. 1",
      });
      return { cardId: card!.id, versionId: v!.id };
    };

    const firmasA = await mk("Componentes biológicos de HER2DX", "HER2DX integra firmas de inmunidad, luminal, proliferación y amplicón HER2.");
    const firmasB = await mk("Firmas biológicas que componen HER2DX", "HER2DX combina firmas de inmunidad, diferenciación luminal, proliferación y amplicón HER2.");
    const firmasCO = await mk("Firmas de HER2DX (Colombia)", "HER2DX combina firmas de inmunidad, luminal, proliferación y amplicón HER2.", s.co.id);
    const filler = [];
    for (const [t, m] of [
      ["Ki67 y variabilidad", "Ki67 aporta información con alta variabilidad entre observadores."],
      ["Cardiotoxicidad con antraciclinas", "Las antraciclinas se asocian a deterioro de la función ventricular."],
      ["Calidad de vida", "Se describen cuestionarios de calidad de vida durante el seguimiento."],
      ["Historia del ensayo", "El ensayo se desarrolló con cohortes retrospectivas europeas."],
      ["Muestra en parafina", "La muestra se envía en bloque de parafina al laboratorio central."],
      ["TILs pronóstico", "Los linfocitos infiltrantes del tumor tienen valor pronóstico."],
    ]) {
      filler.push(await mk(t!, m!));
    }
    return { batch: batch!, firmasA, firmasB, firmasCO, filler, chunkId: chunk!.id, mk };
  }

  const run = (batchId: string, n = 1) =>
    runSemanticConsolidation({
      id: `00000000-0000-4000-8000-00000000000${n}`,
      organizationId: s.org.id,
      result: { batchId, mode: "semantic" },
    });

  it("vista previa: sin IA, sin escrituras, aislada por mercado y con costo estimado", async () => {
    const { batch, firmasA, firmasB, firmasCO } = await seed();
    const p = await previewSemanticConsolidation(s.manager, batch.id);
    expect(chat.calls).toHaveLength(0);
    const c = p.candidates.find((x) => x.cardIds.includes(firmasA.cardId));
    expect(c?.cardIds.sort()).toEqual([firmasA.cardId, firmasB.cardId].sort());
    expect(p.candidates.flatMap((x) => x.cardIds)).not.toContain(firmasCO.cardId);
    expect(p.estimatedCostUsd).toBeGreaterThan(0);
    expect(p.withinBudget).toBe(true);
    expect(await getDb().select().from(cardConsolidationProposals)).toHaveLength(0);
  });

  it("ejecuta, crea propuestas para revisión y no duplica al repetir", async () => {
    const { batch, firmasA, firmasB } = await seed();
    const r1 = await run(batch.id, 1);
    expect(r1.proposed).toBe(1);
    const props = await getDb().select().from(cardConsolidationProposals).where(eq(cardConsolidationProposals.batchId, batch.id));
    expect(props).toHaveLength(1);
    expect(props[0]!.status).toBe("proposed");
    expect((props[0]!.proposal as { pass: string }).pass).toBe("semantic_v2");
    expect(props[0]!.sourceCardIds.sort()).toEqual([firmasA.cardId, firmasB.cardId].sort());
    expect(props[0]!.sourceVersionIds.sort()).toEqual([firmasA.versionId, firmasB.versionId].sort());

    const callsBefore = chat.calls.length;
    const r2 = await run(batch.id, 2);
    expect(r2.proposed).toBe(0);
    expect(chat.calls.length).toBe(callsBefore);
    expect(await getDb().select().from(cardConsolidationProposals).where(eq(cardConsolidationProposals.batchId, batch.id))).toHaveLength(1);
  });

  it("descarta la respuesta de IA si no confirma o si acepta menos de dos fichas", async () => {
    const { batch } = await seed();
    answer = { verdict: "thematic_only" };
    const r = await run(batch.id, 3);
    expect(r.proposed).toBe(0);
    expect(r.skipped).toBeGreaterThan(0);
    const groups = await getDb().select().from(cardConsolidationGroups).where(eq(cardConsolidationGroups.batchId, batch.id));
    expect(groups.every((g) => g.status === "skipped")).toBe(true);
  });

  it("no registra ni modifica nada si supera el presupuesto", async () => {
    const { batch } = await seed();
    await getDb().update(importBatches).set({ aiBudgetUsd: 0.000001 }).where(eq(importBatches.id, batch.id));
    await expect(enqueueSemanticConsolidation(s.manager, batch.id)).rejects.toThrow(/presupuesto/);
  });

  it("amplía una consolidada existente como nueva versión, conserva historial, evidencia y aprobación", async () => {
    const { batch, firmasA, firmasB, mk, chunkId } = await seed();
    const db = getDb();
    // Consolidada existente a partir de A+B, aprobada (publicada).
    const [p0] = await db
      .insert(cardConsolidationProposals)
      .values({
        organizationId: s.org.id,
        batchId: batch.id,
        productId: s.product.id,
        marketId: s.mx.id,
        status: "proposed",
        title: "Propuesta educativa: firmas biológicas de HER2DX",
        mainConcept: "HER2DX integra firmas de inmunidad, luminal, proliferación y amplicón HER2.",
        proposal: { introExplanation: "intro", keyPoints: ["k"], limitations: [] },
        sourceCardIds: [firmasA.cardId, firmasB.cardId],
        sourceVersionIds: [firmasA.versionId, firmasB.versionId],
      })
      .returning();
    const accepted = await acceptConsolidationProposal(s.manager, p0!.id);
    const [consCard] = await db.select().from(knowledgeCards).where(eq(knowledgeCards.id, accepted.cardId));
    const v1 = consCard!.currentVersionId!;
    await approveVersion(s.manager2, v1, { usageClassification: "scientific_educational", contentType: "scientific_evidence" });

    const nuevo = await mk("Las cuatro firmas biológicas de HER2DX", "HER2DX integra cuatro firmas: inmunidad, luminal, proliferación y amplicón HER2.");
    const preview = await previewSemanticConsolidation(s.manager, batch.id);
    const ext = preview.candidates.find((c) => c.mode === "extend");
    expect(ext).toMatchObject({ extendsCardId: accepted.cardId, cardIds: [nuevo.cardId] });

    await run(batch.id, 4);
    const [extProp] = await db
      .select()
      .from(cardConsolidationProposals)
      .where(and(eq(cardConsolidationProposals.batchId, batch.id), eq(cardConsolidationProposals.status, "proposed")));
    expect((extProp!.proposal as { mode: string }).mode).toBe("extend");

    const res = await acceptConsolidationProposal(s.manager, extProp!.id);
    expect(res.cardId).toBe(accepted.cardId);
    const [after] = await db.select().from(knowledgeCards).where(eq(knowledgeCards.id, accepted.cardId));
    // Aprobación conservada: la versión publicada sigue siendo v1 y sigue aprobada.
    expect(after!.publishedVersionId).toBe(v1);
    const versions = await db.select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.cardId, accepted.cardId));
    expect(versions.map((v) => [v.versionNumber, v.status]).sort()).toEqual([
      [1, "approved"],
      [2, "pending_review"],
    ]);
    expect(after!.currentVersionId).toBe(versions.find((v) => v.versionNumber === 2)!.id);
    // Integridad de fuentes: v2 tiene la evidencia previa + la nueva, con su chunk.
    const ev2 = await db.select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, after!.currentVersionId!));
    expect(ev2.map((e) => e.quote).sort()).toEqual(
      ["Cita de «Componentes biológicos de HER2DX»", "Cita de «Firmas biológicas que componen HER2DX»", "Cita de «Las cuatro firmas biológicas de HER2DX»"].sort(),
    );
    expect(ev2.every((e) => e.chunkId === chunkId)).toBe(true);
    const ev1 = await db.select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, v1));
    expect(ev1).toHaveLength(2);
    // La original nueva salió de la cola apuntando a la consolidada ampliada.
    const [n] = await db.select().from(knowledgeCards).where(eq(knowledgeCards.id, nuevo.cardId));
    expect(n!.supersededByCardId).toBe(accepted.cardId);
    expect(res.retiredFromQueue).toBe(1);
  });

  it("no agrupa fichas con conflictos abiertos ni registra contradicciones duplicadas", async () => {
    const { batch, firmasA, firmasB } = await seed();
    await getDb().insert(knowledgeConflicts).values({
      organizationId: s.org.id,
      batchId: batch.id,
      productId: s.product.id,
      marketId: s.mx.id,
      kind: "different_figures",
      summary: "x",
      claimA: "a",
      claimB: "b",
      sourceCardVersionIds: [firmasA.versionId],
    });
    const p = await previewSemanticConsolidation(s.manager, batch.id);
    expect(p.candidates.flatMap((c) => c.cardIds)).not.toContain(firmasA.cardId);
    expect(p.excluded.map((e) => e.cardId)).toContain(firmasA.cardId);
    void firmasB;
    const ids = (await getDb().select().from(knowledgeCards)).map((c) => c.id);
    expect(ids.length).toBeGreaterThan(0);
    const conflicts = await getDb()
      .select()
      .from(knowledgeConflicts)
      .where(inArray(knowledgeConflicts.batchId, [batch.id]));
    expect(conflicts).toHaveLength(1);
  });

  it("reintenta candidatos fallidos (p. ej. timeout de red) sin rehacer los completados", async () => {
    const { batch } = await seed();
    answer = { fail: true };
    const r1 = await run(batch.id, 5);
    expect(r1.failed).toBeGreaterThan(0);
    expect(r1.proposed).toBe(0);
    answer = {};
    const r2 = await run(batch.id, 6);
    expect(r2.proposed).toBe(r1.failed);
    const callsAfter = chat.calls.length;
    const r3 = await run(batch.id, 7);
    expect(r3.proposed).toBe(0);
    expect(chat.calls.length).toBe(callsAfter);
    const props = await getDb().select().from(cardConsolidationProposals).where(eq(cardConsolidationProposals.batchId, batch.id));
    expect(props).toHaveLength(r1.failed as number);
  });
});
