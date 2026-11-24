/**
 * Batch-scoped confidential AI authorization, cost estimation, and mass reprocess
 * of text_only documents that already have chunks (no re-upload / no re-parse).
 */
import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  documentChunks,
  documentVersions,
  importBatchItems,
  importBatches,
  knowledgeCards,
  processingJobs,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requirePermission } from "@/modules/auth/permissions";
import { requireAudienceWrite } from "@/modules/catalog/audience";
import { WINDOW_MAX_CHARS } from "@/modules/extraction/service";
import { hasActiveJob, enqueueJob } from "@/modules/processing/jobs";
import { kickJobs } from "@/modules/processing/runner";
import { getImportBatchDetail, refreshBatchCounts } from "./batch-service";

type Meta = { ipAddress?: string | null };

const CHARS_PER_TOKEN = 4;
/** Overhead per extraction window (system + schema + instructions), rough. */
const OVERHEAD_INPUT_TOKENS_PER_WINDOW = 2_500;
/** Structured card JSON per window — conservative. */
const EST_OUTPUT_TOKENS_PER_WINDOW = 3_500;
/** One classification call per document (short excerpt). */
const EST_CLASSIFY_INPUT = 4_000;
const EST_CLASSIFY_OUTPUT = 800;

export type BatchAiEstimateDoc = {
  documentId: string;
  versionId: string;
  filename: string;
  status: string;
  chunks: number;
  chars: number;
  windows: number;
  estInputTokens: number;
  estOutputTokens: number;
  estCostUsd: number;
  eligible: boolean;
  skipReason?: string;
};

export type BatchAiEstimate = {
  batchId: string;
  provider: string;
  model: string;
  rates: { inputUsdPer1M: number; outputUsdPer1M: number };
  eligibleCount: number;
  skippedOcrCount: number;
  skippedOtherCount: number;
  totalChunks: number;
  totalChars: number;
  totalWindows: number;
  estInputTokens: number;
  estOutputTokens: number;
  estCostUsd: number;
  largeDocuments: BatchAiEstimateDoc[];
  documents: BatchAiEstimateDoc[];
};

function windowsForChars(chars: number): number {
  if (chars <= 0) return 0;
  return Math.max(1, Math.ceil(chars / WINDOW_MAX_CHARS));
}

function costUsd(inputTokens: number, outputTokens: number): number {
  const env = getEnv();
  return (
    (inputTokens * env.AI_COST_USD_PER_1M_INPUT) / 1_000_000 +
    (outputTokens * env.AI_COST_USD_PER_1M_OUTPUT) / 1_000_000
  );
}

/**
 * Batch of the actor's organization whose WHOLE audience the actor holds: estimating, authorizing
 * and enqueueing external AI all commit (or prepare) spend on that batch's content.
 */
async function getBatchOrThrow(actor: Actor, batchId: string) {
  const [batch] = await getDb().select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || batch.organizationId !== actor.organizationId) {
    throw new DomainError("NOT_FOUND", "Lote no encontrado");
  }
  await requireAudienceWrite(actor, batch);
  return batch;
}

