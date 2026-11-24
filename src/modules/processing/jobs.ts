import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, type DbExecutor } from "@/db/client";
import { processingJobs } from "@/db/schema";

export type ProcessingJob = typeof processingJobs.$inferSelect;
export type JobKind = ProcessingJob["kind"];

export const LEASE_MINUTES = 30;

export async function enqueueJob(
  executor: DbExecutor,
  job: {
    organizationId: string;
    kind: JobKind;
    documentVersionId?: string;
    cardVersionId?: string;
    createdById?: string | null;
    maxAttempts?: number;
  },
): Promise<ProcessingJob> {
  const [row] = await executor
    .insert(processingJobs)
    .values({
      organizationId: job.organizationId,
      kind: job.kind,
      documentVersionId: job.documentVersionId ?? null,
      cardVersionId: job.cardVersionId ?? null,
      createdById: job.createdById ?? null,
      maxAttempts: job.maxAttempts ?? 3,
      stage: "queued",
    })
    .returning();
  return row!;
}

/**
 * Atomically claim the next runnable job: queued and due, or running with an
 * expired lease (an interrupted worker). SKIP LOCKED lets several workers run.
 */
export async function claimNextJob(workerId: string, kinds?: JobKind[]): Promise<ProcessingJob | null> {
  const db = getDb();
  await failExhaustedJobs();
  const kindFilter = kinds?.length
    ? sql`AND kind IN (${sql.join(
        kinds.map((k) => sql`${k}::job_kind`),
        sql`, `,
      )})`
    : sql``;
  const result = await db.execute<{ id: string }>(sql`
    UPDATE processing_jobs SET
      status = 'running',
      attempts = attempts + 1,
      locked_by = ${workerId},
      locked_until = now() + (${LEASE_MINUTES} || ' minutes')::interval,
      started_at = COALESCE(started_at, now()),
      updated_at = now()
    WHERE id = (
      SELECT id FROM processing_jobs
      WHERE attempts < max_attempts
        AND (
          (status = 'queued' AND run_after <= now())
          OR (status = 'running' AND locked_until < now())
        )
        ${kindFilter}
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id`);
  const id = result.rows[0]?.id;
  if (!id) return null;
  const [job] = await db.select().from(processingJobs).where(eq(processingJobs.id, id));
  return job ?? null;
}

/** Jobs whose lease expired after the last allowed attempt are marked failed. */
async function failExhaustedJobs(): Promise<void> {
  await getDb().execute(sql`
    UPDATE processing_jobs SET status = 'failed', finished_at = now(), updated_at = now(),
      last_error = COALESCE(last_error, 'Proceso interrumpido y sin reintentos disponibles')
    WHERE status = 'running' AND locked_until < now() AND attempts >= max_attempts`);
}

export async function heartbeat(jobId: string, workerId: string, stage?: string): Promise<void> {
  try {
    await getDb()
      .update(processingJobs)
      .set({
        lockedUntil: sql`now() + (${LEASE_MINUTES} || ' minutes')::interval`,
        ...(stage ? { stage } : {}),
      })
      .where(and(eq(processingJobs.id, jobId), eq(processingJobs.lockedBy, workerId)));
  } catch {
    // Direct/script runs may use a synthetic job id; never abort consolidation on heartbeat.
  }
}

export async function completeJob(jobId: string, result: Record<string, unknown>, stage = "completed"): Promise<void> {
  await getDb()
    .update(processingJobs)
    // Merge instead of replace: job inputs stored in `result` (e.g. batchId, mode) must survive
    // completion — budget accounting identifies a batch's AI spend through them.
    .set({
      status: "succeeded",
      stage,
      result: sql`coalesce(${processingJobs.result}, '{}'::jsonb) || ${JSON.stringify(result)}::jsonb`,
      finishedAt: new Date(),
      lockedUntil: null,
      lastError: null,
    })
    .where(eq(processingJobs.id, jobId));
}

/**
 * Record a failure. Retryable failures go back to the queue with exponential
 * backoff while attempts remain; otherwise the job is failed permanently.
 * Returns true when the job will be retried.
 */
export async function failJob(job: ProcessingJob, error: string, retryable: boolean): Promise<boolean> {
  const willRetry = retryable && job.attempts < job.maxAttempts;
  const backoffSeconds = 30 * 2 ** Math.max(job.attempts - 1, 0);
  await getDb()
    .update(processingJobs)
    .set(
      willRetry
        ? {
            status: "queued",
            lastError: error,
            lockedUntil: null,
            lockedBy: null,
            runAfter: sql`now() + (${backoffSeconds} || ' seconds')::interval`,
          }
        : { status: "failed", lastError: error, lockedUntil: null, finishedAt: new Date() },
    )
    .where(eq(processingJobs.id, job.id));
  return willRetry;
}

export async function hasActiveJob(
  executor: DbExecutor,
  where: { documentVersionId?: string; cardVersionId?: string },
): Promise<boolean> {
  const cond = where.documentVersionId
    ? eq(processingJobs.documentVersionId, where.documentVersionId)
    : eq(processingJobs.cardVersionId, where.cardVersionId!);
  const rows = await executor
    .select({ id: processingJobs.id })
    .from(processingJobs)
    .where(and(cond, inArray(processingJobs.status, ["queued", "running"])))
    .limit(1);
  return rows.length > 0;
}
