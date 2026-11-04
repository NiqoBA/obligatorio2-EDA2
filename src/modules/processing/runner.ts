import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { errorMessage, isDomainError } from "@/lib/errors";
import { AiProviderError } from "@/modules/ai/types";
import { indexCardVersion } from "@/modules/retrieval/indexer";
import { claimNextJob, completeJob, failJob, type ProcessingJob } from "./jobs";
import { runIngestion } from "./ingestion";

export const newWorkerId = () => `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

async function runJob(job: ProcessingJob, workerId: string): Promise<void> {
  try {
    if (job.kind === "document_ingestion") {
      const outcome = await runIngestion(job, workerId);
      if (outcome.kind === "done") await completeJob(job.id, outcome.result);
      else await failJob(job, outcome.error, outcome.kind === "retry");
      return;
    }
    if (job.kind === "card_indexing") {
      if (!job.cardVersionId) {
        await failJob(job, "Trabajo de indexación sin versión de ficha", false);
        return;
      }
      const result = await indexCardVersion(job.cardVersionId, { organizationId: job.organizationId, processingJobId: job.id });
      await completeJob(job.id, result);
      return;
    }
    await failJob(job, `Tipo de trabajo desconocido: ${String(job.kind)}`, false);
  } catch (e) {
    const retryable =
      e instanceof AiProviderError ? e.retryable : isDomainError(e) ? e.code === "STORAGE" : true;
    console.error(`[worker] trabajo ${job.id} (${job.kind}) falló:`, errorMessage(e));
    await failJob(job, errorMessage(e), retryable);
  }
}

/** Process runnable jobs until the queue is empty (or `maxJobs` is reached). */
export async function drainJobs(opts: { workerId?: string; maxJobs?: number } = {}): Promise<number> {
  const workerId = opts.workerId ?? newWorkerId();
  let processed = 0;
  while (processed < (opts.maxJobs ?? Infinity)) {
    const job = await claimNextJob(workerId);
    if (!job) break;
    await runJob(job, workerId);
    processed++;
  }
  return processed;
}

let draining: Promise<number> | null = null;

/**
 * Fire-and-forget drain used right after an upload/approval inside the web
 * process. At most one in-process drain runs at a time; the standalone
 * `pnpm worker` process picks up anything left behind (e.g. after a restart).
 */
export function kickJobs(): Promise<number> {
  if (!draining) {
    draining = drainJobs()
      .catch((e) => {
        console.error("[worker] error drenando la cola:", errorMessage(e));
        return 0;
      })
      .finally(() => {
        draining = null;
      });
  }
  return draining;
}
