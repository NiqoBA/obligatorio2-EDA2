import "server-only";

import { isPlanMode } from "@/modules/catalog/authoring";
import { audienceInputSchema, overlapsAudience, requireAudienceAccess, requireAudienceWrite, resolveAudience, visibleIn } from "@/modules/catalog/audience";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { type DbExecutor, getDb } from "@/db/client";
import {
  documentConfidentiality,
  documentVersions,
  documents,
  importBatchItems,
  importBatches,
  cardConsolidationProposals,
  knowledgeCards,
  knowledgeConflicts,
  productMarkets,
  products,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { DomainError, errorMessage } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { FORMAT_MIME, detectFormat } from "@/modules/documents/parsers";
import { enqueueJob } from "@/modules/processing/jobs";
import { kickJobs } from "@/modules/processing/runner";
import { getStorage } from "@/modules/storage";
import { getImportUploadLimits } from "./limits";
import { expandZipSafeDetailed } from "./zip";

type Meta = { ipAddress?: string | null };

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export { getImportUploadLimits };

export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "archivo";
  return base.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 200) || "archivo";
}

async function assertProductInMarket(productId: string, marketId: string, organizationId: string) {
  const [pm] = await getDb()
    .select({ available: productMarkets.isAvailable })
    .from(productMarkets)
    .innerJoin(products, eq(products.id, productMarkets.productId))
    .where(
      and(
        eq(productMarkets.productId, productId),
        eq(productMarkets.marketId, marketId),
        eq(products.organizationId, organizationId),
        eq(products.isActive, true),
      ),
    )
    .limit(1);
  if (!pm?.available) throw new DomainError("VALIDATION", "El producto no está habilitado en este mercado");
}

export const createBatchSchema = z.object({
  productId: z.string().uuid(),
  marketId: z.string().uuid(),
  title: z.string().min(3).max(200),
  defaultConfidentiality: z.enum(documentConfidentiality.enumValues).default("confidential"),
  /** «Base» or countries; omitted = only the batch's market. Documents and cards inherit it. */
  audience: audienceInputSchema.nullish(),
});

export async function createImportBatch(
  actor: Actor,
  raw: z.input<typeof createBatchSchema>,
  meta: Meta = {},
  /**
   * `executor`: run inside the caller's transaction (so a caller can link the batch atomically).
   * `creationKey`: stable operation id; unique per organization (a retry cannot create a second batch).
   */
  opts: { executor?: DbExecutor; creationKey?: string } = {},
) {
  requirePermission(actor, "documents:upload");
  const input = createBatchSchema.parse(raw);
  requireMarketAccess(actor, input.marketId);
  await assertProductInMarket(input.productId, input.marketId, actor.organizationId);
  const audience = await resolveAudience(actor, input.productId, input.marketId, input.audience);

  const db = opts.executor ?? getDb();
  const [batch] = await db
    .insert(importBatches)
    .values({
      organizationId: actor.organizationId,
      productId: input.productId,
      marketId: input.marketId,
      ...audience,
      title: input.title,
      defaultConfidentiality: input.defaultConfidentiality,
      createdById: actor.userId,
      status: "draft",
      creationKey: opts.creationKey ?? null,
    })
    .returning();

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "import_batch.created",
    entityType: "import_batch",
    entityId: batch!.id,
    marketId: input.marketId,
    ipAddress: meta.ipAddress ?? null,
  });
  return batch!;
}

export async function listImportBatches(
  actor: Actor,
  scope: { productId: string; marketId: string },
) {
  requirePermission(actor, "documents:read");
  requireMarketAccess(actor, scope.marketId);
  return getDb()
    .select()
    .from(importBatches)
    .where(
      and(
        eq(importBatches.organizationId, actor.organizationId),
        eq(importBatches.productId, scope.productId),
        visibleIn(importBatches, scope.marketId),
      ),
    )
    .orderBy(desc(importBatches.createdAt), asc(importBatches.id))
    .limit(50);
}

/** `mode`: "read" (visible in one of the actor's markets) or "write" (actor holds its whole audience). */
async function getBatchOrThrow(actor: Actor, batchId: string, mode: "read" | "write") {
  const [batch] = await getDb().select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || batch.organizationId !== actor.organizationId) {
    throw new DomainError("NOT_FOUND", "Lote no encontrado");
  }
  if (mode === "write") await requireAudienceWrite(actor, batch);
  else await requireAudienceAccess(actor, batch);
  return batch;
}