/** Estimate AI extraction cost for eligible text_only docs in the batch. */
export async function estimateBatchAiReprocess(actor: Actor, batchId: string): Promise<BatchAiEstimate> {
  requirePermission(actor, "documents:reprocess");
  const batch = await getBatchOrThrow(actor, batchId);
  const env = getEnv();
  const db = getDb();

  const rows = await db
    .select({
      itemId: importBatchItems.id,
      filename: importBatchItems.originalFilename,
      documentId: importBatchItems.documentId,
      versionId: importBatchItems.documentVersionId,
      itemStage: importBatchItems.stage,
      versionStatus: documentVersions.status,
      mimeType: documentVersions.mimeType,
      statusDetail: documentVersions.statusDetail,
    })
    .from(importBatchItems)
    .leftJoin(documentVersions, eq(documentVersions.id, importBatchItems.documentVersionId))
    .where(eq(importBatchItems.batchId, batchId))
    .orderBy(asc(importBatchItems.sortOrder), asc(importBatchItems.id));

  const documentsOut: BatchAiEstimateDoc[] = [];
  let skippedOcr = 0;
  let skippedOther = 0;

  for (const row of rows) {
    if (!row.versionId || !row.documentId) {
      skippedOther++;
      continue;
    }
    const [agg] = await db
      .select({
        chunks: sql<number>`count(*)::int`,
        chars: sql<number>`coalesce(sum(length(${documentChunks.content})), 0)::int`,
      })
      .from(documentChunks)
      .where(eq(documentChunks.documentVersionId, row.versionId));

    const chunks = Number(agg?.chunks ?? 0);
    const chars = Number(agg?.chars ?? 0);
    const isImage = (row.mimeType ?? "").startsWith("image/");
    const isEmpty = row.versionStatus === "empty" || (chunks === 0 && !isImage);
    const needsOcr =
      isImage ||
      row.versionStatus === "empty" ||
      (row.versionStatus === "needs_attention" && chunks === 0);

    if (needsOcr) {
      skippedOcr++;
      documentsOut.push({
        documentId: row.documentId,
        versionId: row.versionId,
        filename: row.filename,
        status: row.versionStatus ?? "unknown",
        chunks,
        chars,
        windows: 0,
        estInputTokens: 0,
        estOutputTokens: 0,
        estCostUsd: 0,
        eligible: false,
        skipReason: isImage ? "ocr_image" : "ocr_or_empty",
      });
      continue;
    }

    const [existingCard] = await db
      .select({ id: knowledgeCards.id })
      .from(knowledgeCards)
      .where(eq(knowledgeCards.originDocumentVersionId, row.versionId))
      .limit(1);
    if (existingCard) {
      skippedOther++;
      documentsOut.push({
        documentId: row.documentId,
        versionId: row.versionId,
        filename: row.filename,
        status: row.versionStatus ?? "unknown",
        chunks,
        chars,
        windows: 0,
        estInputTokens: 0,
        estOutputTokens: 0,
        estCostUsd: 0,
        eligible: false,
        skipReason: "already_has_cards",
      });
      continue;
    }

    if (chunks === 0) {
      skippedOther++;
      documentsOut.push({
        documentId: row.documentId,
        versionId: row.versionId,
        filename: row.filename,
        status: row.versionStatus ?? "unknown",
        chunks,
        chars,
        windows: 0,
        estInputTokens: 0,
        estOutputTokens: 0,
        estCostUsd: 0,
        eligible: false,
        skipReason: "no_chunks",
      });
      continue;
    }

    // Eligible: text_only (or needs_attention with chunks from confidential skip)
    const windows = windowsForChars(chars);
    const estInput =
      Math.ceil(chars / CHARS_PER_TOKEN) + windows * OVERHEAD_INPUT_TOKENS_PER_WINDOW + EST_CLASSIFY_INPUT;
    const estOutput = windows * EST_OUTPUT_TOKENS_PER_WINDOW + EST_CLASSIFY_OUTPUT;
    documentsOut.push({
      documentId: row.documentId,
      versionId: row.versionId,
      filename: row.filename,
      status: row.versionStatus ?? "unknown",
      chunks,
      chars,
      windows,
      estInputTokens: estInput,
      estOutputTokens: estOutput,
      estCostUsd: costUsd(estInput, estOutput),
      eligible: true,
    });
  }

  const eligible = documentsOut.filter((d) => d.eligible);
  const estimate: BatchAiEstimate = {
    batchId,
    provider: env.AI_CHAT_PROVIDER,
    model: env.AI_CHAT_MODEL,
    rates: {
      inputUsdPer1M: env.AI_COST_USD_PER_1M_INPUT,
      outputUsdPer1M: env.AI_COST_USD_PER_1M_OUTPUT,
    },
    eligibleCount: eligible.length,
    skippedOcrCount: skippedOcr,
    skippedOtherCount: skippedOther,
    totalChunks: eligible.reduce((a, d) => a + d.chunks, 0),
    totalChars: eligible.reduce((a, d) => a + d.chars, 0),
    totalWindows: eligible.reduce((a, d) => a + d.windows, 0),
    estInputTokens: eligible.reduce((a, d) => a + d.estInputTokens, 0),
    estOutputTokens: eligible.reduce((a, d) => a + d.estOutputTokens, 0),
    estCostUsd: eligible.reduce((a, d) => a + d.estCostUsd, 0),
    largeDocuments: [...eligible].sort((a, b) => b.chars - a.chars).slice(0, 5),
    documents: documentsOut,
  };

  await db
    .update(importBatches)
    .set({ estimatedAiCostUsd: estimate.estCostUsd, updatedAt: new Date() })
    .where(eq(importBatches.id, batch.id));

  return estimate;
}

export const authorizeBatchAiSchema = z.object({
  batchId: z.string().uuid(),
  purpose: z.string().min(10).max(500),
  scope: z.string().min(10).max(1000),
  notes: z.string().max(2000).optional(),
  budgetUsd: z.coerce.number().positive().max(10_000).optional(),
  /** Explicit acknowledgment that confidential content will leave the private store to OpenAI. */
  acknowledgeExternalTransfer: z.literal(true),
});

