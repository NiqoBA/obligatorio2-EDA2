import "server-only";

import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { type DbExecutor, getDb } from "@/db/client";
import {
  auditLogs,
  cardConsolidationProposals,
  importBatchItems,
  importBatches,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
} from "@/db/schema";
import { requireAudienceAccess, requireAudienceWrite } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requirePermission } from "@/modules/auth/permissions";
import {
  type ConsolidationQueuePlan,
  type QueueCardStatus,
  planConsolidationQueue,
} from "./consolidation-queue-plan";

export const RESTORED_AUDIT_ACTION = "card.restored_to_review_queue";
export const SUPERSEDED_AUDIT_ACTION = "card.superseded_by_consolidation";

type Meta = { ipAddress?: string | null };
type AuditActor = { organizationId: string; actorId: string | null; source: string };

/** Load everything the planner needs for one batch. Read-only. */
export async function loadBatchQueueInputs(db: DbExecutor, batchId: string) {
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch) throw new DomainError("NOT_FOUND", "Lote no encontrado");

  const batchVersionIds = (
    await db
      .select({ v: importBatchItems.documentVersionId })
      .from(importBatchItems)
      .where(and(eq(importBatchItems.batchId, batchId), isNotNull(importBatchItems.documentVersionId)))
  ).map((r) => r.v!);

  const cardCols = {
    cardId: knowledgeCards.id,
    title: knowledgeCardVersions.title,
    currentVersionId: knowledgeCards.currentVersionId,
    status: knowledgeCardVersions.status,
    publishedVersionId: knowledgeCards.publishedVersionId,
    archivedAt: knowledgeCards.archivedAt,
    supersededByCardId: knowledgeCards.supersededByCardId,
    marketId: knowledgeCards.marketId,
  };

  const originals =
    batchVersionIds.length === 0
      ? []
      : await db
          .select(cardCols)
          .from(knowledgeCards)
          .leftJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
          .where(
            and(
              eq(knowledgeCards.organizationId, batch.organizationId),
              inArray(knowledgeCards.originDocumentVersionId, batchVersionIds),
            ),
          );

  const proposals = await db
    .select({
      id: cardConsolidationProposals.id,
      status: cardConsolidationProposals.status,
      sourceCardIds: cardConsolidationProposals.sourceCardIds,
      sourceVersionIds: cardConsolidationProposals.sourceVersionIds,
      resultingCardId: cardConsolidationProposals.resultingCardId,
      createdAt: cardConsolidationProposals.createdAt,
    })
    .from(cardConsolidationProposals)
    .where(eq(cardConsolidationProposals.batchId, batchId));

  const resultingIds = [...new Set(proposals.map((p) => p.resultingCardId).filter(Boolean) as string[])];
  const consolidated =
    resultingIds.length === 0
      ? []
      : await db
          .select(cardCols)
          .from(knowledgeCards)
          .leftJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
          .where(inArray(knowledgeCards.id, resultingIds));

  // Open conflicts → card ids (any version of the card counts).
  const openConflicts = await db
    .select({ id: knowledgeConflicts.id, versionIds: knowledgeConflicts.sourceCardVersionIds })
    .from(knowledgeConflicts)
    .where(and(eq(knowledgeConflicts.batchId, batchId), eq(knowledgeConflicts.status, "open")));
  const conflictVersionIds = [...new Set(openConflicts.flatMap((c) => c.versionIds ?? []))];
  const conflictCardIds = new Set(
    conflictVersionIds.length === 0
      ? []
      : (
          await db
            .select({ cardId: knowledgeCardVersions.cardId })
            .from(knowledgeCardVersions)
            .where(inArray(knowledgeCardVersions.id, conflictVersionIds))
        ).map((r) => r.cardId),
  );

  const allIds = [...originals.map((o) => o.cardId), ...consolidated.map((c) => c.cardId)];
  const restored = new Set(
    allIds.length === 0
      ? []
      : (
          await db
            .select({ id: auditLogs.entityId })
            .from(auditLogs)
            .where(
              and(
                eq(auditLogs.action, RESTORED_AUDIT_ACTION),
                eq(auditLogs.entityType, "knowledge_card"),
                inArray(auditLogs.entityId, allIds),
              ),
            )
        ).map((r) => r.id!),
  );

  return {
    batch,
    openConflictCount: openConflicts.length,
    conflictCardIds,
    originals: originals.map((o) => ({
      cardId: o.cardId,
      title: o.title ?? "(sin versión)",
      currentVersionId: o.currentVersionId,
      status: (o.status ?? null) as QueueCardStatus | null,
      publishedVersionId: o.publishedVersionId,
      archivedAt: o.archivedAt,
      supersededByCardId: o.supersededByCardId,
      hasOpenConflict: conflictCardIds.has(o.cardId),
      manuallyRestored: restored.has(o.cardId),
    })),
    proposals: proposals.map((p) => ({
      ...p,
      sourceCardIds: p.sourceCardIds ?? [],
      sourceVersionIds: p.sourceVersionIds ?? [],
    })),
    consolidated: consolidated.map((c) => ({
      cardId: c.cardId,
      title: c.title ?? "(sin versión)",
      status: (c.status ?? null) as QueueCardStatus | null,
      publishedVersionId: c.publishedVersionId,
      archivedAt: c.archivedAt,
      supersededByCardId: c.supersededByCardId,
      manuallyRestored: restored.has(c.cardId),
    })),
  };
}