export async function getImportBatchDetail(actor: Actor, batchId: string) {
  requirePermission(actor, "documents:read");
  const batch = await getBatchOrThrow(actor, batchId, "read");
  const items = await getDb()
    .select()
    .from(importBatchItems)
    .where(eq(importBatchItems.batchId, batchId))
    .orderBy(asc(importBatchItems.sortOrder), asc(importBatchItems.id));
  const consolidations = await getDb()
    .select()
    .from(cardConsolidationProposals)
    .where(eq(cardConsolidationProposals.batchId, batchId))
    .orderBy(asc(cardConsolidationProposals.createdAt), asc(cardConsolidationProposals.id));
  const conflicts = await getDb()
    .select()
    .from(knowledgeConflicts)
    .where(eq(knowledgeConflicts.batchId, batchId))
    .orderBy(asc(knowledgeConflicts.createdAt), asc(knowledgeConflicts.id));
  const { getConsolidationProgress } = await import("@/modules/import/consolidate");
  const consolidationProgress = await getConsolidationProgress(batchId);
  return { batch, items, consolidations, conflicts, consolidationProgress };
}

type IncomingFile = { filename: string; data: Buffer; relativePath?: string; fromZip?: boolean };

type AddFileResult = {
  itemId: string;
  duplicate?: boolean;
  needsAttention?: boolean;
};

async function insertNeedsAttentionItem(
  batchId: string,
  opts: {
    filename: string;
    relativePath?: string;
    sizeBytes?: number;
    sha256?: string | null;
    mimeType?: string | null;
    reason: string;
    fromZip?: boolean;
    sortOrder: number;
  },
): Promise<AddFileResult> {
  const [item] = await getDb()
    .insert(importBatchItems)
    .values({
      batchId,
      originalFilename: opts.filename,
      relativePath: opts.relativePath ?? opts.filename,
      mimeType: opts.mimeType ?? null,
      sizeBytes: opts.sizeBytes ?? null,
      sha256: opts.sha256 ?? null,
      stage: "needs_attention",
      statusDetail: opts.reason,
      fromZip: !!opts.fromZip,
      sortOrder: opts.sortOrder,
    })
    .returning();
  return { itemId: item!.id, needsAttention: true };
}