/**
 * Record batch-scoped OpenAI authorization. Does NOT enable the global env flag.
 * Does NOT enqueue jobs — call enqueueBatchAiReprocess after cost confirmation.
 */
export async function authorizeBatchExternalAi(
  actor: Actor,
  raw: z.input<typeof authorizeBatchAiSchema>,
  meta: Meta = {},
) {
  requirePermission(actor, "documents:reprocess");
  const input = authorizeBatchAiSchema.parse(raw);
  const batch = await getBatchOrThrow(actor, input.batchId);
  if (batch.organizationId !== actor.organizationId) {
    throw new DomainError("FORBIDDEN", "Lote de otra organización");
  }

  const db = getDb();
  const [updated] = await db
    .update(importBatches)
    .set({
      aiExternalAuthorizedAt: new Date(),
      aiExternalAuthorizedById: actor.userId,
      aiExternalProvider: "openai",
      aiExternalPurpose: input.purpose,
      aiExternalScope: input.scope,
      aiExternalNotes: input.notes ?? null,
      aiBudgetUsd: input.budgetUsd ?? null,
      updatedAt: new Date(),
    })
    .where(eq(importBatches.id, batch.id))
    .returning();

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "import_batch.ai_external_authorized",
    entityType: "import_batch",
    entityId: batch.id,
    marketId: batch.marketId,
    metadata: {
      provider: "openai",
      purpose: input.purpose,
      scope: input.scope,
      budgetUsd: input.budgetUsd ?? null,
      globalFlagUntouched: true,
    },
    ipAddress: meta.ipAddress ?? null,
  });

  return updated!;
}

export const enqueueBatchAiSchema = z.object({
  batchId: z.string().uuid(),
  confirmEstimatedCostUsd: z.coerce.number().nonnegative(),
  /** Must match estimate within tolerance after manager review. */
  confirmAiCost: z.literal(true),
});

/**
 * Enqueue AI extraction for eligible documents. Reuses existing chunks.
 * Requires prior batch authorization. Does not touch OCR pending files.
 */
