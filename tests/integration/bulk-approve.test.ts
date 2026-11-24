import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import {
  auditLogs,
  cardConsolidationProposals,
  documentVersions,
  documents,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
  processingJobs,
} from "@/db/schema";
import { bulkApprovePendingCards, previewBulkApproval } from "@/modules/cards/bulk-approve";
import { approveVersion } from "@/modules/cards/service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

describe("Revisión de fichas · aprobación en bloque", () => {
  let s: Scenario;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
  });

  afterAll(async () => {
    await closeDb();
  });

  async function docVersion(documentType: "publication" | "commercial_guide") {
    const db = getDb();
    const [doc] = await db
      .insert(documents)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: s.mx.id,
        title: documentType,
        documentType,
        confidentiality: "internal",
        createdById: s.manager.userId,
      })
      .returning();
    const [v] = await db
      .insert(documentVersions)
      .values({
        documentId: doc!.id,
        versionNumber: 1,
        storageKey: `k-${documentType}`,
        originalFilename: "f.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        sha256: (documentType === "publication" ? "a" : "b").repeat(64),
        status: "processed",
        uploadedById: s.manager.userId,
      })
      .returning();
    return v!.id;
  }

  async function card(opts: {
    title: string;
    origin?: string | null;
    contentType?: "scientific_evidence" | "sop" | "pricing" | null;
    authorId?: string | null;
    status?: "pending_review" | "draft";
    marketId?: string;
  }) {
    const db = getDb();
    const [c] = await db
      .insert(knowledgeCards)
      .values({
        organizationId: s.org.id,
        productId: s.product.id,
        marketId: opts.marketId ?? s.mx.id,
        originDocumentVersionId: opts.origin ?? null,
      })
      .returning();
    const [v] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: c!.id,
        versionNumber: 1,
        status: opts.status ?? "pending_review",
        origin: "ai_extraction",
        title: opts.title,
        mainConcept: "concepto",
        introExplanation: "intro",
        advancedExplanation: "adv",
        difficulty: "intermediate",
        contentType: opts.contentType === undefined ? "scientific_evidence" : opts.contentType,
        authorId: opts.authorId ?? null,
      })
      .returning();
    await db.update(knowledgeCards).set({ currentVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
    return { cardId: c!.id, versionId: v!.id };
  }

  async function seed() {
    const pub = await docVersion("publication");
    const com = await docVersion("commercial_guide");
    const ok1 = await card({ title: "OK 1", origin: pub });
    const ok2 = await card({ title: "OK SOP", origin: pub, contentType: "sop" });
    const conflicted = await card({ title: "Conflicto", origin: pub });
    const inProposal = await card({ title: "En propuesta", origin: pub });
    const commercial = await card({ title: "Comercial", origin: com });
    const own = await card({ title: "Propia", authorId: s.manager.userId });
    const noType = await card({ title: "Sin tipo", origin: pub, contentType: null });
    const pricing = await card({ title: "Precio", origin: pub, contentType: "pricing" });
    const draft = await card({ title: "Borrador", origin: pub, status: "draft" });
    const otherMarket = await card({ title: "Colombia", origin: pub, marketId: s.co.id });
    await getDb().insert(knowledgeConflicts).values({
      organizationId: s.org.id,
      productId: s.product.id,
      marketId: s.mx.id,
      kind: "other",
      summary: "x",
      claimA: "a",
      claimB: "b",
      sourceCardVersionIds: [conflicted.versionId],
    });
    await getDb().insert(cardConsolidationProposals).values({
      organizationId: s.org.id,
      productId: s.product.id,
      marketId: s.mx.id,
      status: "proposed",
      title: "P",
      mainConcept: "P",
      proposal: {},
      sourceCardIds: [inProposal.cardId],
      sourceVersionIds: [inProposal.versionId],
    });
    return { ok1, ok2, conflicted, inProposal, commercial, own, noType, pricing, draft, otherMarket };
  }

  const scope = () => ({ productId: s.product.id, marketId: s.mx.id });

  it("vista previa: solo excluye las críticas (conflicto) y las técnicamente imposibles", async () => {
    const c = await seed();
    const p = await previewBulkApproval(s.manager, scope());
    expect(p.eligible.map((e) => e.cardId).sort()).toEqual(
      [c.ok1.cardId, c.ok2.cardId, c.commercial.cardId, c.own.cardId].sort(),
    );
    const byId = new Map(p.eligible.map((e) => [e.cardId, e]));
    expect(byId.get(c.ok2.cardId)!.usageClassification).toBe("internal_operational");
    expect(byId.get(c.commercial.cardId)).toMatchObject({ usageClassification: "internal_operational", commercialMaterial: true });
    expect(byId.get(c.own.cardId)).toMatchObject({ selfApproval: true, usageClassification: "scientific_educational" });
    expect(p.byReason).toEqual({
      open_conflict: 1,
      open_consolidation_proposal: 1,
      missing_content_type: 1,
      requires_explicit_expiry: 1,
    });
    expect(p.selfApprovals).toBe(1);
    expect(p.commercialAsInternal).toBe(1);
    expect(p.total).toBe(8); // ni borradores ni otro mercado
  });

  it("exige confirmar la cantidad exacta", async () => {
    await seed();
    await expect(bulkApprovePendingCards(s.manager, scope(), { confirmCount: 2 })).rejects.toThrow(/Recargá/);
  });

  it("aprueba todas menos las críticas; comercial como interno y autoaprobación auditada", async () => {
    const c = await seed();
    const r = await bulkApprovePendingCards(s.manager, scope(), { confirmCount: 4 });
    expect(r.approved).toBe(4);
    expect(r.failed).toHaveLength(0);
    const versions = await getDb()
      .select()
      .from(knowledgeCardVersions)
      .where(inArray(knowledgeCardVersions.cardId, Object.values(c).map((x) => x.cardId)));
    const byCard = new Map(versions.map((v) => [v.cardId, v]));
    for (const k of ["ok1", "ok2", "commercial", "own"] as const) {
      expect(byCard.get(c[k].cardId)!.status).toBe("approved");
      expect(byCard.get(c[k].cardId)!.commercialAuthorizedAt).toBeNull();
    }
    expect(byCard.get(c.commercial.cardId)!.usageClassification).toBe("internal_operational");
    expect(byCard.get(c.own.cardId)!.reviewNotes).toMatch(/separación de funciones/);
    for (const k of ["conflicted", "inProposal", "noType", "pricing"] as const) {
      expect(byCard.get(c[k].cardId)!.status).toBe("pending_review");
    }
    const [card] = await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.id, c.ok1.cardId));
    expect(card!.publishedVersionId).toBe(c.ok1.versionId);
    const jobs = await getDb().select().from(processingJobs).where(eq(processingJobs.kind, "card_indexing"));
    expect(jobs).toHaveLength(4);
    const audit = await getDb().select().from(auditLogs).where(eq(auditLogs.action, "cards.bulk_approved"));
    expect(audit[0]!.metadata).toMatchObject({
      approved: 4,
      commercialAuthorized: false,
      separationOfDutiesWaived: true,
      selfApprovals: [c.own.cardId],
    });
  });

  it("la aprobación individual sigue impidiendo aprobar lo que uno redactó", async () => {
    const c = await seed();
    await expect(
      approveVersion(s.manager, c.own.versionId, { usageClassification: "scientific_educational", contentType: "scientific_evidence" }),
    ).rejects.toThrow(/separación de funciones/);
  });

  it("los representantes no pueden aprobar en bloque", async () => {
    await seed();
    await expect(previewBulkApproval(s.rep, scope())).rejects.toThrow();
  });
});