async function addOneFile(
  actor: Actor,
  batch: typeof importBatches.$inferSelect,
  file: IncomingFile,
  sortOrder: number,
): Promise<AddFileResult> {
  const env = getEnv();
  const maxBytes = env.IMPORT_BATCH_MAX_FILE_MB * 1024 * 1024;
  if (file.data.length === 0) throw new DomainError("VALIDATION", `Archivo vacío: ${file.filename}`);

  const filename = sanitizeFilename(file.filename);
  if (file.data.length > maxBytes) {
    const hash = sha256(file.data);
    const dbEarly = getDb();
    const [existingOver] = await dbEarly
      .select()
      .from(importBatchItems)
      .where(and(eq(importBatchItems.batchId, batch.id), eq(importBatchItems.sha256, hash)))
      .limit(1);
    if (existingOver) return { itemId: existingOver.id, duplicate: true, needsAttention: existingOver.stage === "needs_attention" };
    return insertNeedsAttentionItem(batch.id, {
      filename,
      relativePath: file.relativePath,
      sizeBytes: file.data.length,
      sha256: hash,
      reason: `Supera el máximo por documento (${env.IMPORT_BATCH_MAX_FILE_MB} MB). El resto del lote continúa. Podés reintentar este ítem con un archivo dentro del límite.`,
      fromZip: file.fromZip,
      sortOrder,
    });
  }

  let format: keyof typeof FORMAT_MIME;
  try {
    format = detectFormat(file.data, filename);
  } catch (e) {
    return insertNeedsAttentionItem(batch.id, {
      filename,
      relativePath: file.relativePath,
      sizeBytes: file.data.length,
      sha256: sha256(file.data),
      reason: errorMessage(e),
      fromZip: file.fromZip,
      sortOrder,
    });
  }

  const hash = sha256(file.data);
  const db = getDb();

  // Already in this batch?
  const [existingItem] = await db
    .select()
    .from(importBatchItems)
    .where(and(eq(importBatchItems.batchId, batch.id), eq(importBatchItems.sha256, hash)))
    .limit(1);
  if (existingItem) return { itemId: existingItem.id, duplicate: true };

  // Exact duplicate in org×product×market (library)
  const [dup] = await db
    .select({ documentId: documents.id, title: documents.title })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(
      and(
        eq(documentVersions.sha256, hash),
        eq(documents.organizationId, actor.organizationId),
        eq(documents.productId, batch.productId),
        overlapsAudience(documents, batch),
        isNull(documents.archivedAt),
      ),
    )
    .limit(1);

  if (dup) {
    const [item] = await db
      .insert(importBatchItems)
      .values({
        batchId: batch.id,
        originalFilename: filename,
        relativePath: file.relativePath ?? filename,
        mimeType: FORMAT_MIME[format],
        sizeBytes: file.data.length,
        sha256: hash,
        stage: "duplicate_exact",
        statusDetail: `Duplicado exacto de «${dup.title}». No se reprocesa.`,
        duplicateOfDocumentId: dup.documentId,
        fromZip: !!file.fromZip,
        sortOrder,
      })
      .returning();
    return { itemId: item!.id, duplicate: true };
  }

  const documentId = randomUUID();
  const storageKey = `${actor.organizationId}/${documentId}/v1-${randomUUID()}.${format}`;
  const storage = getStorage();
  await storage.put(storageKey, file.data, FORMAT_MIME[format]);

  try {
    return await db.transaction(async (tx) => {
      const title =
        (file.relativePath ?? filename).replace(/\.[^.]+$/, "").slice(0, 200) || filename;
      await tx.insert(documents).values({
        id: documentId,
        organizationId: actor.organizationId,
        productId: batch.productId,
        marketId: batch.marketId,
        // Documents of a batch inherit its audience (base or countries).
        scope: batch.scope,
        audienceMarketIds: batch.audienceMarketIds,
        title,
        documentType: "other",
        confidentiality: batch.defaultConfidentiality as "public" | "internal" | "confidential",
        description: `Importado en lote ${batch.title}`,
        createdById: actor.userId,
      });
      const [version] = await tx
        .insert(documentVersions)
        .values({
          documentId,
          versionNumber: 1,
          storageKey,
          originalFilename: filename,
          mimeType: FORMAT_MIME[format],
          sizeBytes: file.data.length,
          sha256: hash,
          uploadedById: actor.userId,
          status: "uploaded",
        })
        .returning();
      await tx.update(documents).set({ currentVersionId: version!.id }).where(eq(documents.id, documentId));

      const [item] = await tx
        .insert(importBatchItems)
        .values({
          batchId: batch.id,
          originalFilename: filename,
          relativePath: file.relativePath ?? filename,
          mimeType: FORMAT_MIME[format],
          sizeBytes: file.data.length,
          sha256: hash,
          stage: "uploaded",
          documentId,
          documentVersionId: version!.id,
          fromZip: !!file.fromZip,
          sortOrder,
          metadataOverrides: {},
        })
        .returning();

      return { itemId: item!.id, duplicate: false };
    });
  } catch (e) {
    await storage.delete(storageKey).catch(() => undefined);
    throw e;
  }
}

