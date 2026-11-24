import "server-only";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  cardConsolidationGroups,
  cardConsolidationProposals,
  cardConsolidationRuns,
  importBatches,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
  processingJobs,
} from "@/db/schema";
import type { ContentScope } from "@/db/schema/_shared";
import { requireAudienceWrite, sameAudience } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { generateStructured } from "@/modules/ai/registry";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requirePermission } from "@/modules/auth/permissions";
import { enqueueJob, heartbeat } from "@/modules/processing/jobs";
import { kickJobs } from "@/modules/processing/runner";
import { getBatchAiSpend } from "@/modules/import/ai-reprocess";
import {
  compactCardForPrompt,
  planConsolidationPartitions,
  relateConflictsToGroup,
  type ConsolidationCardInput,
} from "./consolidation-cluster";
import { sourceSetKey } from "./consolidation-queue-plan";
import {
  estimateCostUsd,
  estimateEmbeddingCostUsd,
  getConsolidationLimits,
} from "./consolidation-limits";
import { getEnv } from "@/lib/env";

const singleGroupSchema = z.object({
  title: z.string(),
  mainConcept: z.string(),
  sourceCardIds: z.array(z.string().uuid()).min(2),
  introExplanation: z.string(),
  advancedExplanation: z.string(),
  keyPoints: z.array(z.string()).max(10),
  learningObjectives: z.array(z.string()).max(6),
  limitations: z.array(z.string()).max(10),
  populationsStudied: z.array(z.string()).max(8),
  resultsBySource: z
    .array(
      z.object({
        cardId: z.string().uuid(),
        summary: z.string(),
      }),
    )
    .max(12),
  differences: z.array(z.string()).max(10),
  warnings: z.array(z.string()).max(10),
  contradictory: z.boolean(),
});

type Meta = { ipAddress?: string | null };

/** Groups of the second (semantic) pass are processed by `semantic-consolidation.ts`, never here. */
export const SEMANTIC_THEME_PREFIX = "sem:";
const notSemanticGroup = sql`${cardConsolidationGroups.themeKey} not like 'sem:%'`;

async function loadBatchCards(batch: {
  id: string;
  organizationId: string;
  productId: string;
  marketId: string;
  scope: ContentScope;
  audienceMarketIds: string[];
}): Promise<ConsolidationCardInput[]> {
  const db = getDb();
  const rows = await db
    .select({
      cardId: knowledgeCards.id,
      versionId: knowledgeCardVersions.id,
      title: knowledgeCardVersions.title,
      mainConcept: knowledgeCardVersions.mainConcept,
      keyPoints: knowledgeCardVersions.keyPoints,
      limitations: knowledgeCardVersions.limitations,
      contentType: knowledgeCardVersions.contentType,
      usageClassification: knowledgeCardVersions.usageClassification,
    })
    .from(knowledgeCards)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
    .where(
      and(
        eq(knowledgeCards.organizationId, batch.organizationId),
        eq(knowledgeCards.productId, batch.productId),
        sameAudience(knowledgeCards, batch),
        isNull(knowledgeCards.archivedAt),
        inArray(knowledgeCardVersions.status, ["pending_review", "draft"]),
      ),
    );

  // Prefer cards that originated in this batch when present; fall back to product×market.
  const { importBatchItems } = await import("@/db/schema");
  const items = await db
    .select({ documentVersionId: importBatchItems.documentVersionId })
    .from(importBatchItems)
    .where(eq(importBatchItems.batchId, batch.id));
  const originVersions = new Set(items.map((i) => i.documentVersionId).filter(Boolean) as string[]);

  const origins =
    rows.length === 0
      ? []
      : await db
          .select({
            cardId: knowledgeCards.id,
            originDocumentVersionId: knowledgeCards.originDocumentVersionId,
          })
          .from(knowledgeCards)
          .where(
            inArray(
              knowledgeCards.id,
              rows.map((r) => r.cardId),
            ),
          );
  const originByCard = new Map(origins.map((o) => [o.cardId, o.originDocumentVersionId]));

  const scoped =
    originVersions.size > 0
      ? rows.filter((r) => {
          const ov = originByCard.get(r.cardId);
          return ov && originVersions.has(ov);
        })
      : rows;

  // Skip bulk evidence fetch during consolidation (quotes are optional; keeps planning fast).
  return scoped.map((r) => ({
    ...r,
    evidenceQuotes: [] as string[],
  }));
}

