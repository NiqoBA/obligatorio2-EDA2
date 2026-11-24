import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import {
  auditLogs,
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
  knowledgeConflicts,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { approveVersion, editCard, listCards, rejectVersion } from "@/modules/cards/service";
import { acceptConsolidationProposal } from "@/modules/import/consolidation-review";
import {
  applyBatchQueue,
  previewBatchQueue,
  restoreCardToReviewQueue,
} from "@/modules/import/consolidation-queue";
import { searchByVector } from "@/modules/retrieval/search";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

describe("Hotfix 3.5 · consolidación y cola de revisión", () => {
  let s: Scenario;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
  });

  afterAll(async () => {
    await closeDb();
  });

  /**
   * 6 originales (c0..c5) de un documento del lote, cada una con su cita.
   * p1 = {c0,c1} · p2 = {c2,c3,c5} (c5 con conflicto abierto) · p3 = duplicado de p1 · c4 independiente.
   */
  async function seed() {
    const db = getDb();
    const [batch] = await db
      .insert(importBatches)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Lote cola",
        status: "pending_review",
        createdById: s.manager.userId,
      })
      .returning();
    const [doc] = await db
      .insert(documents)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Presentación HER2DX",
        documentType: "scientific_presentation",
        confidentiality: "internal",
        createdById: s.manager.userId,
      })
      .returning();
    const [ver] = await db
      .insert(documentVersions)
      .values({
        documentId: doc!.id,
        versionNumber: 1,
        storageKey: "test/key",
        originalFilename: "her2dx.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
        sha256: "c".repeat(64),
        status: "processed",
        uploadedById: s.manager.userId,
      })
      .returning();
    await db.insert(importBatchItems).values({
      batchId: batch!.id,
      originalFilename: "her2dx.pdf",
      stage: "pending_review",
      documentId: doc!.id,
      documentVersionId: ver!.id,
      sha256: "c".repeat(64),
    });
    const [chunk] = await db
      .insert(documentChunks)
      .values({
        documentVersionId: ver!.id,
        chunkIndex: 0,
        content: "Cita literal del documento.",
        pageStart: 2,
        pageEnd: 2,
        charStart: 0,
        charEnd: 27,
        contentSha256: "d".repeat(64),
      })
      .returning();

    const cards: { cardId: string; versionId: string }[] = [];
    for (let i = 0; i < 6; i++) {
      const [card] = await db
        .insert(knowledgeCards)
        .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, originDocumentVersionId: ver!.id })
        .returning();
      const [cv] = await db
        .insert(knowledgeCardVersions)
        .values({
          cardId: card!.id,
          versionNumber: 1,
          status: "pending_review",
          origin: "ai_extraction",
          title: `Original ${i}`,
          mainConcept: `Concepto ${i}`,
          introExplanation: "intro",
          advancedExplanation: "adv",
          keyPoints: ["kp"],
          limitations: [],
          difficulty: "intermediate",
          usageClassification: "pending_review",
          contentType: "scientific_evidence",
        })
        .returning();
      await db.update(knowledgeCards).set({ currentVersionId: cv!.id }).where(eq(knowledgeCards.id, card!.id));
      await db.insert(cardEvidence).values({
        cardVersionId: cv!.id,
        kind: "document_chunk",
        chunkId: chunk!.id,
        quote: `Cita literal ${i}`,
        locator: "p. 2",
      });
      cards.push({ cardId: card!.id, versionId: cv!.id });
    }

    await db.insert(knowledgeConflicts).values({
      organizationId: s.org.id,
      batchId: batch!.id,
      productId: s.product.id,
      marketId: s.mx.id,
      kind: "different_figures",
      summary: "Diferencia numérica",
      claimA: "A",
      claimB: "B",
      sourceCardVersionIds: [cards[5]!.versionId],
    });

    const mk = async (title: string, idx: number[], createdAt = new Date()) => {
      const src = idx.map((i) => cards[i]!);
      const [p] = await db
        .insert(cardConsolidationProposals)
        .values({
          organizationId: s.org.id,
          batchId: batch!.id,
          productId: s.product.id,
          marketId: s.mx.id,
          status: "proposed",
          title,
          mainConcept: title,
          proposal: { introExplanation: "intro", keyPoints: ["k"], limitations: [] },
          sourceCardIds: src.map((x) => x.cardId),
          sourceVersionIds: src.map((x) => x.versionId),
          createdAt,
        })
        .returning();
      return p!;
    };
    const p1 = await mk("P1", [0, 1], new Date("2026-11-05T00:00:00Z"));
    const p2 = await mk("P2", [2, 3, 5], new Date("2026-11-05T00:01:00Z"));
    const p3 = await mk("P3 duplicada", [1, 0], new Date("2026-11-05T00:02:00Z"));
    return { batch: batch!, cards, p1, p2, p3 };
  }

  const cardRow = async (id: string) =>
    (await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.id, id)))[0]!;
  const queue = (q: "pending" | "pending_consolidated" | "pending_independent" | "incorporated") =>
    listCards(s.manager, { productId: s.product.id, marketId: s.mx.id, queue: q });

  it("aceptar retira de la cola solo las originales cubiertas, conserva evidencia y audita", async () => {
    const { cards, p1 } = await seed();
    const res = await acceptConsolidationProposal(s.manager, p1.id);
    expect(res.status).toBe("accepted");
    expect(res.retiredFromQueue).toBe(2);

    const c0 = await cardRow(cards[0]!.cardId);
    expect(c0.supersededByCardId).toBe(res.cardId);
    expect(c0.supersededReason).toBe("consolidation");
    expect(c0.supersededByProposalId).toBe(p1.id);
    // Contenido y estado de la original intactos
    const [v0] = await getDb().select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, cards[0]!.versionId));
    expect(v0!.status).toBe("pending_review");
    expect(v0!.title).toBe("Original 0");
    // Evidencia original intacta + heredada en la consolidada
    const origEv = await getDb().select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, cards[0]!.versionId));
    expect(origEv).toHaveLength(1);
    const [consolidated] = await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.id, res.cardId));
    const consEv = await getDb()
      .select()
      .from(cardEvidence)
      .where(eq(cardEvidence.cardVersionId, consolidated!.currentVersionId!));
    expect(consEv.map((e) => e.quote).sort()).toEqual(["Cita literal 0", "Cita literal 1"]);
    expect(consEv.every((e) => e.chunkId)).toBe(true);

    // Cola: 1 consolidada + 4 independientes (c2,c3,c4,c5); 2 incorporadas
    expect((await queue("pending")).length).toBe(5);
    expect((await queue("pending_consolidated")).map((c) => c.cardId)).toEqual([res.cardId]);
    expect((await queue("pending_independent")).length).toBe(4);
    expect((await queue("incorporated")).map((c) => c.cardId).sort()).toEqual(
      [cards[0]!.cardId, cards[1]!.cardId].sort(),
    );

    const audits = await getDb()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "card.superseded_by_consolidation"), eq(auditLogs.entityType, "knowledge_card")));
    expect(audits).toHaveLength(2);
  });

  it("aceptar dos veces y aceptar una propuesta duplicada no crea fichas duplicadas", async () => {
    const { p1, p3 } = await seed();
    const first = await acceptConsolidationProposal(s.manager, p1.id);
    const again = await acceptConsolidationProposal(s.manager, p1.id);
    expect(again.idempotent).toBe(true);
    expect(again.cardId).toBe(first.cardId);

    const before = (await getDb().select().from(knowledgeCards)).length;
    const dup = await acceptConsolidationProposal(s.manager, p3.id);
    expect(dup.status).toBe("merged");
    expect(dup.cardId).toBe(first.cardId);
    expect((await getDb().select().from(knowledgeCards)).length).toBe(before);
    const [p3row] = await getDb().select().from(cardConsolidationProposals).where(eq(cardConsolidationProposals.id, p3.id));
    expect(p3row!.status).toBe("merged");
    expect(p3row!.resultingCardId).toBe(first.cardId);
  });

  it("no retira fichas con conflicto abierto ni independientes", async () => {
    const { cards, p2, batch } = await seed();
    await acceptConsolidationProposal(s.manager, p2.id);
    expect((await cardRow(cards[2]!.cardId)).supersededByCardId).not.toBeNull();
    expect((await cardRow(cards[3]!.cardId)).supersededByCardId).not.toBeNull();
    expect((await cardRow(cards[5]!.cardId)).supersededByCardId).toBeNull(); // conflicto
    expect((await cardRow(cards[4]!.cardId)).supersededByCardId).toBeNull(); // independiente

    const preview = await previewBatchQueue(s.manager, batch.id);
    expect(preview.summary.keptByConflict).toBe(1);
    expect(preview.openConflicts).toBe(1);
  });

  it("no toca fichas aprobadas y bloquea acciones sobre incorporadas", async () => {
    const { cards, p1 } = await seed();
    // c1 aprobada antes de aceptar la consolidación
    await approveVersion(s.manager2, cards[1]!.versionId, {
      usageClassification: "scientific_educational",
      contentType: "scientific_evidence",
    });
    await acceptConsolidationProposal(s.manager, p1.id);
    const c1 = await cardRow(cards[1]!.cardId);
    expect(c1.supersededByCardId).toBeNull();
    expect(c1.publishedVersionId).toBe(cards[1]!.versionId);

    // c0 incorporada → no se puede aprobar ni editar sin devolverla a la cola
    await expect(
      approveVersion(s.manager2, cards[0]!.versionId, {
        usageClassification: "scientific_educational",
        contentType: "scientific_evidence",
      }),
    ).rejects.toThrow(DomainError);
    await expect(
      editCard(s.manager, cards[0]!.cardId, {
        baseVersionId: cards[0]!.versionId,
        title: "Título editado",
        categoryId: null,
        mainConcept: "Concepto editado suficientemente largo",
        introExplanation: "Introducción editada suficientemente larga",
        advancedExplanation: "Explicación avanzada suficientemente larga",
        keyPoints: [],
        learningObjectives: [],
        prerequisites: [],
        limitations: [],
        difficulty: "basic",
        changeSummary: "Edición de prueba",
      }),
    ).rejects.toThrow(/consolidada/);
  });

  it("reparación de lote existente: vista previa, aplicación idempotente y duplicadas", async () => {
    const { batch, cards, p1, p3 } = await seed();
    const db = getDb();
    // Simula el estado previo al hotfix: dos consolidadas aceptadas con el mismo set, sin retirar originales.
    const legacyAccept = async (p: typeof p1) => {
      const [card] = await db
        .insert(knowledgeCards)
        .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id })
        .returning();
      const [v] = await db
        .insert(knowledgeCardVersions)
        .values({
          cardId: card!.id,
          versionNumber: 1,
          status: "pending_review",
          origin: "manual",
          title: p.title,
          mainConcept: p.title,
          introExplanation: "i",
          advancedExplanation: "",
          difficulty: "intermediate",
        })
        .returning();
      await db.update(knowledgeCards).set({ currentVersionId: v!.id }).where(eq(knowledgeCards.id, card!.id));
      await db
        .update(cardConsolidationProposals)
        .set({ status: "accepted", resultingCardId: card!.id })
        .where(eq(cardConsolidationProposals.id, p.id));
      return card!.id;
    };
    const canonical = await legacyAccept(p1);
    const duplicate = await legacyAccept(p3);

    const preview = await previewBatchQueue(s.manager, batch.id);
    expect(preview.summary.queueBefore).toBe(8); // 6 originales + 2 consolidadas
    expect(preview.summary.originalsToRetire).toBe(2);
    expect(preview.duplicates).toEqual([expect.objectContaining({ cardId: duplicate, canonicalCardId: canonical })]);
    expect(preview.summary.queueAfter).toBe(5); // 1 consolidada + c2..c5
    // La vista previa no escribe
    expect((await cardRow(cards[0]!.cardId)).supersededByCardId).toBeNull();

    const first = await applyBatchQueue(s.manager, batch.id);
    expect(first.retiredOriginals).toHaveLength(2);
    expect(first.retiredDuplicates).toEqual([duplicate]);
    expect((await cardRow(cards[0]!.cardId)).supersededByCardId).toBe(canonical);
    expect((await cardRow(duplicate)).supersededReason).toBe("duplicate_consolidation");

    const second = await applyBatchQueue(s.manager, batch.id);
    expect(second.retiredOriginals).toHaveLength(0);
    expect(second.retiredDuplicates).toHaveLength(0);
    const after = await previewBatchQueue(s.manager, batch.id);
    expect(after.summary.queueBefore).toBe(5);
    expect(after.summary.queueAfter).toBe(5);
    const batchAudits = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "consolidation.queue_applied"), eq(auditLogs.entityId, batch.id)));
    expect(batchAudits).toHaveLength(1);
  });

  it("rechazar la consolidada devuelve sus originales a la cola; devolución manual se respeta", async () => {
    const { batch, cards, p1, p2 } = await seed();
    const r1 = await acceptConsolidationProposal(s.manager, p1.id);
    const [cons] = await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.id, r1.cardId));
    await rejectVersion(s.manager2, cons!.currentVersionId!, "No refleja correctamente las fuentes");
    expect((await cardRow(cards[0]!.cardId)).supersededByCardId).toBeNull();
    expect((await cardRow(cards[1]!.cardId)).supersededByCardId).toBeNull();
    const reapply = await applyBatchQueue(s.manager, batch.id);
    expect(reapply.retiredOriginals).toHaveLength(0); // consolidada inactiva: siguen en cola

    await acceptConsolidationProposal(s.manager, p2.id);
    await restoreCardToReviewQueue(s.manager, cards[2]!.cardId, "Necesita decisión individual");
    expect((await cardRow(cards[2]!.cardId)).supersededByCardId).toBeNull();
    await applyBatchQueue(s.manager, batch.id);
    expect((await cardRow(cards[2]!.cardId)).supersededByCardId).toBeNull();
    expect((await cardRow(cards[3]!.cardId)).supersededByCardId).not.toBeNull();
  });

  it("la recuperación semántica nunca sirve fichas pendientes, consolidadas ni incorporadas", async () => {
    const { cards, p1 } = await seed();
    const r = await acceptConsolidationProposal(s.manager, p1.id);
    const [cons] = await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.id, r.cardId));
    const vec = Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0));
    const versionIds = [cons!.currentVersionId!, cards[0]!.versionId, cards[4]!.versionId];
    await getDb()
      .insert(cardEmbeddings)
      .values(
        versionIds.map((id) => ({
          cardVersionId: id,
          segmentIndex: 0,
          content: "HER2DX",
          contentSha256: "e".repeat(64),
          provider: "test",
          model: "test-model",
          embedding: vec,
        })),
      );
    const results = await searchByVector(
      s.rep,
      {
        query: "HER2DX",
        productId: s.product.id,
        marketId: s.mx.id,
        usageClassifications: ["scientific_educational", "internal_operational"],
        limit: 8,
      } as never,
      vec,
      "test-model",
    );
    expect(results).toHaveLength(0);
    const stored = await getDb().select().from(cardEmbeddings).where(inArray(cardEmbeddings.cardVersionId, versionIds));
    expect(stored).toHaveLength(3);
  });
});