export async function addFilesToBatch(
  actor: Actor,
  batchId: string,
  files: { filename: string; data: Buffer }[],
  meta: Meta = {},
) {
  requirePermission(actor, "documents:upload");
  const batch = await getBatchOrThrow(actor, batchId, "write");
  if (!["draft", "uploading"].includes(batch.status)) {
    throw new DomainError("INVALID_STATE", "El lote ya no acepta archivos nuevos");
  }

  const env = getEnv();
  const db = getDb();
  await db.update(importBatches).set({ status: "uploading", updatedAt: new Date() }).where(eq(importBatches.id, batchId));

  const [{ value: currentCount }] = await db
    .select({ value: count() })
    .from(importBatchItems)
    .where(eq(importBatchItems.batchId, batchId));

  let sortOrder = Number(currentCount ?? 0);
  const results: {
    filename: string;
    ok: boolean;
    duplicate?: boolean;
    needsAttention?: boolean;
    error?: string;
    itemId?: string;
  }[] = [];

  for (const file of files) {
    try {
      const lower = file.filename.toLowerCase();
      if (lower.endsWith(".zip")) {
        if (file.data.length > env.IMPORT_BATCH_MAX_ZIP_MB * 1024 * 1024) {
          throw new DomainError(
            "VALIDATION",
            `El ZIP supera el máximo configurado (${env.IMPORT_BATCH_MAX_ZIP_MB} MB)`,
          );
        }
        const { files: expanded, skipped } = await expandZipSafeDetailed(file.data);
        if (sortOrder + expanded.length + skipped.length > env.IMPORT_BATCH_MAX_FILES) {
          throw new DomainError(
            "VALIDATION",
            `El lote superaría el máximo de ${env.IMPORT_BATCH_MAX_FILES} archivos`,
          );
        }
        for (const entry of expanded) {
          const r = await addOneFile(actor, batch, { ...entry, fromZip: true }, sortOrder++);
          results.push({
            filename: entry.relativePath,
            ok: true,
            duplicate: r.duplicate,
            needsAttention: r.needsAttention,
            itemId: r.itemId,
          });
        }
        for (const skip of skipped) {
          const name = skip.relativePath.split("/").pop() || skip.relativePath;
          const r = await insertNeedsAttentionItem(batch.id, {
            filename: sanitizeFilename(name),
            relativePath: skip.relativePath,
            sizeBytes: skip.sizeBytes,
            reason: skip.reason,
            fromZip: true,
            sortOrder: sortOrder++,
          });
          results.push({
            filename: skip.relativePath,
            ok: true,
            needsAttention: true,
            itemId: r.itemId,
            error: skip.reason,
          });
        }
        continue;
      }

      if (sortOrder + 1 > env.IMPORT_BATCH_MAX_FILES) {
        throw new DomainError("VALIDATION", `Máximo ${env.IMPORT_BATCH_MAX_FILES} archivos por lote`);
      }
      const r = await addOneFile(actor, batch, file, sortOrder++);
      results.push({
        filename: file.filename,
        ok: true,
        duplicate: r.duplicate,
        needsAttention: r.needsAttention,
        itemId: r.itemId,
      });
    } catch (e) {
      results.push({ filename: file.filename, ok: false, error: errorMessage(e) });
    }
  }

  await refreshBatchCounts(batchId);
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "import_batch.files_added",
    entityType: "import_batch",
    entityId: batchId,
    marketId: batch.marketId,
    metadata: { results: results.length, ok: results.filter((r) => r.ok).length },
    ipAddress: meta.ipAddress ?? null,
  });

  return { results };
}

/**
 * Register files already uploaded to Storage (signed/chunked path).
 * Does not run AI — only expands ZIP safely and creates batch items.
 */
export async function addUploadedBufferToBatch(
  actor: Actor,
  batchId: string,
  file: { filename: string; data: Buffer },
  meta: Meta = {},
) {
  return addFilesToBatch(actor, batchId, [file], meta);
}

/**
 * Replace a needs_attention / failed item with a new file, or re-queue processing
 * when a document version already exists — without re-uploading the whole batch.
 */
export async function retryBatchItem(
  actor: Actor,
  itemId: string,
  file: { filename: string; data: Buffer } | null,
  meta: Meta = {},
) {
  requirePermission(actor, "documents:upload");
  const db = getDb();
  const [item] = await db.select().from(importBatchItems).where(eq(importBatchItems.id, itemId)).limit(1);
  if (!item) throw new DomainError("NOT_FOUND", "Ítem no encontrado");
  const batch = await getBatchOrThrow(actor, item.batchId, "write");
  if (
    !["draft", "uploading", "ready_for_consolidation", "failed", "pending_review", "processing"].includes(
      batch.status,
    )
  ) {
    throw new DomainError("INVALID_STATE", "No se puede reintentar en el estado actual del lote");
  }
  if (!["needs_attention", "failed"].includes(item.stage)) {
    throw new DomainError("INVALID_STATE", "Solo se reintentan ítems en needs_attention o failed");
  }
  if (item.documentVersionId) {
    await db
      .update(importBatchItems)
      .set({ stage: "validating", statusDetail: "Reintento de procesamiento", updatedAt: new Date() })
      .where(eq(importBatchItems.id, itemId));
    await enqueueJob(db, {
      organizationId: actor.organizationId,
      kind: "document_ingestion",
      documentVersionId: item.documentVersionId,
      createdById: actor.userId,
    });
    kickJobs();
    await recordAudit(db, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "import_batch.item_requeued",
      entityType: "import_batch_item",
      entityId: itemId,
      marketId: batch.marketId,
      ipAddress: meta.ipAddress ?? null,
    });
    return getImportBatchDetail(actor, batch.id);
  }

  if (!file || file.data.length === 0) {
    throw new DomainError("VALIDATION", "Adjuntá un archivo para reemplazar este ítem");
  }

  const sortOrder = item.sortOrder;
  await db.delete(importBatchItems).where(eq(importBatchItems.id, itemId));
  if (batch.status === "processing") {
    await db
      .update(importBatches)
      .set({ status: "uploading", updatedAt: new Date() })
      .where(eq(importBatches.id, batch.id));
  }
  const added = await addFilesToBatch(actor, batch.id, [file], meta);
  if (added.results[0]?.itemId) {
    await db
      .update(importBatchItems)
      .set({ sortOrder, updatedAt: new Date() })
      .where(eq(importBatchItems.id, added.results[0].itemId));
  }
  await refreshBatchCounts(batch.id);
  return getImportBatchDetail(actor, batch.id);
}

