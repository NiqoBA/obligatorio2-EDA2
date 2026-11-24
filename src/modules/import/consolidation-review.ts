import "server-only";

import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { statusAfterNewVersion } from "@/modules/cards/workflow";
import { z } from "zod";
import { getDb, type Tx } from "@/db/client";
import {
  approvalRecords,
  auditLogs,
  bibliographicReferences,
  cardConsolidationGroups,
  cardConsolidationProposals,
  cardEvidence,
  documentChunks,
  documentVersions,
  documents,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
  users, importBatches } from "@/db/schema";
import { visibleIn } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import {
  ORIGINAL_REF_PENDING_LABEL,
  classifyDocumentTier,
  dedupeAndClassifyReferences,
  dedupeEvidence,
  looksLikeScientificClaim,
  mapClaimsToEvidence,
  originalReferencePending,
  resolveThemeFields,
} from "./consolidation-presentation";
import { sourceSetKey } from "./consolidation-queue-plan";
import { applyBatchQueuePlan } from "./consolidation-queue";

type Meta = { ipAddress?: string | null };

export type ProposalBody = {
  title?: string;
  mainConcept?: string;
  introExplanation?: string;
  advancedExplanation?: string;
  keyPoints?: string[];
  learningObjectives?: string[];
  limitations?: string[];
  populationsStudied?: string[];
  resultsBySource?: { cardId: string; summary: string }[];
  differences?: string[];
  warnings?: string[];
  contradictory?: boolean;
  sourceCardIds?: string[];
  /** Manager-editable theme label (not a clinical claim). */
  themeLabel?: string;
  /** Optional narrower topic under theme. */
  subthemeLabel?: string;
  /** Verified bibliographic reference linked by reviewer as original source. */
  verifiedOriginalReferenceId?: string | null;
  /** Free-text editorial notes; must not add unsupported clinical claims. */
  editorNotes?: string;
  needsExtraScientificReview?: boolean;
  /** Second (semantic) pass metadata. */
  pass?: string;
  mode?: "new" | "extend";
  /** When mode=extend: consolidated card that receives a new version on acceptance. */
  extendsCardId?: string | null;
  extendsTitle?: string | null;
  relation?: "equivalent" | "complementary" | null;
  usageSuggestion?: string;
  usageSuggestionLabel?: string;
  evidenceNature?: string;
  claimStrength?: string;
  deterministicChecks?: { relation?: string; warnings?: string[]; minSimilarity?: number; vectorSource?: string };
  excludedByAi?: { cardId: string; reason: string }[];
};

const editSchema = z.object({
  title: z.string().trim().min(3).max(300),
  mainConcept: z.string().trim().min(3).max(500),
  themeLabel: z.string().trim().max(200).optional().nullable(),
  subthemeLabel: z.string().trim().max(200).optional().nullable(),
  verifiedOriginalReferenceId: z.string().uuid().optional().nullable(),
  introExplanation: z.string().trim().min(1).max(8000),
  advancedExplanation: z.string().trim().max(12000).optional().nullable(),
  keyPoints: z.array(z.string().trim().min(1).max(500)).max(12),
  limitations: z.array(z.string().trim().min(1).max(500)).max(12),
  warnings: z.array(z.string().trim().min(1).max(500)).max(12).optional(),
  differences: z.array(z.string().trim().min(1).max(500)).max(12).optional(),
  populationsStudied: z.array(z.string().trim().min(1).max(300)).max(8).optional(),
  editorNotes: z.string().trim().max(4000).optional().nullable(),
  needsExtraScientificReview: z.boolean().optional(),
});

export type ConsolidationProposalEdit = z.infer<typeof editSchema>;

function asBody(raw: Record<string, unknown> | null | undefined): ProposalBody {
  return (raw ?? {}) as ProposalBody;
}