async function refreshRunCounters(runId: string) {
  const db = getDb();
  const [counts] = await db
    .select({
      total: sql<number>`count(*)::int`,
      completed: sql<number>`count(*) filter (where ${cardConsolidationGroups.status} = 'completed')::int`,
      failed: sql<number>`count(*) filter (where ${cardConsolidationGroups.status} = 'failed')::int`,
      deferred: sql<number>`count(*) filter (where ${cardConsolidationGroups.status} = 'deferred_budget')::int`,
      pending: sql<number>`count(*) filter (where ${cardConsolidationGroups.status} in ('pending','processing'))::int`,
    })
    .from(cardConsolidationGroups)
    .where(eq(cardConsolidationGroups.runId, runId));

  const total = Number(counts?.total ?? 0);
  const completed = Number(counts?.completed ?? 0);
  const failed = Number(counts?.failed ?? 0);
  const deferred = Number(counts?.deferred ?? 0);
  const pending = Number(counts?.pending ?? 0);

  let status: "running" | "completed" | "partial" | "failed" = "running";
  if (pending === 0) {
    if (failed > 0 && completed === 0 && deferred === 0) status = "failed";
    else if (failed > 0 || deferred > 0) status = "partial";
    else status = "completed";
  }

  await db
    .update(cardConsolidationRuns)
    .set({
      totalGroups: total,
      completedGroups: completed,
      failedGroups: failed,
      deferredGroups: deferred,
      pendingGroups: pending,
      status,
      updatedAt: new Date(),
    })
    .where(eq(cardConsolidationRuns.id, runId));

  return { total, completed, failed, deferred, pending, status };
}

export async function remainingBudgetUsd(batchId: string, budgetUsd: number | null): Promise<number | null> {
  if (budgetUsd == null) return null;
  const spend = await getBatchAiSpend(batchId);
  // Also include consolidation/conflict jobs for this batch (no documentVersionId).
  const db = getDb();
  const batchJobs = await db
    .select({ id: processingJobs.id })
    .from(processingJobs)
    .where(
      and(
        inArray(processingJobs.kind, ["batch_consolidate", "batch_conflict_scan"]),
        sql`${processingJobs.result}->>'batchId' = ${batchId}`,
      ),
    );
  let extraIn = 0;
  let extraOut = 0;
  let extraEmbedding = 0;
  if (batchJobs.length > 0) {
    const { aiInvocations } = await import("@/db/schema");
    const embeddingModel = getEnv().AI_EMBEDDING_MODEL;
    const [agg] = await db
      .select({
        inputTokens: sql<number>`coalesce(sum(${aiInvocations.inputTokens}) filter (where ${aiInvocations.model} <> ${embeddingModel}), 0)::int`,
        outputTokens: sql<number>`coalesce(sum(${aiInvocations.outputTokens}) filter (where ${aiInvocations.model} <> ${embeddingModel}), 0)::int`,
        embeddingTokens: sql<number>`coalesce(sum(${aiInvocations.inputTokens}) filter (where ${aiInvocations.model} = ${embeddingModel}), 0)::int`,
      })
      .from(aiInvocations)
      .where(
        inArray(
          aiInvocations.processingJobId,
          batchJobs.map((j) => j.id),
        ),
      );
    extraIn = Number(agg?.inputTokens ?? 0);
    extraOut = Number(agg?.outputTokens ?? 0);
    extraEmbedding = Number(agg?.embeddingTokens ?? 0);
  }
  // Embeddings are priced at their own rate (not at the chat rate).
  const total = spend.estCostUsd + estimateCostUsd(extraIn, extraOut) + estimateEmbeddingCostUsd(extraEmbedding);
  return Math.max(0, budgetUsd - total);
}

/**
 * Enqueue incremental consolidation. Cancels legacy monolithic behaviour:
 * groups are planned and synthesised one-by-one with immediate persistence.
 */