export async function refreshBatchCounts(batchId: string) {
  const db = getDb();
  const items = await db.select({ stage: importBatchItems.stage }).from(importBatchItems).where(eq(importBatchItems.batchId, batchId));
  const itemCount = items.length;
  const duplicateCount = items.filter((i) => i.stage === "duplicate_exact").length;
  const failedCount = items.filter((i) => i.stage === "failed").length;
  const needsAttentionCount = items.filter((i) => i.stage === "needs_attention").length;
  const completedCount = items.filter((i) =>
    ["completed", "pending_review", "ready_for_consolidation", "duplicate_exact"].includes(i.stage),
  ).length;
  await db
    .update(importBatches)
    .set({
      itemCount,
      duplicateCount,
      failedCount,
      needsAttentionCount,
      completedCount,
      updatedAt: new Date(),
    })
    .where(eq(importBatches.id, batchId));
}

export async function updateBatchItemMetadata(
  actor: Actor,
  itemId: string,
  overrides: { title?: string; documentType?: string; confidentiality?: string },
) {
  requirePermission(actor, "documents:upload");
  const db = getDb();
  const [item] = await db.select().from(importBatchItems).where(eq(importBatchItems.id, itemId)).limit(1);
  if (!item) throw new DomainError("NOT_FOUND", "Ítem no encontrado");
  const batch = await getBatchOrThrow(actor, item.batchId, "write");
  if (!["draft", "uploading", "queued"].includes(batch.status)) {
    throw new DomainError("INVALID_STATE", "No se pueden editar metadatos en este estado");
  }

  await db
    .update(importBatchItems)
    .set({
      metadataOverrides: { ...(item.metadataOverrides ?? {}), ...overrides },
      updatedAt: new Date(),
    })
    .where(eq(importBatchItems.id, itemId));

  if (item.documentId && (overrides.title || overrides.documentType || overrides.confidentiality)) {
    await db
      .update(documents)
      .set({
        ...(overrides.title ? { title: overrides.title } : {}),
        ...(overrides.documentType ? { documentType: overrides.documentType as never } : {}),
        ...(overrides.confidentiality
          ? { confidentiality: overrides.confidentiality as "public" | "internal" | "confidential" }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(documents.id, item.documentId));
  }
  return getImportBatchDetail(actor, batch.id);
}

/**
 * Confirm and start async processing for all non-duplicate items.
 */
export async function startImportBatch(
  actor: Actor,
  batchId: string,
  opts: { confirmAiCost?: boolean } = {},
  meta: Meta = {},
) {
  requirePermission(actor, "documents:upload");
  const batch = await getBatchOrThrow(actor, batchId, "write");
  if (!["draft", "uploading"].includes(batch.status)) {
    throw new DomainError("INVALID_STATE", "El lote no está listo para iniciar");
  }

  const db = getDb();
  const items = await db
    .select()
    .from(importBatchItems)
    .where(and(eq(importBatchItems.batchId, batchId), eq(importBatchItems.stage, "uploaded")));

  if (items.length === 0 && batch.itemCount === 0) {
    throw new DomainError("VALIDATION", "El lote no tiene documentos");
  }

  // Plan mode: the product's monthly AI cap is checked before spending anything.
  if (await isPlanMode(db, batch.productId)) {
    const { planBudget } = await import("@/modules/plan/cost");
    const budget = await planBudget(batch.productId, items.length);
    if (budget.over) {
      throw new DomainError(
        "VALIDATION",
        `Se alcanzó el tope mensual de IA de este producto (USD ${budget.spentThisMonthUsd.toFixed(2)} de ${budget.monthlyCapUsd?.toFixed(2)}). Subí el tope o esperá al mes próximo.`,
        { monthlyCapReached: true },
      );
    }
  }

  // Rough cost estimate: ~4k tokens in + 1k out per doc for classify+extract
  const estDocs = items.length;
  const env = getEnv();
  const estimated =
    estDocs *
    ((4000 * env.AI_COST_USD_PER_1M_INPUT + 1000 * env.AI_COST_USD_PER_1M_OUTPUT) / 1_000_000);

  if (estimated > 1 && !opts.confirmAiCost && !batch.aiProcessingConfirmed) {
    throw new DomainError(
      "VALIDATION",
      `Esta operación puede costar ~USD ${estimated.toFixed(2)} en IA. Confirmá para continuar.`,
      { estimatedAiCostUsd: estimated, requiresConfirmation: true },
    );
  }

  await db
    .update(importBatches)
    .set({
      status: "processing",
      aiProcessingConfirmed: true,
      estimatedAiCostUsd: estimated,
      startedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(importBatches.id, batchId));

  for (const item of items) {
    if (!item.documentVersionId) continue;
    await db
      .update(importBatchItems)
      .set({ stage: "validating", updatedAt: new Date() })
      .where(eq(importBatchItems.id, item.id));
    await enqueueJob(db, {
      organizationId: actor.organizationId,
      kind: "document_ingestion",
      documentVersionId: item.documentVersionId,
      createdById: actor.userId,
    });
  }

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "import_batch.started",
    entityType: "import_batch",
    entityId: batchId,
    marketId: batch.marketId,
    metadata: { items: items.length, estimatedAiCostUsd: estimated },
    ipAddress: meta.ipAddress ?? null,
  });

  kickJobs();
  return getImportBatchDetail(actor, batchId);
}

export async function cancelImportBatch(actor: Actor, batchId: string, meta: Meta = {}) {
  requirePermission(actor, "documents:upload");
  const batch = await getBatchOrThrow(actor, batchId, "write");
  const db = getDb();
  await db
    .update(importBatches)
    .set({ status: "cancelled", finishedAt: new Date(), updatedAt: new Date() })
    .where(eq(importBatches.id, batchId));
  await db
    .update(importBatchItems)
    .set({ stage: "cancelled", updatedAt: new Date() })
    .where(
      and(
        eq(importBatchItems.batchId, batchId),
        inArray(importBatchItems.stage, ["uploaded", "validating", "classifying", "extracting", "analyzing"]),
      ),
    );
  // Cancel queued jobs for versions in this batch
  const versions = await db
    .select({ documentVersionId: importBatchItems.documentVersionId })
    .from(importBatchItems)
    .where(eq(importBatchItems.batchId, batchId));
  const ids = versions.map((v) => v.documentVersionId).filter(Boolean) as string[];
  if (ids.length) {
    const { processingJobs } = await import("@/db/schema");
    await db.execute(sql`
      UPDATE processing_jobs SET status = 'cancelled', finished_at = now(), updated_at = now()
      WHERE document_version_id IN (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
      AND status = 'queued'
    `);
    void processingJobs;
  }
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "import_batch.cancelled",
    entityType: "import_batch",
    entityId: batchId,
    marketId: batch.marketId,
    ipAddress: meta.ipAddress ?? null,
  });
  return getImportBatchDetail(actor, batchId);
}

