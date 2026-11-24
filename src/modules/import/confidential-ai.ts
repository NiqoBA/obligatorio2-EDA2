import "server-only";

import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { importBatchItems, importBatches } from "@/db/schema";
import { getEnv } from "@/lib/env";

/**
 * Whether confidential document content may be sent to an external AI provider.
 *
 * Prefer batch-scoped authorization (import_batches.ai_external_authorized_at).
 * The global env flag remains a legacy escape hatch and applies org-wide — avoid
 * enabling it when a single batch authorization is enough.
 */
export async function isConfidentialExternalAiAuthorized(opts: {
  documentVersionId: string;
  confidentiality: string;
}): Promise<{ allowed: boolean; reason: string }> {
  if (opts.confidentiality !== "confidential") {
    return { allowed: true, reason: "not_confidential" };
  }

  const db = getDb();
  const [item] = await db
    .select({
      batchId: importBatchItems.batchId,
      authorizedAt: importBatches.aiExternalAuthorizedAt,
      provider: importBatches.aiExternalProvider,
    })
    .from(importBatchItems)
    .innerJoin(importBatches, eq(importBatches.id, importBatchItems.batchId))
    .where(eq(importBatchItems.documentVersionId, opts.documentVersionId))
    .limit(1);

  if (item?.authorizedAt) {
    return {
      allowed: true,
      reason: `batch_authorized:${item.batchId}:${item.provider ?? "unknown"}`,
    };
  }

  if (getEnv().AI_CONFIDENTIAL_PROCESSING_APPROVED) {
    return { allowed: true, reason: "global_env_flag" };
  }

  return { allowed: false, reason: "not_authorized" };
}

/** True if this org×batch row already carries an external-AI authorization. */
export async function batchHasExternalAiAuthorization(batchId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ at: importBatches.aiExternalAuthorizedAt })
    .from(importBatches)
    .where(and(eq(importBatches.id, batchId)))
    .limit(1);
  return !!row?.at;
}