export type BatchQueuePreview = ConsolidationQueuePlan & {
  batchId: string;
  openConflicts: number;
  conflictCards: number;
};

export async function computeBatchQueuePlan(db: DbExecutor, batchId: string): Promise<BatchQueuePreview> {
  const inputs = await loadBatchQueueInputs(db, batchId);
  const plan = planConsolidationQueue(inputs);
  return { ...plan, batchId, openConflicts: inputs.openConflictCount, conflictCards: inputs.conflictCardIds.size };
}

/** Read-only preview for the manager (no writes). */
export async function previewBatchQueue(actor: Actor, batchId: string): Promise<BatchQueuePreview> {
  requirePermission(actor, "documents:read");
  const db = getDb();
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || batch.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Lote no encontrado");
  await requireAudienceAccess(actor, batch);
  return computeBatchQueuePlan(db, batchId);
}

/**
 * Apply the plan: only sets the superseded_* pointer on cards that are still
 * pending and not yet retired. Idempotent (a second run changes nothing) and
 * audited per card plus one batch-level summary entry.
 */
export async function applyBatchQueuePlan(executor: DbExecutor, batchId: string, who: AuditActor, meta: Meta = {}) {
  const plan = await computeBatchQueuePlan(executor, batchId);
  const now = new Date();
  const retiredOriginals: string[] = [];
  const retiredDuplicates: string[] = [];

  const retire = async (
    cardId: string,
    target: string,
    proposalId: string | null,
    reason: "consolidation" | "duplicate_consolidation",
  ) => {
    const updated = await executor
      .update(knowledgeCards)
      .set({
        supersededByCardId: target,
        supersededByProposalId: proposalId,
        supersededReason: reason,
        supersededAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(knowledgeCards.id, cardId),
          isNull(knowledgeCards.supersededByCardId),
          isNull(knowledgeCards.archivedAt),
          isNull(knowledgeCards.publishedVersionId),
          // Never retire a card whose working version was reviewed meanwhile.
          sql`exists (select 1 from ${knowledgeCardVersions} v where v.id = ${knowledgeCards.currentVersionId} and v.status in ('draft','pending_review'))`,
        ),
      )
      .returning({ id: knowledgeCards.id, marketId: knowledgeCards.marketId });
    const row = updated[0];
    if (!row) return false;
    await recordAudit(executor, {
      organizationId: who.organizationId,
      actorId: who.actorId,
      action: SUPERSEDED_AUDIT_ACTION,
      entityType: "knowledge_card",
      entityId: cardId,
      marketId: row.marketId,
      metadata: { batchId, supersededByCardId: target, proposalId, reason, source: who.source },
      ipAddress: meta.ipAddress ?? null,
    });
    return true;
  };

  for (const d of plan.duplicates) {
    if (d.decision !== "retire") continue;
    if (await retire(d.cardId, d.canonicalCardId, d.proposalId, "duplicate_consolidation")) {
      retiredDuplicates.push(d.cardId);
    }
  }
  for (const o of plan.originals) {
    if (o.decision !== "retire" || !o.targetCardId) continue;
    if (await retire(o.cardId, o.targetCardId, o.proposalId, "consolidation")) retiredOriginals.push(o.cardId);
  }

  if (retiredOriginals.length + retiredDuplicates.length > 0) {
    const after = await computeBatchQueuePlan(executor, batchId);
    await recordAudit(executor, {
      organizationId: who.organizationId,
      actorId: who.actorId,
      action: "consolidation.queue_applied",
      entityType: "import_batch",
      entityId: batchId,
      metadata: {
        source: who.source,
        retiredOriginals: retiredOriginals.length,
        retiredDuplicates: retiredDuplicates.length,
        retiredOriginalIds: retiredOriginals,
        retiredDuplicateIds: retiredDuplicates,
        summaryBefore: plan.summary,
        summaryAfter: after.summary,
      },
      ipAddress: meta.ipAddress ?? null,
    });
  }
  return { retiredOriginals, retiredDuplicates, planBefore: plan };
}