export async function enqueueBatchAiReprocess(
  actor: Actor,
  raw: z.input<typeof enqueueBatchAiSchema>,
  meta: Meta = {},
) {
  requirePermission(actor, "documents:reprocess");
  const input = enqueueBatchAiSchema.parse(raw);
  const batch = await getBatchOrThrow(actor, input.batchId);

  if (!batch.aiExternalAuthorizedAt && !getEnv().AI_CONFIDENTIAL_PROCESSING_APPROVED) {
    throw new DomainError(
      "FORBIDDEN",
      "Este lote no tiene autorización registrada para enviar contenido confidencial a OpenAI.",
    );
  }

  const estimate = await estimateBatchAiReprocess(actor, input.batchId);
  if (estimate.eligibleCount === 0) {
    throw new DomainError("VALIDATION", "No hay documentos elegibles para extracción IA");
  }

  const tol = Math.max(0.5, estimate.estCostUsd * 0.25);
  if (Math.abs(input.confirmEstimatedCostUsd - estimate.estCostUsd) > tol) {
    throw new DomainError(
      "VALIDATION",
      `La confirmación de costo (USD ${input.confirmEstimatedCostUsd.toFixed(2)}) no coincide con la estimación actual (USD ${estimate.estCostUsd.toFixed(2)}). Volvé a estimar.`,
      { estimate },
    );
  }

  if (!getEnv().OPENAI_API_KEY) {
    throw new DomainError("VALIDATION", "Falta OPENAI_API_KEY en el entorno del servidor");
  }

  const budget = batch.aiBudgetUsd;
  /** Conservative buffer so observed spend can exceed estimate slightly without breeching budget. */
  const SAFETY = 1.15;
  const eligibleSorted = estimate.documents
    .filter((d) => d.eligible)
    .sort((a, b) => a.estCostUsd - b.estCostUsd);

  const toEnqueue: typeof eligibleSorted = [];
  const deferredBudget: typeof eligibleSorted = [];
  let reserved = 0;
  for (const doc of eligibleSorted) {
    const next = reserved + doc.estCostUsd * SAFETY;
    if (budget != null && next > budget) {
      deferredBudget.push(doc);
      continue;
    }
    reserved = next;
    toEnqueue.push(doc);
  }

  if (toEnqueue.length === 0) {
    throw new DomainError(
      "VALIDATION",
      budget != null
        ? `Ningún documento cabe en el presupuesto restante (USD ${budget.toFixed(2)}).`
        : "No hay documentos para encolar",
    );
  }

  const db = getDb();
  let enqueued = 0;
  let skippedActive = 0;

  await db
    .update(importBatches)
    .set({
      status: "processing",
      aiProcessingConfirmed: true,
      estimatedAiCostUsd: toEnqueue.reduce((a, d) => a + d.estCostUsd, 0),
      startedAt: batch.startedAt ?? new Date(),
      updatedAt: new Date(),
    })
    .where(eq(importBatches.id, batch.id));

  for (const doc of toEnqueue) {
    if (await hasActiveJob(db, { documentVersionId: doc.versionId })) {
      skippedActive++;
      continue;
    }
    await db
      .update(documentVersions)
      .set({
        status: "uploaded",
        statusDetail: `Reproceso IA autorizado (chunks existentes). Reserva est. USD ${doc.estCostUsd.toFixed(2)}`,
        updatedAt: new Date(),
      })
      .where(eq(documentVersions.id, doc.versionId));
    await db
      .update(importBatchItems)
      .set({
        stage: "validating",
        statusDetail: `En cola para extracción IA · reserva ~USD ${doc.estCostUsd.toFixed(2)}`,
        updatedAt: new Date(),
      })
      .where(and(eq(importBatchItems.batchId, batch.id), eq(importBatchItems.documentVersionId, doc.versionId)));
    await enqueueJob(db, {
      organizationId: actor.organizationId,
      kind: "document_ingestion",
      documentVersionId: doc.versionId,
      createdById: actor.userId,
    });
    enqueued++;
  }

  for (const doc of deferredBudget) {
    await db
      .update(importBatchItems)
      .set({
        stage: "needs_attention",
        statusDetail: `Diferido: no cabe en presupuesto del lote (est. USD ${doc.estCostUsd.toFixed(2)})`,
        updatedAt: new Date(),
      })
      .where(and(eq(importBatchItems.batchId, batch.id), eq(importBatchItems.documentVersionId, doc.versionId)));
  }

  await refreshBatchCounts(batch.id);
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "import_batch.ai_reprocess_enqueued",
    entityType: "import_batch",
    entityId: batch.id,
    marketId: batch.marketId,
    metadata: {
      enqueued,
      skippedActive,
      deferredBudget: deferredBudget.length,
      reservedUsd: reserved,
      budgetUsd: budget,
      eligibleCount: estimate.eligibleCount,
      estCostUsd: estimate.estCostUsd,
      skippedOcr: estimate.skippedOcrCount,
    },
    ipAddress: meta.ipAddress ?? null,
  });

  kickJobs();
  return {
    enqueued,
    skippedActive,
    deferredBudget: deferredBudget.length,
    reservedUsd: reserved,
    estimate,
    detail: await getImportBatchDetail(actor, batch.id),
  };
}

/** Aggregate recorded AI spend for versions in a batch (from ai_invocations). */
export async function getBatchAiSpend(batchId: string): Promise<{
  invocations: number;
  inputTokens: number;
  outputTokens: number;
  estCostUsd: number;
}> {
  const env = getEnv();
  const db = getDb();
  const versionIds = await db
    .select({ id: importBatchItems.documentVersionId })
    .from(importBatchItems)
    .where(eq(importBatchItems.batchId, batchId));
  const ids = versionIds.map((v) => v.id).filter(Boolean) as string[];
  if (ids.length === 0) return { invocations: 0, inputTokens: 0, outputTokens: 0, estCostUsd: 0 };

  const jobs = await db
    .select({ id: processingJobs.id })
    .from(processingJobs)
    .where(inArray(processingJobs.documentVersionId, ids));
  if (jobs.length === 0) return { invocations: 0, inputTokens: 0, outputTokens: 0, estCostUsd: 0 };

  const { aiInvocations } = await import("@/db/schema");
  const [agg] = await db
    .select({
      invocations: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum(${aiInvocations.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${aiInvocations.outputTokens}), 0)::int`,
    })
    .from(aiInvocations)
    .where(
      inArray(
        aiInvocations.processingJobId,
        jobs.map((j) => j.id),
      ),
    );

  const inputTokens = Number(agg?.inputTokens ?? 0);
  const outputTokens = Number(agg?.outputTokens ?? 0);
  return {
    invocations: Number(agg?.invocations ?? 0),
    inputTokens,
    outputTokens,
    estCostUsd: costUsd(inputTokens, outputTokens),
  };
}