function linesFromTextarea(value: string | null | undefined): string[] {
  if (!value?.trim()) return [];
  return value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export async function getConsolidationProposalDetail(actor: Actor, proposalId: string) {
  requirePermission(actor, "documents:read");
  const db = getDb();
  const [proposal] = await db
    .select()
    .from(cardConsolidationProposals)
    .where(eq(cardConsolidationProposals.id, proposalId))
    .limit(1);
  if (!proposal || proposal.organizationId !== actor.organizationId) {
    throw new DomainError("NOT_FOUND", "Propuesta no encontrada");
  }
  requireMarketAccess(actor, proposal.marketId);

  const body = asBody(proposal.proposal);
  const sourceCardIds = (proposal.sourceCardIds?.length ? proposal.sourceCardIds : body.sourceCardIds) ?? [];
  const sourceVersionIds = proposal.sourceVersionIds ?? [];

  const sourceCards =
    sourceCardIds.length === 0
      ? []
      : await db
          .select({
            cardId: knowledgeCards.id,
            versionId: knowledgeCardVersions.id,
            title: knowledgeCardVersions.title,
            mainConcept: knowledgeCardVersions.mainConcept,
            status: knowledgeCardVersions.status,
            limitations: knowledgeCardVersions.limitations,
            originDocumentVersionId: knowledgeCards.originDocumentVersionId,
          })
          .from(knowledgeCards)
          .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
          .where(inArray(knowledgeCards.id, sourceCardIds));

  const versionIdsForEvidence = [
    ...new Set([...sourceVersionIds, ...sourceCards.map((c) => c.versionId)].filter(Boolean)),
  ];
  const evidence =
    versionIdsForEvidence.length === 0
      ? []
      : await db
          .select({
            id: cardEvidence.id,
            cardVersionId: cardEvidence.cardVersionId,
            kind: cardEvidence.kind,
            quote: cardEvidence.quote,
            locator: cardEvidence.locator,
            chunkId: cardEvidence.chunkId,
            referenceId: cardEvidence.referenceId,
            pageStart: documentChunks.pageStart,
            pageEnd: documentChunks.pageEnd,
            sectionTitle: documentChunks.sectionTitle,
          })
          .from(cardEvidence)
          .leftJoin(documentChunks, eq(documentChunks.id, cardEvidence.chunkId))
          .where(inArray(cardEvidence.cardVersionId, versionIdsForEvidence));

  const originVersionIds = [
    ...new Set(sourceCards.map((c) => c.originDocumentVersionId).filter(Boolean) as string[]),
  ];
  const docs =
    originVersionIds.length === 0
      ? []
      : await db
          .select({
            documentId: documents.id,
            title: documents.title,
            documentType: documents.documentType,
            versionId: documentVersions.id,
            versionNumber: documentVersions.versionNumber,
            originalFilename: documentVersions.originalFilename,
          })
          .from(documentVersions)
          .innerJoin(documents, eq(documents.id, documentVersions.documentId))
          .where(inArray(documentVersions.id, originVersionIds));

  const references =
    originVersionIds.length === 0
      ? []
      : await db
          .select({
            id: bibliographicReferences.id,
            citationText: bibliographicReferences.citationText,
            doi: bibliographicReferences.doi,
            year: bibliographicReferences.year,
            documentVersionId: bibliographicReferences.documentVersionId,
            isVerified: bibliographicReferences.isVerified,
          })
          .from(bibliographicReferences)
          .where(inArray(bibliographicReferences.documentVersionId, originVersionIds));

  const verifiedOriginalReferenceId = body.verifiedOriginalReferenceId ?? null;
  let verifiedOriginalReference: {
    id: string;
    citationText: string;
    doi: string | null;
    year: number | null;
    isVerified: boolean;
  } | null = null;
  if (verifiedOriginalReferenceId) {
    const [vor] = await db
      .select({
        id: bibliographicReferences.id,
        citationText: bibliographicReferences.citationText,
        doi: bibliographicReferences.doi,
        year: bibliographicReferences.year,
        isVerified: bibliographicReferences.isVerified,
      })
      .from(bibliographicReferences)
      .where(eq(bibliographicReferences.id, verifiedOriginalReferenceId))
      .limit(1);
    verifiedOriginalReference = vor ?? null;
  }

  const candidateVerifiedReferences = await db
    .select({
      id: bibliographicReferences.id,
      citationText: bibliographicReferences.citationText,
      doi: bibliographicReferences.doi,
      year: bibliographicReferences.year,
      documentTitle: documents.title,
    })
    .from(bibliographicReferences)
    .innerJoin(documentVersions, eq(documentVersions.id, bibliographicReferences.documentVersionId))
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(
      and(
        eq(bibliographicReferences.organizationId, proposal.organizationId),
        eq(bibliographicReferences.isVerified, true),
        eq(documents.productId, proposal.productId),
        visibleIn(documents, proposal.marketId),
      ),
    )
    .orderBy(desc(bibliographicReferences.verifiedAt), asc(bibliographicReferences.id))
    .limit(80);

  let conflictIds: string[] = [];
  if (proposal.groupId) {
    const [group] = await db
      .select({ relatedConflictIds: cardConsolidationGroups.relatedConflictIds })
      .from(cardConsolidationGroups)
      .where(eq(cardConsolidationGroups.id, proposal.groupId))
      .limit(1);
    conflictIds = group?.relatedConflictIds ?? [];
  }
  if (conflictIds.length === 0 && proposal.batchId) {
    const open = await db
      .select({
        id: knowledgeConflicts.id,
        relatedGroupIds: knowledgeConflicts.relatedGroupIds,
        sourceCardVersionIds: knowledgeConflicts.sourceCardVersionIds,
      })
      .from(knowledgeConflicts)
      .where(and(eq(knowledgeConflicts.batchId, proposal.batchId), eq(knowledgeConflicts.status, "open")));
    const versionSet = new Set(versionIdsForEvidence);
    conflictIds = open
      .filter(
        (c) =>
          (proposal.groupId && c.relatedGroupIds.includes(proposal.groupId)) ||
          c.sourceCardVersionIds.some((vid) => versionSet.has(vid)),
      )
      .map((c) => c.id);
  }
  const conflicts =
    conflictIds.length === 0
      ? []
      : await db
          .select()
          .from(knowledgeConflicts)
          .where(inArray(knowledgeConflicts.id, conflictIds));

  const history = await db
    .select({
      id: auditLogs.id,
      action: auditLogs.action,
      metadata: auditLogs.metadata,
      createdAt: auditLogs.createdAt,
      actorName: users.name,
      actorEmail: users.email,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorId))
    .where(and(eq(auditLogs.entityType, "card_consolidation_proposal"), eq(auditLogs.entityId, proposalId)))
    .orderBy(desc(auditLogs.createdAt), asc(auditLogs.id))
    .limit(40);

  let resultingCard: { id: string; title: string; status: string } | null = null;
  if (proposal.resultingCardId) {
    const [rc] = await db
      .select({
        id: knowledgeCards.id,
        title: knowledgeCardVersions.title,
        status: knowledgeCardVersions.status,
      })
      .from(knowledgeCards)
      .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
      .where(eq(knowledgeCards.id, proposal.resultingCardId))
      .limit(1);
    resultingCard = rc ?? null;
  }

  const [group] = proposal.groupId
    ? await db.select().from(cardConsolidationGroups).where(eq(cardConsolidationGroups.id, proposal.groupId)).limit(1)
    : [null];

  const themeFields = resolveThemeFields({
    themeLabel: body.themeLabel,
    subthemeLabel: body.subthemeLabel,
    title: proposal.title,
    mainConcept: proposal.mainConcept,
    groupTitle: group?.title ?? null,
  });

  const evidencePresentation = dedupeEvidence(evidence);
  const linkedReferenceIds = new Set(
    evidence.flatMap((e) => (e.referenceId ? [e.referenceId] : [])),
  );
  if (verifiedOriginalReferenceId) linkedReferenceIds.add(verifiedOriginalReferenceId);

  const referencesPresentation = dedupeAndClassifyReferences({
    references,
    linkedReferenceIds,
    verifiedOriginalReferenceId,
  });
  const linkedBibliography = referencesPresentation.filter((r) => r.role !== "mentioned_only");
  const mentionedBibliography = referencesPresentation.filter((r) => r.role === "mentioned_only");

  const documentTiers = docs.map((d) => classifyDocumentTier(d.documentType));
  const pendingOriginal = originalReferencePending({
    documentTiers,
    linkedBibliographicCount: linkedBibliography.length,
    verifiedOriginalReferenceId,
  });

  const claimSupport = mapClaimsToEvidence(
    [
      { text: proposal.mainConcept, kind: "scientific_claim" as const },
      ...(body.keyPoints ?? []).map((text) => ({ text, kind: "key_point" as const })),
    ],
    evidencePresentation,
  );

  const evidenceByKey = Object.fromEntries(evidencePresentation.map((e) => [e.key, e]));

  return {
    proposal,
    body,
    group,
    sourceCards,
    evidence,
    documents: docs.map((d) => ({
      ...d,
      tier: classifyDocumentTier(d.documentType),
    })),
    references,
    conflicts,
    history,
    resultingCard,
    presentation: {
      theme: themeFields.theme,
      subtheme: themeFields.subtheme,
      scientificClaim: themeFields.scientificClaim,
      themeIsClaimLike: themeFields.themeIsClaimLike,
      themeSuggested: themeFields.themeSuggested,
      evidence: evidencePresentation,
      evidenceByKey,
      claimSupport,
      linkedBibliography,
      mentionedBibliography,
      verifiedOriginalReference,
      candidateVerifiedReferences,
      originalReferencePending: pendingOriginal,
      originalReferencePendingLabel: pendingOriginal ? ORIGINAL_REF_PENDING_LABEL : null,
    },
  };
}

export async function updateConsolidationProposal(
  actor: Actor,
  proposalId: string,
  raw: ConsolidationProposalEdit,
  meta: Meta = {},
) {
  requirePermission(actor, "cards:edit");
  const input = editSchema.parse(raw);
  const db = getDb();
  const [row] = await db
    .select()
    .from(cardConsolidationProposals)
    .where(eq(cardConsolidationProposals.id, proposalId))
    .limit(1);
  if (!row || row.organizationId !== actor.organizationId) {
    throw new DomainError("NOT_FOUND", "Propuesta no encontrada");
  }
  requireMarketAccess(actor, row.marketId);
  if (row.status !== "proposed" && row.status !== "edited") {
    throw new DomainError("INVALID_STATE", "Solo se pueden editar propuestas abiertas");
  }

  const prev = asBody(row.proposal);
  const nextVerifiedId =
    input.verifiedOriginalReferenceId === undefined
      ? (prev.verifiedOriginalReferenceId ?? null)
      : input.verifiedOriginalReferenceId;

  if (nextVerifiedId) {
    const [ref] = await db
      .select({
        id: bibliographicReferences.id,
        isVerified: bibliographicReferences.isVerified,
        organizationId: bibliographicReferences.organizationId,
      })
      .from(bibliographicReferences)
      .where(eq(bibliographicReferences.id, nextVerifiedId))
      .limit(1);
    if (!ref || ref.organizationId !== actor.organizationId) {
      throw new DomainError("NOT_FOUND", "Referencia original no encontrada");
    }
    if (!ref.isVerified) {
      throw new DomainError(
        "VALIDATION",
        "Solo se puede vincular una referencia bibliográfica ya verificada como original",
      );
    }
  }

  if (input.themeLabel != null && input.themeLabel.trim() && looksLikeScientificClaim(input.themeLabel)) {
    throw new DomainError(
      "VALIDATION",
      "La temática no debe ser una oración de resultado; usá un rótulo corto (p. ej. «Políticas de cambio»)",
    );
  }

  const nextBody: ProposalBody = {
    ...prev,
    title: input.title,
    mainConcept: input.mainConcept,
    themeLabel: input.themeLabel ?? prev.themeLabel ?? undefined,
    subthemeLabel: input.subthemeLabel ?? prev.subthemeLabel ?? undefined,
    verifiedOriginalReferenceId: nextVerifiedId,
    introExplanation: input.introExplanation,
    advancedExplanation: input.advancedExplanation ?? prev.advancedExplanation ?? "",
    keyPoints: input.keyPoints,
    limitations: input.limitations,
    warnings: input.warnings ?? prev.warnings ?? [],
    differences: input.differences ?? prev.differences ?? [],
    populationsStudied: input.populationsStudied ?? prev.populationsStudied ?? [],
    editorNotes: input.editorNotes ?? undefined,
    needsExtraScientificReview: input.needsExtraScientificReview ?? prev.needsExtraScientificReview ?? false,
    sourceCardIds: row.sourceCardIds,
  };

  await db
    .update(cardConsolidationProposals)
    .set({
      title: input.title,
      mainConcept: input.mainConcept,
      proposal: nextBody as unknown as Record<string, unknown>,
      differences: nextBody.differences ?? [],
      warnings: nextBody.warnings ?? [],
      status: "edited",
      updatedAt: new Date(),
    })
    .where(eq(cardConsolidationProposals.id, proposalId));

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "consolidation.edited",
    entityType: "card_consolidation_proposal",
    entityId: proposalId,
    marketId: row.marketId,
    metadata: {
      needsExtraScientificReview: nextBody.needsExtraScientificReview ?? false,
      themeLabel: nextBody.themeLabel ?? null,
      subthemeLabel: nextBody.subthemeLabel ?? null,
      verifiedOriginalReferenceId: nextBody.verifiedOriginalReferenceId ?? null,
    },
    ipAddress: meta.ipAddress ?? null,
  });

  return { id: proposalId, status: "edited" as const };
}