export async function enqueueBatchConsolidation(
  actor: Actor,
  batchId: string,
  meta: Meta = {},
  opts: { failedOnly?: boolean } = {},
) {
  requirePermission(actor, "cards:edit");
  const db = getDb();
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || batch.organizationId !== actor.organizationId) {
    throw new DomainError("NOT_FOUND", "Lote no encontrado");
  }
  await requireAudienceWrite(actor, batch);

  const job = await enqueueJob(db, {
    organizationId: actor.organizationId,
    kind: "batch_consolidate",
    createdById: actor.userId,
    maxAttempts: 2,
  });

  await db
    .update(importBatches)
    .set({ status: "consolidating", updatedAt: new Date() })
    .where(eq(importBatches.id, batchId));

  await db
    .update(processingJobs)
    .set({ result: { batchId, mode: "incremental", failedOnly: !!opts.failedOnly } })
    .where(eq(processingJobs.id, job.id));

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: opts.failedOnly ? "import_batch.consolidate_retry_failed" : "import_batch.consolidate_queued",
    entityType: "import_batch",
    entityId: batchId,
    marketId: batch.marketId,
    metadata: { jobId: job.id, mode: "incremental", failedOnly: !!opts.failedOnly },
    ipAddress: meta.ipAddress ?? null,
  });

  kickJobs();
  return { jobId: job.id };
}

export async function enqueueFailedConsolidationGroups(
  actor: Actor,
  batchId: string,
  meta: Meta = {},
) {
  return enqueueBatchConsolidation(actor, batchId, meta, { failedOnly: true });
}

