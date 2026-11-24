import "server-only";

import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { cardConsolidationProposals, importBatches, processingJobs, users } from "@/db/schema";
import { errorMessage } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import type { Actor } from "@/modules/auth/permissions";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { isPlanMode } from "@/modules/catalog/authoring";
import { enqueueJob } from "@/modules/processing/jobs";
import { planBudget } from "./cost";
import { ensureRestrictionQuestion, syncContradictionQuestions } from "./questions";

/**
 * Plan mode · integrated knowledge. When every document of a batch has been extracted (each card
 * with its literal quotes), the batch is integrated into the product's knowledge base WITHOUT the
 * manager reviewing cards:
 *   1. consolidation pass (existing pipeline): related cards are grouped and merged by the AI;
 *   2. every compatible proposal is accepted automatically (audited as «integración automática»);
 *      a proposal the AI marks as contradictory is NOT merged — it is surfaced by the conflict scan;
 *   3. conflict scan over the product (existing pipeline);
 *   4. real contradictions become questions for the manager, plus «what must never be promised».
 * Cards stay pending (never approved here): publishing the plan approves the ones it uses.
 */

export const PLAN_INTEGRATE_MODE = "plan_integrate";

/** Queues the integration of a finished batch (plan-mode products only). Idempotent per batch. */
export async function enqueuePlanIntegration(batchId: string): Promise<{ queued: boolean; reason?: string }> {
  const db = getDb();
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || !(await isPlanMode(db, batch.productId))) return { queued: false, reason: "not_plan_mode" };
  const existing = await db
    .select({ id: processingJobs.id, result: processingJobs.result })
    .from(processingJobs)
    .where(and(eq(processingJobs.kind, "batch_consolidate"), inArray(processingJobs.status, ["queued", "running"])));
  if (existing.some((j) => j.result?.batchId === batchId && j.result?.mode === PLAN_INTEGRATE_MODE)) {
    return { queued: false, reason: "already_queued" };
  }
  const job = await enqueueJob(db, { organizationId: batch.organizationId, kind: "batch_consolidate", createdById: batch.createdById, maxAttempts: 2 });
  await db
    .update(processingJobs)
    .set({ result: { batchId, productId: batch.productId, mode: PLAN_INTEGRATE_MODE } })
    .where(eq(processingJobs.id, job.id));
  await db.update(importBatches).set({ status: "consolidating", updatedAt: new Date() }).where(eq(importBatches.id, batchId));
  return { queued: true };
}

async function actorFor(userId: string): Promise<Actor | null> {
  const [u] = await getDb().select({ authUserId: users.authUserId }).from(users).where(eq(users.id, userId)).limit(1);
  return u ? loadActorByAuthUserId(u.authUserId) : null;
}

export async function runPlanIntegration(
  job: { id: string; organizationId: string; result?: Record<string, unknown> | null },
  workerId = "plan-integrate",
): Promise<Record<string, unknown>> {
  const db = getDb();
  const batchId = String(job.result?.batchId ?? "");
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch) return { mode: PLAN_INTEGRATE_MODE, skipped: "batch_not_found" };
  const base = { mode: PLAN_INTEGRATE_MODE, batchId, productId: batch.productId };

  const budget = await planBudget(batch.productId, 0);
  if (budget.over) {
    await db.update(importBatches).set({ status: "ready_for_consolidation", updatedAt: new Date() }).where(eq(importBatches.id, batchId));
    await recordAudit(db, {
      organizationId: batch.organizationId,
      actorId: null,
      action: "plan.integration_skipped_budget",
      entityType: "import_batch",
      entityId: batchId,
      marketId: batch.marketId,
      metadata: { spentUsd: budget.spentThisMonthUsd, capUsd: budget.monthlyCapUsd },
    });
    return { ...base, skipped: "monthly_cap" };
  }

  const actor = await actorFor(batch.createdById);
  if (!actor) return { ...base, skipped: "creator_inactive" };

  // 1) Consolidation pass (same pipeline and budget rules as the manual flow).
  const { runBatchConsolidation } = await import("@/modules/import/consolidate");
  const pass = await runBatchConsolidation({ id: job.id, organizationId: job.organizationId, result: { batchId, mode: "incremental" } }, workerId);

  // 2) Accept every compatible proposal automatically; contradictory ones are left to the scan.
  const { acceptConsolidationProposal } = await import("@/modules/import/consolidation-review");
  const proposals = await db
    .select()
    .from(cardConsolidationProposals)
    .where(and(eq(cardConsolidationProposals.batchId, batchId), inArray(cardConsolidationProposals.status, ["proposed", "edited"])));
  let accepted = 0;
  let contradictory = 0;
  const failures: string[] = [];
  for (const p of proposals) {
    if ((p.proposal as { contradictory?: boolean }).contradictory) {
      contradictory++;
      continue;
    }
    try {
      await acceptConsolidationProposal(actor, p.id, "Integración automática (modo plan).");
      accepted++;
    } catch (e) {
      failures.push(`${p.id}: ${errorMessage(e)}`.slice(0, 200));
    }
  }

  // 3) Conflicts across the product's knowledge.
  const { runConflictScan } = await import("@/modules/import/conflicts");
  const scan = await runConflictScan({ id: job.id, organizationId: job.organizationId, result: { batchId } }).catch((e) => ({ error: errorMessage(e) }));

  // 4) Questions for the manager (the only interruptions).
  const scope = { organizationId: batch.organizationId, productId: batch.productId, marketId: batch.marketId };
  const questions = await syncContradictionQuestions(db, scope);
  await ensureRestrictionQuestion(db, scope);

  // 5) The plan draft is generated from the whole integrated knowledge (never overwrites a draft
  //    the manager already edited).
  const { generatePlanDraft } = await import("./draft");
  const draft = await generatePlanDraft(actor, { productId: batch.productId, marketId: batch.marketId }, { processingJobId: job.id }).catch((e) => ({
    error: errorMessage(e),
  }));

  await db.update(importBatches).set({ status: "completed", finishedAt: new Date(), updatedAt: new Date() }).where(eq(importBatches.id, batchId));
  await recordAudit(db, {
    organizationId: batch.organizationId,
    actorId: null,
    action: "plan.knowledge_integrated",
    entityType: "import_batch",
    entityId: batchId,
    marketId: batch.marketId,
    metadata: { accepted, contradictory, failures, questions: questions.created, pass: pass.synthesized ?? null, draft },
  });
  return { ...base, accepted, contradictory, failures, scan, questionsCreated: questions.created, draft };
}