/** Manager action: apply the queue cleanup for a batch. */
export async function applyBatchQueue(actor: Actor, batchId: string, meta: Meta = {}) {
  requirePermission(actor, "cards:edit");
  const db = getDb();
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || batch.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Lote no encontrado");
  await requireAudienceWrite(actor, batch);
  return db.transaction((tx) =>
    applyBatchQueuePlan(tx, batchId, { organizationId: actor.organizationId, actorId: actor.userId, source: "manager" }, meta),
  );
}

/**
 * Put every card retired in favour of `consolidatedCardId` back in the queue
 * (used when that consolidated card is rejected or archived).
 */
export async function restoreCardsSupersededBy(
  executor: DbExecutor,
  consolidatedCardId: string,
  who: AuditActor,
  reason: string,
  meta: Meta = {},
) {
  const restored = await executor
    .update(knowledgeCards)
    .set({
      supersededByCardId: null,
      supersededByProposalId: null,
      supersededReason: null,
      supersededAt: null,
      updatedAt: new Date(),
    })
    .where(eq(knowledgeCards.supersededByCardId, consolidatedCardId))
    .returning({ id: knowledgeCards.id, marketId: knowledgeCards.marketId });
  for (const r of restored) {
    await recordAudit(executor, {
      organizationId: who.organizationId,
      actorId: who.actorId,
      action: "card.returned_to_review_queue",
      entityType: "knowledge_card",
      entityId: r.id,
      marketId: r.marketId,
      metadata: { previousSupersededByCardId: consolidatedCardId, reason, source: who.source },
      ipAddress: meta.ipAddress ?? null,
    });
  }
  return restored.map((r) => r.id);
}

/** Manager action: explicitly bring one retired card back to the review queue. */
export async function restoreCardToReviewQueue(actor: Actor, cardId: string, reason: string, meta: Meta = {}) {
  requirePermission(actor, "cards:edit");
  const why = reason.trim();
  if (why.length < 5) throw new DomainError("VALIDATION", "Indicá el motivo (mín. 5 caracteres)");
  const db = getDb();
  return db.transaction(async (tx) => {
    const [card] = await tx.select().from(knowledgeCards).where(eq(knowledgeCards.id, cardId)).for("update");
    if (!card || card.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Ficha no encontrada");
    await requireAudienceWrite(actor, card);
    if (!card.supersededByCardId) throw new DomainError("INVALID_STATE", "La ficha ya está en la cola de revisión");
    await tx
      .update(knowledgeCards)
      .set({
        supersededByCardId: null,
        supersededByProposalId: null,
        supersededReason: null,
        supersededAt: null,
        updatedAt: new Date(),
      })
      .where(eq(knowledgeCards.id, cardId));
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: RESTORED_AUDIT_ACTION,
      entityType: "knowledge_card",
      entityId: cardId,
      marketId: card.marketId,
      metadata: {
        previousSupersededByCardId: card.supersededByCardId,
        previousProposalId: card.supersededByProposalId,
        previousReason: card.supersededReason,
        reason: why,
      },
      ipAddress: meta.ipAddress ?? null,
    });
    return { id: cardId };
  });
}

/** Cards incorporated into a consolidated card (traceability on the consolidated card page). */
export async function listIncorporatedCards(db: DbExecutor, consolidatedCardId: string) {
  return db
    .select({
      cardId: knowledgeCards.id,
      title: knowledgeCardVersions.title,
      status: knowledgeCardVersions.status,
      reason: knowledgeCards.supersededReason,
      supersededAt: knowledgeCards.supersededAt,
    })
    .from(knowledgeCards)
    .leftJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
    .where(eq(knowledgeCards.supersededByCardId, consolidatedCardId));
}