export async function runBatchConsolidation(
  job: {
    id: string;
    organizationId: string;
    result?: Record<string, unknown> | null;
  },
  workerId = "consolidate",
): Promise<Record<string, unknown>> {
  const db = getDb();
  const batchId = String(job.result?.batchId ?? "");
  if (job.result?.mode === "semantic_embeddings") {
    const { runSemanticEmbeddings } = await import("./semantic-consolidation");
    return runSemanticEmbeddings(job, workerId);
  }
  if (job.result?.mode === "semantic") {
    const { runSemanticConsolidation } = await import("./semantic-consolidation");
    return runSemanticConsolidation(job, workerId);
  }
  if (job.result?.mode === "plan_integrate") {
    // Plan mode: consolidation + automatic acceptance + conflicts + questions (modules/plan).
    const { runPlanIntegration } = await import("@/modules/plan/integrate");
    return runPlanIntegration(job, workerId);
  }
  const failedOnly = Boolean(job.result?.failedOnly);
  if (!batchId) throw new DomainError("VALIDATION", "Trabajo de consolidación sin batchId");

  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch) throw new DomainError("NOT_FOUND", "Lote no encontrado");

  console.log("[consolidate] load cards…");
  await heartbeat(job.id, workerId, "consolidation_load_cards");
  const limits = getConsolidationLimits();
  const cards = await loadBatchCards(batch);
  console.log("[consolidate] cards", cards.length);
  const conflicts = await db
    .select({
      id: knowledgeConflicts.id,
      sourceCardVersionIds: knowledgeConflicts.sourceCardVersionIds,
    })
    .from(knowledgeConflicts)
    .where(and(eq(knowledgeConflicts.batchId, batchId), eq(knowledgeConflicts.status, "open")));
  console.log("[consolidate] open conflicts", conflicts.length);

  // Active or latest run
  let [run] = await db
    .select()
    .from(cardConsolidationRuns)
    .where(and(eq(cardConsolidationRuns.batchId, batchId), sql`coalesce(${cardConsolidationRuns.config}->>'mode', '') <> 'semantic'`))
    .orderBy(sql`${cardConsolidationRuns.createdAt} desc`, asc(cardConsolidationRuns.id))
    .limit(1);

  if (!run || (!failedOnly && run.status !== "running" && run.status !== "planning")) {
    const [created] = await db
      .insert(cardConsolidationRuns)
      .values({
        organizationId: batch.organizationId,
        batchId,
        status: "planning",
        config: { ...limits, mode: "incremental" },
        createdById: null,
      })
      .returning();
    run = created!;
  }

  // Cache budget for this pass (avoid re-aggregating spend on every group).
  let cachedRemaining: number | null | undefined;
  const remainingCached = async () => {
    if (cachedRemaining !== undefined) return cachedRemaining;
    cachedRemaining = await remainingBudgetUsd(batchId, batch.aiBudgetUsd);
    console.log("[consolidate] remaining budget USD", cachedRemaining);
    return cachedRemaining;
  };

  if (!failedOnly) {
    await heartbeat(job.id, workerId, "consolidation_planning");
    console.log("[consolidate] planning partitions…");
    const existingRows = await db
      .select({
        id: cardConsolidationGroups.id,
        status: cardConsolidationGroups.status,
        themeKey: cardConsolidationGroups.themeKey,
        partitionIndex: cardConsolidationGroups.partitionIndex,
        sourceCardIds: cardConsolidationGroups.sourceCardIds,
      })
      .from(cardConsolidationGroups)
      .where(eq(cardConsolidationGroups.batchId, batchId));
    const existingMap = new Map(existingRows.map((r) => [`${r.themeKey}:${r.partitionIndex}`, r]));
    // Idempotency by CARD, not only by theme key: a card already consolidated (completed
    // group or any proposal of this batch) is never planned again, even if the theme key
    // heuristic changes between runs. (Root cause of duplicate APT/ATEMPT & pCR proposals.)
    const batchProposalCards = await db
      .select({ ids: cardConsolidationProposals.sourceCardIds })
      .from(cardConsolidationProposals)
      .where(eq(cardConsolidationProposals.batchId, batchId));
    const consolidatedCardIds = new Set([
      ...existingRows
        .filter((r) => r.status === "completed" || r.status === "skipped")
        .flatMap((r) => r.sourceCardIds ?? []),
      ...batchProposalCards.flatMap((r) => r.ids ?? []),
    ]);
    const plannable = cards.filter((c) => !consolidatedCardIds.has(c.cardId));
    const planned = planConsolidationPartitions(plannable, limits).filter((p) => p.cards.length >= 2);
    console.log("[consolidate] multi-card groups", planned.length, "skipped already consolidated", cards.length - plannable.length);
    let estimated = 0;
    const openGroupCards = new Map<string, string>();
    for (const r of existingRows) {
      if (r.status === "completed" || r.status === "skipped") continue;
      for (const cid of r.sourceCardIds ?? []) openGroupCards.set(cid, `${r.themeKey}:${r.partitionIndex}`);
    }

    const toInsert: (typeof cardConsolidationGroups.$inferInsert)[] = [];
    for (const part of planned) {
      estimated += estimateCostUsd(part.inputTokenEstimate, part.outputTokenEstimate);
      const related = relateConflictsToGroup(
        part.cards.map((c) => c.versionId),
        conflicts,
      );
      const key = `${part.themeKey}:${part.partitionIndex}`;
      const existing = existingMap.get(key);
      // A different open group already owns some of these cards → keep that one, don't fork.
      if (!existing && part.cards.some((c) => openGroupCards.has(c.cardId))) continue;
      if (existing) {
        if (existing.status === "completed" || existing.status === "skipped") continue;
        await db
          .update(cardConsolidationGroups)
          .set({
            runId: run.id,
            title: part.title,
            contentType: part.contentType,
            usageBucket: part.usageBucket,
            sourceCardIds: part.cards.map((c) => c.cardId),
            sourceVersionIds: part.cards.map((c) => c.versionId),
            partitionCount: part.partitionCount,
            relatedConflictIds: related,
            inputTokenEstimate: part.inputTokenEstimate,
            outputTokenEstimate: part.outputTokenEstimate,
            status: "pending",
            lastError: null,
            updatedAt: new Date(),
          })
          .where(eq(cardConsolidationGroups.id, existing.id));
        continue;
      }
      toInsert.push({
        organizationId: batch.organizationId,
        batchId,
        runId: run.id,
        status: "pending",
        themeKey: part.themeKey,
        title: part.title,
        contentType: part.contentType,
        usageBucket: part.usageBucket,
        sourceCardIds: part.cards.map((c) => c.cardId),
        sourceVersionIds: part.cards.map((c) => c.versionId),
        partitionIndex: part.partitionIndex,
        partitionCount: part.partitionCount,
        relatedConflictIds: related,
        inputTokenEstimate: part.inputTokenEstimate,
        outputTokenEstimate: part.outputTokenEstimate,
        maxAttempts: limits.maxGroupAttempts,
      });
    }
    // Bulk insert in chunks (idempotent unique key absorbs races).
    for (let i = 0; i < toInsert.length; i += 50) {
      const chunk = toInsert.slice(i, i + 50);
      try {
        await db.insert(cardConsolidationGroups).values(chunk);
      } catch {
        for (const row of chunk) {
          try {
            await db.insert(cardConsolidationGroups).values(row);
          } catch {
            /* already planned */
          }
        }
      }
      await heartbeat(job.id, workerId, `consolidation_plan_insert_${i}`);
    }
    await db
      .update(cardConsolidationRuns)
      .set({ status: "running", estimatedCostUsd: estimated, updatedAt: new Date() })
      .where(eq(cardConsolidationRuns.id, run.id));
    console.log("[consolidate] planning done, est USD", estimated.toFixed(3));
    await heartbeat(job.id, workerId, "consolidation_synthesize");
  } else {
    await db
      .update(cardConsolidationGroups)
      .set({ status: "pending", lastError: null, updatedAt: new Date() })
      .where(
        and(
          eq(cardConsolidationGroups.batchId, batchId),
          inArray(cardConsolidationGroups.status, ["failed", "deferred_budget"]),
          notSemanticGroup,
        ),
      );
    await db
      .update(cardConsolidationRuns)
      .set({ status: "running", updatedAt: new Date() })
      .where(eq(cardConsolidationRuns.id, run.id));
  }

  // Link conflicts → groups (best-effort, non-destructive)
  console.log("[consolidate] linking conflicts…");
  const allGroups = await db
    .select({
      id: cardConsolidationGroups.id,
      sourceVersionIds: cardConsolidationGroups.sourceVersionIds,
      relatedConflictIds: cardConsolidationGroups.relatedConflictIds,
    })
    .from(cardConsolidationGroups)
    .where(eq(cardConsolidationGroups.batchId, batchId));
  for (const c of conflicts) {
    const related = allGroups
      .filter((g) => g.sourceVersionIds.some((vid) => c.sourceCardVersionIds.includes(vid)))
      .map((g) => g.id);
    if (related.length === 0) continue;
    await db
      .update(knowledgeConflicts)
      .set({ relatedGroupIds: related, updatedAt: new Date() })
      .where(eq(knowledgeConflicts.id, c.id));
  }
  console.log("[consolidate] synthesize loop…");

  const cardById = new Map(cards.map((c) => [c.cardId, c]));
  let processed = 0;
  let synthesized = 0;
  let deferred = 0;
  let failed = 0;

  while (true) {
    const [group] = await db
      .select()
      .from(cardConsolidationGroups)
      .where(
        and(
          eq(cardConsolidationGroups.batchId, batchId),
          eq(cardConsolidationGroups.status, "pending"),
          notSemanticGroup,
        ),
      )
      .orderBy(asc(cardConsolidationGroups.createdAt), asc(cardConsolidationGroups.id))
      .limit(1);
    if (!group) break;
    // Attach orphan pending groups from prior interrupted runs to this run.
    if (group.runId !== run.id) {
      await db
        .update(cardConsolidationGroups)
        .set({ runId: run.id, updatedAt: new Date() })
        .where(eq(cardConsolidationGroups.id, group.id));
    }

    const remaining = await remainingCached();
    const estCost = estimateCostUsd(group.inputTokenEstimate ?? 0, group.outputTokenEstimate ?? 0);
    if (remaining != null && remaining < estCost) {
      await db
        .update(cardConsolidationGroups)
        .set({
          status: "deferred_budget",
          lastError: `Presupuesto insuficiente (restante USD ${remaining.toFixed(3)}, estimado USD ${estCost.toFixed(3)})`,
          updatedAt: new Date(),
        })
        .where(eq(cardConsolidationGroups.id, group.id));
      deferred++;
      cachedRemaining = remaining; // keep
      continue;
    }

    await db
      .update(cardConsolidationGroups)
      .set({
        status: "processing",
        attempts: group.attempts + 1,
        updatedAt: new Date(),
      })
      .where(eq(cardConsolidationGroups.id, group.id));
    await heartbeat(job.id, workerId, `consolidation_group_${group.id.slice(0, 8)}`);

    const groupCards = (group.sourceCardIds as string[])
      .map((id) => cardById.get(id))
      .filter(Boolean) as ConsolidationCardInput[];

    if (groupCards.length < 2) {
      await db
        .update(cardConsolidationGroups)
        .set({ status: "skipped", updatedAt: new Date() })
        .where(eq(cardConsolidationGroups.id, group.id));
      processed++;
      continue;
    }

    try {
      console.log(
        `[consolidate] LLM group ${processed + 1}: ${group.title.slice(0, 60)} (${groupCards.length} cards)`,
      );
      const { data, usage } = await generateStructured(
        {
          system: `Consolidás UNA propuesta educativa a partir de fichas relacionadas del mismo producto/mercado.
Reglas:
1. No mezcles alcances, segmentos o fuentes distintos como si fueran el mismo; listalos en populationsStudied y differences.
2. Conservá limitaciones de las fuentes; no las elimines.
3. No priorices material comercial sobre la documentación técnica u oficial del producto para datos y respaldo.
4. Si hay contradicción, marcala (contradictory=true) y no la resuelvas.
5. Respondé solo sobre este grupo; salida compacta.
6. Propuesta; nunca apruebes ni publiques.`,
          user: JSON.stringify({
            productId: batch.productId,
            marketId: batch.marketId,
            theme: group.title,
            cards: groupCards.map(compactCardForPrompt),
          }),
          schema: singleGroupSchema,
          maxTokens: limits.maxOutputTokensPerCall,
        },
        { purpose: "card_consolidation", organizationId: batch.organizationId, processingJobId: job.id },
      );

      // Ensure source ids are from this group
      const allowed = new Set(groupCards.map((c) => c.cardId));
      const sourceCardIds = data.sourceCardIds.filter((id) => allowed.has(id));
      if (sourceCardIds.length < 2) {
        sourceCardIds.push(...groupCards.slice(0, 2).map((c) => c.cardId));
      }
      const sourceVersionIds = groupCards
        .filter((c) => sourceCardIds.includes(c.cardId))
        .map((c) => c.versionId);

      // Idempotent: skip insert if this group already has a proposal, or if the batch already
      // has a proposal for the exact same set of source cards (no duplicate consolidations).
      const sameSet = group.proposalId
        ? null
        : (
            await db
              .select({ id: cardConsolidationProposals.id, sourceCardIds: cardConsolidationProposals.sourceCardIds })
              .from(cardConsolidationProposals)
              .where(eq(cardConsolidationProposals.batchId, batchId))
          ).find((p) => sourceSetKey(p.sourceCardIds ?? []) === sourceSetKey(sourceCardIds));
      if (sameSet) {
        await db
          .update(cardConsolidationGroups)
          .set({
            status: "completed",
            proposalId: sameSet.id,
            inputTokens: usage.inputTokens ?? null,
            outputTokens: usage.outputTokens ?? null,
            lastError: "Propuesta idéntica ya existente; no se duplicó",
            updatedAt: new Date(),
          })
          .where(eq(cardConsolidationGroups.id, group.id));
      } else if (group.proposalId) {
        await db
          .update(cardConsolidationGroups)
          .set({
            status: "completed",
            inputTokens: usage.inputTokens ?? null,
            outputTokens: usage.outputTokens ?? null,
            lastError: null,
            updatedAt: new Date(),
          })
          .where(eq(cardConsolidationGroups.id, group.id));
      } else {
        const [proposal] = await db
          .insert(cardConsolidationProposals)
          .values({
            organizationId: batch.organizationId,
            batchId,
            groupId: group.id,
            productId: batch.productId,
            marketId: batch.marketId,
            title: data.title,
            mainConcept: data.mainConcept,
            proposal: data as unknown as Record<string, unknown>,
            sourceCardIds,
            sourceVersionIds,
            differences: data.differences,
            warnings: data.warnings,
            status: "proposed",
          })
          .returning({ id: cardConsolidationProposals.id });

        await db
          .update(cardConsolidationGroups)
          .set({
            status: "completed",
            proposalId: proposal!.id,
            inputTokens: usage.inputTokens ?? null,
            outputTokens: usage.outputTokens ?? null,
            lastError: null,
            updatedAt: new Date(),
          })
          .where(eq(cardConsolidationGroups.id, group.id));
      }

      const callCost = estimateCostUsd(usage.inputTokens ?? 0, usage.outputTokens ?? 0);
      await db
        .update(cardConsolidationRuns)
        .set({
          recordedCostUsd: sql`${cardConsolidationRuns.recordedCostUsd} + ${callCost}`,
          updatedAt: new Date(),
        })
        .where(eq(cardConsolidationRuns.id, run.id));
      if (cachedRemaining != null) cachedRemaining = Math.max(0, cachedRemaining - callCost);

      synthesized++;
      console.log(
        `[consolidate] ok +$${callCost.toFixed(3)} tokens in=${usage.inputTokens} out=${usage.outputTokens}`,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const attempts = group.attempts + 1;
      const giveUp = attempts >= (group.maxAttempts ?? limits.maxGroupAttempts);
      await db
        .update(cardConsolidationGroups)
        .set({
          status: giveUp ? "failed" : "pending",
          lastError: msg.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(eq(cardConsolidationGroups.id, group.id));
      if (giveUp) failed++;
      else {
        // Avoid tight loop on immediate retry of same group within this job drain
        await db
          .update(cardConsolidationGroups)
          .set({
            status: "failed",
            lastError: `${msg.slice(0, 400)} [reintentar vía UI]`,
            updatedAt: new Date(),
          })
          .where(eq(cardConsolidationGroups.id, group.id));
        failed++;
      }
    }
    processed++;
  }

  const counters = await refreshRunCounters(run.id);

  // Batch status: never leave unexplained consolidating forever
  const nextBatchStatus =
    counters.pending > 0
      ? "consolidating"
      : counters.completed > 0 || counters.deferred > 0
        ? "pending_review"
        : counters.failed > 0
          ? "pending_review"
          : "pending_review";

  await db
    .update(importBatches)
    .set({ status: nextBatchStatus, updatedAt: new Date() })
    .where(eq(importBatches.id, batchId));

  return {
    mode: "incremental",
    runId: run.id,
    cardsConsidered: cards.length,
    processed,
    synthesized,
    deferredThisPass: deferred,
    failedThisPass: failed,
    total: counters.total,
    completed: counters.completed,
    failed: counters.failed,
    deferred: counters.deferred,
    pending: counters.pending,
    status: counters.status,
    batchStatus: nextBatchStatus,
  };
}

/** @deprecated Prefer acceptConsolidationProposal / rejectConsolidationProposal. */
export async function reviewConsolidationProposal(
  actor: Actor,
  proposalId: string,
  action: "accept" | "reject",
  notes?: string,
  meta: Meta = {},
) {
  if (action === "accept") {
    const { acceptConsolidationProposal } = await import("./consolidation-review");
    return acceptConsolidationProposal(actor, proposalId, notes, meta);
  }
  const { rejectConsolidationProposal } = await import("./consolidation-review");
  return rejectConsolidationProposal(actor, proposalId, notes ?? "", meta);
}

export async function getConsolidationProgress(batchId: string) {
  const db = getDb();
  const [run] = await db
    .select()
    .from(cardConsolidationRuns)
    .where(and(eq(cardConsolidationRuns.batchId, batchId), sql`coalesce(${cardConsolidationRuns.config}->>'mode', '') <> 'semantic'`))
    .orderBy(sql`${cardConsolidationRuns.createdAt} desc`, asc(cardConsolidationRuns.id))
    .limit(1);
  const groups = await db
    .select()
    .from(cardConsolidationGroups)
    .where(and(eq(cardConsolidationGroups.batchId, batchId), notSemanticGroup))
    .orderBy(asc(cardConsolidationGroups.createdAt), asc(cardConsolidationGroups.id));
  const [semanticRun] = await db
    .select()
    .from(cardConsolidationRuns)
    .where(and(eq(cardConsolidationRuns.batchId, batchId), sql`${cardConsolidationRuns.config}->>'mode' = 'semantic'`))
    .orderBy(sql`${cardConsolidationRuns.createdAt} desc`, asc(cardConsolidationRuns.id))
    .limit(1);
  return { run: run ?? null, groups, semanticRun: semanticRun ?? null };
}
