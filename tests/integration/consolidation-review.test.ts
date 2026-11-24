import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import {
  cardConsolidationProposals,
  cardEvidence,
  documentChunks,
  documentVersions,
  documents,
  knowledgeCardVersions,
  knowledgeCards,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import {
  acceptConsolidationProposal,
  getConsolidationProposalDetail,
  rejectConsolidationProposal,
  updateConsolidationProposal,
} from "@/modules/import/consolidation-review";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

describe("UX consolidación · detalle / edición / aceptación", () => {
  let s: Scenario;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
  });

  afterAll(async () => {
    await closeDb();
  });

  async function seedProposalWithEvidence() {
    const db = getDb();
    const [doc] = await db
      .insert(documents)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Doc fuente",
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
        storageKey: "test/key",
        originalFilename: "fuente.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
        sha256: "a".repeat(64),
        status: "processed",
        uploadedById: s.manager.userId,
      })
      .returning();
    await db.update(documents).set({ currentVersionId: ver!.id }).where(eq(documents.id, doc!.id));
    const [chunk] = await db
      .insert(documentChunks)
      .values({
        documentVersionId: ver!.id,
        chunkIndex: 0,
        content: "Cita literal verificable sobre pCR.",
        pageStart: 3,
        pageEnd: 3,
        sectionTitle: "Resultados",
        charStart: 0,
        charEnd: 40,
        contentSha256: "b".repeat(64),
      })
      .returning();

    const sourceIds: { cardId: string; versionId: string }[] = [];
    for (let i = 0; i < 2; i++) {
      const [card] = await db
        .insert(knowledgeCards)
        .values({
          organizationId: s.org.id,
          productId: s.product.id,
          marketId: s.mx.id,
          originDocumentVersionId: ver!.id,
        })
        .returning();
      const [cv] = await db
        .insert(knowledgeCardVersions)
        .values({
          cardId: card!.id,
          versionNumber: 1,
          status: "pending_review",
          origin: "ai_extraction",
          title: `Fuente ${i}`,
          mainConcept: "pCR HER2DX",
          introExplanation: "intro",
          advancedExplanation: "adv",
          keyPoints: ["kp"],
          limitations: ["lim fuente"],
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
        quote: "Cita literal verificable sobre pCR.",
        locator: "p. 3",
      });
      sourceIds.push({ cardId: card!.id, versionId: cv!.id });
    }

    const [proposal] = await db
      .insert(cardConsolidationProposals)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        status: "proposed",
        title: "Propuesta pCR",
        mainConcept: "pCR HER2DX",
        proposal: {
          title: "Propuesta pCR",
          mainConcept: "pCR HER2DX",
          introExplanation: "Explicación base",
          advancedExplanation: "Detalle",
          keyPoints: ["punto 1", "punto 2"],
          limitations: ["lim propuesta"],
          warnings: ["advertencia"],
          differences: [],
          populationsStudied: ["HER2+"],
          sourceCardIds: sourceIds.map((s) => s.cardId),
          contradictory: false,
        },
        sourceCardIds: sourceIds.map((x) => x.cardId),
        sourceVersionIds: sourceIds.map((x) => x.versionId),
        differences: [],
        warnings: ["advertencia"],
      })
      .returning();

    return { proposal: proposal!, sourceIds, doc: doc! };
  }

  it("abre detalle con fuentes, citas y sin inventar referencias", async () => {
    const { proposal } = await seedProposalWithEvidence();
    const detail = await getConsolidationProposalDetail(s.manager, proposal.id);
    expect(detail.sourceCards.length).toBe(2);
    expect(detail.evidence.length).toBeGreaterThan(0);
    expect(detail.evidence.every((e) => e.quote?.includes("Cita literal"))).toBe(true);
    expect(detail.documents.length).toBe(1);
    expect(detail.proposal.status).toBe("proposed");
    expect(detail.presentation.evidence.length).toBe(1);
    expect(detail.presentation.evidence[0]!.occurrenceCount).toBe(2);
    expect(detail.presentation.scientificClaim).toBe(proposal.mainConcept);
    expect(detail.presentation.claimSupport.length).toBeGreaterThan(0);
  });

  it("edita propuesta y deja estado edited con auditoría", async () => {
    const { proposal } = await seedProposalWithEvidence();
    await updateConsolidationProposal(s.manager, proposal.id, {
      title: "Título corregido",
      mainConcept: "Concepto corregido",
      themeLabel: "Neoadyuvancia",
      subthemeLabel: "pCR",
      introExplanation: "Nueva explicación",
      advancedExplanation: "Avanzado",
      keyPoints: ["a", "b"],
      limitations: ["lim"],
      warnings: [],
      differences: [],
      populationsStudied: [],
      editorNotes: "Revisar redacción",
      needsExtraScientificReview: true,
    });
    const detail = await getConsolidationProposalDetail(s.manager, proposal.id);
    expect(detail.proposal.status).toBe("edited");
    expect(detail.proposal.title).toBe("Título corregido");
    expect(detail.body.needsExtraScientificReview).toBe(true);
    expect(detail.body.subthemeLabel).toBe("pCR");
    expect(detail.presentation.theme).toBe("Neoadyuvancia");
    expect(detail.history.some((h) => h.action === "consolidation.edited")).toBe(true);
  });

  it("rechaza temática que es una afirmación de resultado", async () => {
    const { proposal } = await seedProposalWithEvidence();
    await expect(
      updateConsolidationProposal(s.manager, proposal.id, {
        title: proposal.title,
        mainConcept: proposal.mainConcept,
        themeLabel: "Las presentaciones reportan un RFI de 96.3% a 10 años para APT en la población estudiada",
        introExplanation: "Explicación base",
        keyPoints: ["punto 1"],
        limitations: [],
      }),
    ).rejects.toBeInstanceOf(DomainError);
  });

  it("acepta creando ficha pending_review idempotente y sin publicar", async () => {
    const { proposal } = await seedProposalWithEvidence();
    const first = await acceptConsolidationProposal(s.manager, proposal.id, "ok");
    expect(first.cardId).toBeTruthy();
    expect(first.idempotent).toBe(false);

    const [card] = await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.id, first.cardId!));
    expect(card!.publishedVersionId).toBeNull();
    const [ver] = await getDb()
      .select()
      .from(knowledgeCardVersions)
      .where(eq(knowledgeCardVersions.id, card!.currentVersionId!));
    expect(ver!.status).toBe("pending_review");
    expect(ver!.usageClassification).toBe("pending_review");

    const evidence = await getDb().select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, ver!.id));
    expect(evidence.length).toBeGreaterThan(0);

    const second = await acceptConsolidationProposal(s.manager, proposal.id, "otra vez");
    expect(second.idempotent).toBe(true);
    expect(second.cardId).toBe(first.cardId);

    const proposals = await getDb()
      .select()
      .from(cardConsolidationProposals)
      .where(eq(cardConsolidationProposals.id, proposal.id));
    expect(proposals[0]!.resultingCardId).toBe(first.cardId);
  });

  it("rechaza exige motivo y conserva historial", async () => {
    const { proposal } = await seedProposalWithEvidence();
    await expect(rejectConsolidationProposal(s.manager, proposal.id, "no")).rejects.toBeInstanceOf(DomainError);
    await rejectConsolidationProposal(s.manager, proposal.id, "Fuera de alcance para MX");
    const detail = await getConsolidationProposalDetail(s.manager, proposal.id);
    expect(detail.proposal.status).toBe("rejected");
    expect(detail.proposal.reviewNotes).toContain("Fuera de alcance");
    expect(detail.history.some((h) => h.action === "consolidation.rejected")).toBe(true);
  });

  it("manager CO no puede editar propuesta MX", async () => {
    const { proposal } = await seedProposalWithEvidence();
    await expect(
      updateConsolidationProposal(s.managerCo, proposal.id, {
        title: "Hack",
        mainConcept: "Hack concept longer",
        introExplanation: "x",
        keyPoints: ["a"],
        limitations: [],
      }),
    ).rejects.toBeInstanceOf(DomainError);
  });
});