/** Called from ingestion worker to sync item stage. */
export async function syncBatchItemFromVersion(
  documentVersionId: string,
  stage: typeof importBatchItems.$inferSelect.stage,
  detail?: string | null,
) {
  const db = getDb();
  const items = await db
    .select()
    .from(importBatchItems)
    .where(eq(importBatchItems.documentVersionId, documentVersionId));
  for (const item of items) {
    await db
      .update(importBatchItems)
      .set({ stage, statusDetail: detail ?? item.statusDetail, updatedAt: new Date() })
      .where(eq(importBatchItems.id, item.id));
    await refreshBatchCounts(item.batchId);
    await maybeAdvanceBatch(item.batchId);
  }
}

async function maybeAdvanceBatch(batchId: string) {
  const db = getDb();
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || batch.status === "cancelled" || batch.status === "completed") return;

  const items = await db.select().from(importBatchItems).where(eq(importBatchItems.batchId, batchId));
  const active = items.filter((i) => !["duplicate_exact", "cancelled"].includes(i.stage));
  if (active.length === 0) return;

  const terminal = new Set([
    "completed",
    "pending_review",
    "ready_for_consolidation",
    "failed",
    "needs_attention",
  ]);
  if (active.every((i) => terminal.has(i.stage))) {
    const allFailed = active.every((i) => i.stage === "failed");
    await db
      .update(importBatches)
      .set({
        status: allFailed ? "failed" : "ready_for_consolidation",
        finishedAt: allFailed ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(importBatches.id, batchId));
    // Plan mode: the batch is integrated into the product's knowledge automatically (no card review).
    if (!allFailed) {
      const { enqueuePlanIntegration } = await import("@/modules/plan/integrate");
      const r = await enqueuePlanIntegration(batchId);
      if (r.queued) {
        const { kickJobs } = await import("@/modules/processing/runner");
        void kickJobs();
      }
    }
  }
}