/**
 * Accept creates (or reuses) a consolidated knowledge card as pending_review draft.
 * Never publishes. Never invents evidence — only copies existing source evidence rows.
 */
export async function acceptConsolidationProposal(actor: Actor, proposalId: string, notes?: string, meta: Meta = {}) {
  requirePermission(actor, "cards:edit");
  const db = getDb();

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(cardConsolidationProposals)
      .where(eq(cardConsolidationProposals.id, proposalId))
      .for("update")
      .limit(1);
    if (!row || row.organizationId !== actor.organizationId) {
      throw new DomainError("NOT_FOUND", "Propuesta no encontrada");
    }
    requireMarketAccess(actor, row.marketId);

    if ((row.status === "accepted" || row.status === "merged") && row.resultingCardId) {
      return {
        id: proposalId,
        status: row.status,
        cardId: row.resultingCardId,
        idempotent: true,
        retiredFromQueue: 0,
      };
    }
    if (row.status !== "proposed" && row.status !== "edited") {
      throw new DomainError("INVALID_STATE", "La propuesta ya fue resuelta");
    }

    const body = asBody(row.proposal);
    const sourceVersionIds = row.sourceVersionIds ?? [];

    // Never create a second consolidated card for the exact same set of source cards.
    const duplicateOf = await findActiveDuplicateConsolidation(tx, row);
    if (duplicateOf) {
      await tx
        .update(cardConsolidationProposals)
        .set({
          status: "merged",
          resultingCardId: duplicateOf.cardId,
          reviewNotes: notes ?? row.reviewNotes,
          reviewedById: actor.userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(cardConsolidationProposals.id, proposalId));
      await recordAudit(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: "consolidation.merged_duplicate",
        entityType: "card_consolidation_proposal",
        entityId: proposalId,
        marketId: row.marketId,
        metadata: {
          notes: notes ?? null,
          resultingCardId: duplicateOf.cardId,
          duplicateOfProposalId: duplicateOf.proposalId,
          sourceCardIds: row.sourceCardIds,
          published: false,
        },
        ipAddress: meta.ipAddress ?? null,
      });
      const queue = row.batchId
        ? await applyBatchQueuePlan(tx, row.batchId, {
            organizationId: actor.organizationId,
            actorId: actor.userId,
            source: "accept",
          }, meta)
        : null;
      return {
        id: proposalId,
        status: "merged" as const,
        cardId: duplicateOf.cardId,
        idempotent: false,
        retiredFromQueue: queue?.retiredOriginals.length ?? 0,
      };
    }

    const limitations = [...new Set([...(body.limitations ?? []), ...(body.warnings ?? [])])].filter(Boolean);

    if (body.mode === "extend" && body.extendsCardId) {
      return acceptAsNewVersion(tx, actor, row, body, limitations, notes, meta);
    }

    // A consolidated card keeps the audience of its batch (merges only happen within one audience).
    const [origin] = row.batchId
      ? await tx.select({ scope: importBatches.scope, audienceMarketIds: importBatches.audienceMarketIds }).from(importBatches).where(eq(importBatches.id, row.batchId)).limit(1)
      : [];
    const [card] = await tx
      .insert(knowledgeCards)
      .values({
        organizationId: row.organizationId,
        productId: row.productId,
        marketId: row.marketId,
        ...(origin ? { scope: origin.scope, audienceMarketIds: origin.audienceMarketIds } : {}),
      })
      .returning();

    const changeBits = [
      `Ficha consolidada desde propuesta ${proposalId}.`,
      `Fuentes: ${(row.sourceCardIds ?? []).length} fichas originales.`,
      body.needsExtraScientificReview ? "Marcada para revisión adicional." : null,
      notes?.trim() ? `Notas: ${notes.trim()}` : null,
      body.editorNotes?.trim() ? `Observaciones editoriales: ${body.editorNotes.trim()}` : null,
    ].filter(Boolean);

    const [version] = await tx
      .insert(knowledgeCardVersions)
      .values({
        cardId: card!.id,
        versionNumber: 1,
        status: "pending_review",
        origin: "manual",
        title: row.title,
        mainConcept: row.mainConcept,
        introExplanation: body.introExplanation ?? row.mainConcept,
        advancedExplanation: body.advancedExplanation ?? "",
        keyPoints: body.keyPoints ?? [],
        learningObjectives: body.learningObjectives ?? [],
        prerequisites: [],
        limitations,
        difficulty: "intermediate",
        contentType: "scientific_evidence",
        usageClassification: "pending_review",
        authorId: actor.userId,
        changeSummary: changeBits.join(" "),
      })
      .returning();

    await tx.update(knowledgeCards).set({ currentVersionId: version!.id }).where(eq(knowledgeCards.id, card!.id));

    if (sourceVersionIds.length > 0) {
      const evidenceRows = await tx
        .select()
        .from(cardEvidence)
        .where(inArray(cardEvidence.cardVersionId, sourceVersionIds));
      // Deduplicate by quote+chunk to avoid noisy clones
      const seen = new Set<string>();
      const toInsert = [];
      for (const ev of evidenceRows) {
        if (!ev.quote?.trim()) continue;
        const key = `${ev.chunkId ?? ""}|${ev.quote.trim()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        toInsert.push({
          cardVersionId: version!.id,
          kind: ev.kind,
          chunkId: ev.chunkId,
          referenceId: ev.referenceId,
          sourceId: ev.sourceId,
          quote: ev.quote,
          locator: ev.locator,
          note: ev.note ? `Heredada de consolidación · ${ev.note}` : "Heredada de ficha fuente (consolidación)",
        });
      }
      if (toInsert.length > 0) {
        await tx.insert(cardEvidence).values(toInsert);
      }
    }

    await tx
      .update(cardConsolidationProposals)
      .set({
        status: "accepted",
        resultingCardId: card!.id,
        reviewNotes: notes ?? row.reviewNotes,
        reviewedById: actor.userId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(cardConsolidationProposals.id, proposalId));

    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "consolidation.accepted",
      entityType: "card_consolidation_proposal",
      entityId: proposalId,
      marketId: row.marketId,
      metadata: {
        notes: notes ?? null,
        resultingCardId: card!.id,
        resultingVersionId: version!.id,
        sourceCardIds: row.sourceCardIds,
        published: false,
        commercialAuthorized: false,
      },
      ipAddress: meta.ipAddress ?? null,
    });

    // Retire from the main queue only the originals fully covered (conflicts/approved/independent stay).
    const queue = row.batchId
      ? await applyBatchQueuePlan(tx, row.batchId, {
          organizationId: actor.organizationId,
          actorId: actor.userId,
          source: "accept",
        }, meta)
      : null;

    return {
      id: proposalId,
      status: "accepted" as const,
      cardId: card!.id,
      idempotent: false,
      retiredFromQueue: queue?.retiredOriginals.length ?? 0,
    };
  });
}

/**
 * Semantic pass "extend": the accepted proposal becomes version N+1 (pending_review) of an
 * existing consolidated card. Previous versions, their evidence and any published version are
 * kept untouched; evidence of the new source cards is added (never invented).
 */
async function acceptAsNewVersion(
  tx: Tx,
  actor: Actor,
  row: typeof cardConsolidationProposals.$inferSelect,
  body: ProposalBody,
  limitations: string[],
  notes: string | undefined,
  meta: Meta,
) {
  const [target] = await tx
    .select()
    .from(knowledgeCards)
    .where(eq(knowledgeCards.id, body.extendsCardId!))
    .for("update");
  if (!target || target.organizationId !== row.organizationId) {
    throw new DomainError("NOT_FOUND", "La ficha consolidada a ampliar no existe");
  }
  if (target.marketId !== row.marketId || target.productId !== row.productId) {
    throw new DomainError("VALIDATION", "La ficha a ampliar pertenece a otro producto o mercado");
  }
  if (target.archivedAt || target.supersededByCardId || !target.currentVersionId) {
    throw new DomainError("INVALID_STATE", "La ficha consolidada a ampliar está archivada o fue incorporada en otra");
  }
  const [base] = await tx
    .select()
    .from(knowledgeCardVersions)
    .where(eq(knowledgeCardVersions.id, target.currentVersionId));
  if (!base || !["draft", "pending_review", "approved"].includes(base.status)) {
    throw new DomainError("INVALID_STATE", "La versión vigente de la ficha a ampliar no admite una nueva versión");
  }
  const [{ last } = { last: 0 }] = await tx
    .select({ last: knowledgeCardVersions.versionNumber })
    .from(knowledgeCardVersions)
    .where(eq(knowledgeCardVersions.cardId, target.id))
    .orderBy(desc(knowledgeCardVersions.versionNumber), asc(knowledgeCardVersions.id))
    .limit(1);

  const changeSummary = [
    `Ampliación por segunda pasada de consolidación (propuesta ${row.id}).`,
    `Suma ${(row.sourceCardIds ?? []).length} fichas originales a la versión ${base.versionNumber}.`,
    body.usageSuggestionLabel ? `Uso sugerido: ${body.usageSuggestionLabel} (sin autorización comercial).` : null,
    notes?.trim() ? `Notas: ${notes.trim()}` : null,
  ]
    .filter(Boolean)
    .join(" ");

  const [version] = await tx
    .insert(knowledgeCardVersions)
    .values({
      cardId: target.id,
      versionNumber: last + 1,
      status: "pending_review",
      origin: "manual",
      title: row.title,
      categoryId: base.categoryId,
      mainConcept: row.mainConcept,
      introExplanation: body.introExplanation ?? base.introExplanation,
      advancedExplanation: body.advancedExplanation ?? base.advancedExplanation,
      keyPoints: body.keyPoints ?? base.keyPoints,
      learningObjectives: body.learningObjectives ?? base.learningObjectives,
      prerequisites: base.prerequisites,
      limitations: [...new Set([...base.limitations, ...limitations])],
      difficulty: base.difficulty,
      contentType: base.contentType,
      usageClassification: "pending_review",
      authorId: actor.userId,
      changeSummary,
    })
    .returning();

  // Evidence: everything the base version had + the new sources' evidence (deduplicated).
  const baseEvidence = await tx.select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, base.id));
  const newEvidence = (row.sourceVersionIds ?? []).length
    ? await tx.select().from(cardEvidence).where(inArray(cardEvidence.cardVersionId, row.sourceVersionIds ?? []))
    : [];
  const seen = new Set<string>();
  const toInsert = [];
  for (const ev of [...baseEvidence, ...newEvidence]) {
    const key = `${ev.kind}|${ev.chunkId ?? ""}|${ev.referenceId ?? ""}|${ev.sourceId ?? ""}|${(ev.quote ?? "").trim()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const inherited = ev.cardVersionId !== base.id;
    toInsert.push({
      cardVersionId: version!.id,
      kind: ev.kind,
      chunkId: ev.chunkId,
      referenceId: ev.referenceId,
      sourceId: ev.sourceId,
      quote: ev.quote,
      locator: ev.locator,
      note: inherited ? `Heredada de ficha fuente (ampliación) · ${ev.note ?? ""}`.trim() : ev.note,
    });
  }
  if (toInsert.length > 0) await tx.insert(cardEvidence).values(toInsert);

  // Previous working version: pending/draft → superseded (kept for history); approved stays published.
  const prevStatus = statusAfterNewVersion(base.status);
  if (prevStatus !== base.status) {
    await tx.update(knowledgeCardVersions).set({ status: prevStatus }).where(eq(knowledgeCardVersions.id, base.id));
  }
  await tx.update(knowledgeCards).set({ currentVersionId: version!.id, updatedAt: new Date() }).where(eq(knowledgeCards.id, target.id));
  await tx.insert(approvalRecords).values({
    cardVersionId: version!.id,
    action: "submitted",
    actorId: actor.userId,
    fromStatus: "draft",
    toStatus: "pending_review",
    notes: changeSummary,
  });

  await tx
    .update(cardConsolidationProposals)
    .set({
      status: "accepted",
      resultingCardId: target.id,
      reviewNotes: notes ?? row.reviewNotes,
      reviewedById: actor.userId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(cardConsolidationProposals.id, row.id));

  await recordAudit(tx, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "consolidation.accepted",
    entityType: "card_consolidation_proposal",
    entityId: row.id,
    marketId: row.marketId,
    metadata: {
      mode: "extend",
      notes: notes ?? null,
      resultingCardId: target.id,
      baseVersionId: base.id,
      resultingVersionId: version!.id,
      sourceCardIds: row.sourceCardIds,
      published: false,
      commercialAuthorized: false,
    },
    ipAddress: meta.ipAddress ?? null,
  });
  await recordAudit(tx, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "card.version_created",
    entityType: "knowledge_card",
    entityId: target.id,
    marketId: target.marketId,
    metadata: { versionId: version!.id, versionNumber: version!.versionNumber, baseVersionId: base.id, fromProposalId: row.id },
    ipAddress: meta.ipAddress ?? null,
  });

  const queue = row.batchId
    ? await applyBatchQueuePlan(
        tx,
        row.batchId,
        { organizationId: actor.organizationId, actorId: actor.userId, source: "accept" },
        meta,
      )
    : null;
  return {
    id: row.id,
    status: "accepted" as const,
    cardId: target.id,
    idempotent: false,
    retiredFromQueue: queue?.retiredOriginals.length ?? 0,
  };
}

async function findActiveDuplicateConsolidation(
  tx: Tx,
  row: typeof cardConsolidationProposals.$inferSelect,
): Promise<{ cardId: string; proposalId: string } | null> {
  const key = sourceSetKey(row.sourceCardIds ?? []);
  if (!key) return null;
  const candidates = await tx
    .select({
      id: cardConsolidationProposals.id,
      sourceCardIds: cardConsolidationProposals.sourceCardIds,
      resultingCardId: cardConsolidationProposals.resultingCardId,
      archivedAt: knowledgeCards.archivedAt,
      status: knowledgeCardVersions.status,
    })
    .from(cardConsolidationProposals)
    .innerJoin(knowledgeCards, eq(knowledgeCards.id, cardConsolidationProposals.resultingCardId))
    .leftJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
    .where(
      and(
        eq(cardConsolidationProposals.organizationId, row.organizationId),
        eq(cardConsolidationProposals.productId, row.productId),
        eq(cardConsolidationProposals.marketId, row.marketId),
        inArray(cardConsolidationProposals.status, ["accepted", "merged"]),
      ),
    );
  const hit = candidates.find(
    (c) =>
      c.id !== row.id &&
      !c.archivedAt &&
      c.status != null &&
      ["draft", "pending_review", "approved"].includes(c.status) &&
      sourceSetKey(c.sourceCardIds ?? []) === key,
  );
  return hit ? { cardId: hit.resultingCardId!, proposalId: hit.id } : null;
}

export async function rejectConsolidationProposal(actor: Actor, proposalId: string, notes: string, meta: Meta = {}) {
  requirePermission(actor, "cards:edit");
  const reason = notes.trim();
  if (reason.length < 5) {
    throw new DomainError("VALIDATION", "Indicá un motivo de rechazo (mín. 5 caracteres)");
  }
  const db = getDb();
  const [row] = await db
    .select()
    .from(cardConsolidationProposals)
    .where(eq(cardConsolidationProposals.id, proposalId))
    .limit(1);
  if (!row || row.organizationId !== actor.organizationId) {
    throw new DomainError("NOT_FOUND", "Propuesta no encontrada");
  }
  requireMarketAccess(actor, row.marketId);
  if (row.status !== "proposed" && row.status !== "edited") {
    throw new DomainError("INVALID_STATE", "La propuesta ya fue resuelta");
  }

  await db
    .update(cardConsolidationProposals)
    .set({
      status: "rejected",
      reviewNotes: reason,
      reviewedById: actor.userId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(cardConsolidationProposals.id, proposalId));

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "consolidation.rejected",
    entityType: "card_consolidation_proposal",
    entityId: proposalId,
    marketId: row.marketId,
    metadata: { notes: reason },
    ipAddress: meta.ipAddress ?? null,
  });

  return { id: proposalId, status: "rejected" as const };
}

export function parseProposalEditForm(fd: FormData): ConsolidationProposalEdit {
  const verifiedRaw = String(fd.get("verifiedOriginalReferenceId") ?? "").trim();
  return editSchema.parse({
    title: String(fd.get("title") ?? ""),
    mainConcept: String(fd.get("mainConcept") ?? ""),
    themeLabel: String(fd.get("themeLabel") ?? "") || null,
    subthemeLabel: String(fd.get("subthemeLabel") ?? "") || null,
    verifiedOriginalReferenceId: verifiedRaw || null,
    introExplanation: String(fd.get("introExplanation") ?? ""),
    advancedExplanation: String(fd.get("advancedExplanation") ?? "") || null,
    keyPoints: linesFromTextarea(String(fd.get("keyPoints") ?? "")),
    limitations: linesFromTextarea(String(fd.get("limitations") ?? "")),
    warnings: linesFromTextarea(String(fd.get("warnings") ?? "")),
    differences: linesFromTextarea(String(fd.get("differences") ?? "")),
    populationsStudied: linesFromTextarea(String(fd.get("populationsStudied") ?? "")),
    editorNotes: String(fd.get("editorNotes") ?? "") || null,
    needsExtraScientificReview: fd.get("needsExtraScientificReview") === "on" || fd.get("needsExtraScientificReview") === "true",
  });
}