/**
 * Cards of a batch, for «Revisar fichas» with the batch selected: the ones proposed from its
 * documents and the consolidated cards that incorporated them. Same access rules as the batch.
 */
export async function listBatchCardIds(actor: Actor, batchId: string) {
  requirePermission(actor, "documents:read");
  if (!/^[0-9a-f-]{36}$/i.test(batchId)) throw new DomainError("NOT_FOUND", "Lote no encontrado");
  const batch = await getBatchOrThrow(actor, batchId, "read");
  const rows = await getDb()
    .select({ id: knowledgeCards.id, supersededBy: knowledgeCards.supersededByCardId })
    .from(knowledgeCards)
    .innerJoin(importBatchItems, eq(importBatchItems.documentVersionId, knowledgeCards.originDocumentVersionId))
    .where(and(eq(importBatchItems.batchId, batch.id), eq(knowledgeCards.organizationId, actor.organizationId)));
  const ids = new Set<string>();
  for (const r of rows) {
    ids.add(r.id);
    if (r.supersededBy) ids.add(r.supersededBy);
  }
  return { batch: { id: batch.id, title: batch.title, productId: batch.productId, marketId: batch.marketId }, cardIds: ids };
}

/** What needs the manager's attention in a product × market: batches with errors and open conflicts. */
export async function knowledgeAttention(actor: Actor, scope: { productId: string; marketId: string }) {
  requirePermission(actor, "documents:read");
  requireMarketAccess(actor, scope.marketId);
  const db = getDb();
  const [batches, conflicts] = await Promise.all([
    db
      .select({
        id: importBatches.id,
        title: importBatches.title,
        status: importBatches.status,
        failedCount: importBatches.failedCount,
        needsAttentionCount: importBatches.needsAttentionCount,
      })
      .from(importBatches)
      .where(
        and(
          eq(importBatches.organizationId, actor.organizationId),
          eq(importBatches.productId, scope.productId),
          visibleIn(importBatches, scope.marketId),
          sql`(${importBatches.status} = 'failed' or ${importBatches.failedCount} > 0 or ${importBatches.needsAttentionCount} > 0)`,
          sql`${importBatches.status} <> 'cancelled'`,
        ),
      )
      .orderBy(desc(importBatches.updatedAt), asc(importBatches.id))
      .limit(10),
    db
      .select({ batchId: knowledgeConflicts.batchId, n: count() })
      .from(knowledgeConflicts)
      .where(
        and(
          eq(knowledgeConflicts.organizationId, actor.organizationId),
          eq(knowledgeConflicts.productId, scope.productId),
          eq(knowledgeConflicts.marketId, scope.marketId),
          eq(knowledgeConflicts.status, "open"),
        ),
      )
      .groupBy(knowledgeConflicts.batchId),
  ]);
  const titles = conflicts.some((c) => c.batchId)
    ? await db
        .select({ id: importBatches.id, title: importBatches.title })
        .from(importBatches)
        .where(inArray(importBatches.id, conflicts.map((c) => c.batchId).filter((x): x is string => !!x)))
    : [];
  return {
    batches,
    conflicts: conflicts.map((c) => ({ batchId: c.batchId, title: titles.find((t) => t.id === c.batchId)?.title ?? null, count: Number(c.n) })),
  };
}
