import { createHash, randomUUID } from "node:crypto";
import { type AudienceFilter } from "@/lib/audience";
import { and, asc, count, desc, eq, inArray, isNull, max } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  bibliographicReferences,
  documentChunks,
  documentConfidentiality,
  documentType,
  documentVersions,
  documents,
  knowledgeCardVersions,
  knowledgeCards,
  processingJobs,
  productMarkets,
  products,
  users,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { DomainError, errorMessage } from "@/lib/errors";
import { audienceFilter, requireAudienceAccess, requireAudienceWrite, visibleIn } from "@/modules/catalog/audience";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requireOrganization, requirePermission } from "@/modules/auth/permissions";
import { enqueueJob, hasActiveJob } from "@/modules/processing/jobs";
import { getStorage } from "@/modules/storage";
import { FORMAT_MIME, detectFormat } from "./parsers";

export const DOCUMENT_TYPES = documentType.enumValues;
export const CONFIDENTIALITY_LEVELS = documentConfidentiality.enumValues;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const uploadMetadataSchema = z.object({
  productId: z.uuid("Producto inválido"),
  marketId: z.uuid("Mercado inválido"),
  title: z.string().trim().min(3, "El título debe tener al menos 3 caracteres").max(300),
  documentType: z.enum(DOCUMENT_TYPES),
  confidentiality: z.enum(CONFIDENTIALITY_LEVELS, { error: "Indica la confidencialidad del documento" }),
  description: z.string().trim().max(2000).optional().transform((v) => v || undefined),
});
export type UploadMetadata = z.input<typeof uploadMetadataSchema>;

export interface UploadFile {
  filename: string;
  data: Buffer;
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "archivo";
  return base.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 200) || "archivo";
}

function validateFile(file: UploadFile) {
  const maxBytes = getEnv().MAX_UPLOAD_MB * 1024 * 1024;
  if (file.data.length === 0) throw new DomainError("VALIDATION", "El archivo está vacío");
  if (file.data.length > maxBytes) {
    throw new DomainError("VALIDATION", `El archivo supera el máximo permitido (${getEnv().MAX_UPLOAD_MB} MB)`);
  }
  const filename = sanitizeFilename(file.filename);
  const format = detectFormat(file.data, filename);
  return { filename, format, mimeType: FORMAT_MIME[format], hash: sha256(file.data) };
}

/** Same file already uploaded for this organization + product + market? */
async function findDuplicate(organizationId: string, productId: string, marketId: string, hash: string) {
  const [dup] = await getDb()
    .select({ documentId: documents.id, title: documents.title, versionNumber: documentVersions.versionNumber })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(
      and(
        eq(documentVersions.sha256, hash),
        eq(documents.organizationId, organizationId),
        eq(documents.productId, productId),
        visibleIn(documents, marketId),
        isNull(documents.archivedAt),
      ),
    )
    .limit(1);
  return dup;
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

/**
 * Upload a new document. Stores the original first, then records metadata,
 * version and an ingestion job in one transaction. If the transaction fails
 * the stored file is removed so no orphan originals remain.
 */
export async function uploadDocument(
  actor: Actor,
  metadata: UploadMetadata,
  file: UploadFile,
  meta: { ipAddress?: string | null } = {},
) {
  requirePermission(actor, "documents:upload");
  const input = uploadMetadataSchema.parse(metadata);
  requireMarketAccess(actor, input.marketId);
  await assertProductInMarket(input.productId, input.marketId, actor.organizationId);

  const f = validateFile(file);
  const dup = await findDuplicate(actor.organizationId, input.productId, input.marketId, f.hash);
  if (dup) {
    throw new DomainError(
      "CONFLICT",
      `Este archivo ya fue cargado como "${dup.title}" (versión ${dup.versionNumber}).`,
      { documentId: dup.documentId },
    );
  }

  const documentId = randomUUID();
  const storageKey = `${actor.organizationId}/${documentId}/v1-${randomUUID()}.${f.format}`;
  const storage = getStorage();
  await storage.put(storageKey, file.data, f.mimeType);

  try {
    return await getDb().transaction(async (tx) => {
      await tx.insert(documents).values({
        id: documentId,
        organizationId: actor.organizationId,
        productId: input.productId,
        marketId: input.marketId,
        title: input.title,
        documentType: input.documentType,
        confidentiality: input.confidentiality,
        description: input.description ?? null,
        createdById: actor.userId,
      });
      const [version] = await tx
        .insert(documentVersions)
        .values({
          documentId,
          versionNumber: 1,
          storageKey,
          originalFilename: f.filename,
          mimeType: f.mimeType,
          sizeBytes: file.data.length,
          sha256: f.hash,
          uploadedById: actor.userId,
        })
        .returning();
      await tx.update(documents).set({ currentVersionId: version!.id }).where(eq(documents.id, documentId));
      const job = await enqueueJob(tx, {
        organizationId: actor.organizationId,
        kind: "document_ingestion",
        documentVersionId: version!.id,
        createdById: actor.userId,
      });
      await recordAudit(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: "document.uploaded",
        entityType: "document",
        entityId: documentId,
        marketId: input.marketId,
        metadata: {
          versionId: version!.id,
          sha256: f.hash,
          sizeBytes: file.data.length,
          format: f.format,
          confidentiality: input.confidentiality,
        },
        ipAddress: meta.ipAddress ?? null,
      });
      return { documentId, versionId: version!.id, jobId: job.id };
    });
  } catch (e) {
    await storage.delete(storageKey).catch((cleanupError) => {
      console.error("[documents] no se pudo limpiar el archivo huérfano:", errorMessage(cleanupError));
    });
    throw e;
  }
}

/** Upload a new version of an existing document (e.g. an updated manual). */
export async function uploadNewVersion(
  actor: Actor,
  documentId: string,
  file: UploadFile,
  meta: { ipAddress?: string | null } = {},
) {
  requirePermission(actor, "documents:upload");
  const doc = await getDocumentForActor(actor, documentId, "write");
  if (doc.archivedAt) throw new DomainError("INVALID_STATE", "El documento está archivado");

  const f = validateFile(file);
  const dup = await findDuplicate(actor.organizationId, doc.productId, doc.marketId, f.hash);
  if (dup) {
    throw new DomainError("CONFLICT", `Este archivo ya fue cargado como "${dup.title}" (versión ${dup.versionNumber}).`, {
      documentId: dup.documentId,
    });
  }

  const storageKey = `${actor.organizationId}/${documentId}/v-${randomUUID()}.${f.format}`;
  const storage = getStorage();
  await storage.put(storageKey, file.data, f.mimeType);
  try {
    return await getDb().transaction(async (tx) => {
      const [{ value: last } = { value: 0 }] = await tx
        .select({ value: max(documentVersions.versionNumber) })
        .from(documentVersions)
        .where(eq(documentVersions.documentId, documentId));
      const [version] = await tx
        .insert(documentVersions)
        .values({
          documentId,
          versionNumber: (last ?? 0) + 1,
          storageKey,
          originalFilename: f.filename,
          mimeType: f.mimeType,
          sizeBytes: file.data.length,
          sha256: f.hash,
          uploadedById: actor.userId,
        })
        .returning();
      await tx.update(documents).set({ currentVersionId: version!.id }).where(eq(documents.id, documentId));
      const job = await enqueueJob(tx, {
        organizationId: actor.organizationId,
        kind: "document_ingestion",
        documentVersionId: version!.id,
        createdById: actor.userId,
      });
      await recordAudit(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: "document.version_uploaded",
        entityType: "document",
        entityId: documentId,
        marketId: doc.marketId,
        metadata: { versionId: version!.id, versionNumber: version!.versionNumber, sha256: f.hash },
        ipAddress: meta.ipAddress ?? null,
      });
      return { documentId, versionId: version!.id, jobId: job.id };
    });
  } catch (e) {
    await storage.delete(storageKey).catch(() => undefined);
    throw e;
  }
}

/** `mode`: "read" (visible in one of the actor's markets) or "write" (actor holds its whole audience). */
async function getDocumentForActor(actor: Actor, documentId: string, mode: "read" | "write") {
  const [doc] = await getDb().select().from(documents).where(eq(documents.id, documentId)).limit(1);
  if (!doc) throw new DomainError("NOT_FOUND", "Documento no encontrado");
  requireOrganization(actor, doc.organizationId);
  if (mode === "write") await requireAudienceWrite(actor, doc);
  else await requireAudienceAccess(actor, doc);
  return doc;
}

/** Re-queue ingestion for a version (failed, interrupted, or AI now configured). */
export async function reprocessVersion(actor: Actor, versionId: string, meta: { ipAddress?: string | null } = {}) {
  requirePermission(actor, "documents:reprocess");
  const db = getDb();
  const [version] = await db.select().from(documentVersions).where(eq(documentVersions.id, versionId)).limit(1);
  if (!version) throw new DomainError("NOT_FOUND", "Versión no encontrada");
  const doc = await getDocumentForActor(actor, version.documentId, "write");
  if (version.status === "processed") {
    throw new DomainError("INVALID_STATE", "Esta versión ya fue procesada completamente");
  }
  return db.transaction(async (tx) => {
    if (await hasActiveJob(tx, { documentVersionId: versionId })) {
      throw new DomainError("CONFLICT", "Ya hay un procesamiento en curso para esta versión");
    }
    await tx.update(documentVersions).set({ status: "uploaded", statusDetail: null }).where(eq(documentVersions.id, versionId));
    const job = await enqueueJob(tx, {
      organizationId: actor.organizationId,
      kind: "document_ingestion",
      documentVersionId: versionId,
      createdById: actor.userId,
    });
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "document.reprocess_requested",
      entityType: "document_version",
      entityId: versionId,
      marketId: doc.marketId,
      ipAddress: meta.ipAddress ?? null,
    });
    return { jobId: job.id };
  });
}

export async function listDocuments(actor: Actor, filters: { productId: string; marketId: string; audience?: AudienceFilter }) {
  requirePermission(actor, "documents:read");
  requireMarketAccess(actor, filters.marketId);
  const db = getDb();
  const rows = await db
    .select({ document: documents, version: documentVersions })
    .from(documents)
    .leftJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
    .where(
      and(
        eq(documents.organizationId, actor.organizationId),
        eq(documents.productId, filters.productId),
        audienceFilter(documents, actor, filters.marketId, filters.audience),
        isNull(documents.archivedAt),
      ),
    )
    .orderBy(desc(documents.createdAt), asc(documents.id));

  const versionIds = rows.map((r) => r.version?.id).filter((id): id is string => !!id);
  const cardCounts = versionIds.length
    ? await db
        .select({ versionId: knowledgeCards.originDocumentVersionId, n: count() })
        .from(knowledgeCards)
        .where(inArray(knowledgeCards.originDocumentVersionId, versionIds))
        .groupBy(knowledgeCards.originDocumentVersionId)
    : [];
  const jobs = versionIds.length
    ? await db
        .select()
        .from(processingJobs)
        .where(inArray(processingJobs.documentVersionId, versionIds))
        .orderBy(desc(processingJobs.createdAt), asc(processingJobs.id))
    : [];

  return rows.map((r) => ({
    ...r.document,
    currentVersion: r.version,
    proposedCards: cardCounts.find((c) => c.versionId === r.version?.id)?.n ?? 0,
    latestJob: jobs.find((j) => j.documentVersionId === r.version?.id) ?? null,
  }));
}

export async function getDocumentDetail(actor: Actor, documentId: string) {
  requirePermission(actor, "documents:read");
  const doc = await getDocumentForActor(actor, documentId, "read");
  const db = getDb();
  const versions = await db
    .select({ version: documentVersions, uploadedBy: users.name })
    .from(documentVersions)
    .innerJoin(users, eq(users.id, documentVersions.uploadedById))
    .where(eq(documentVersions.documentId, documentId))
    .orderBy(desc(documentVersions.versionNumber), asc(documentVersions.id));
  const versionIds = versions.map((v) => v.version.id);

  const [jobs, chunkCounts, cards, references] = await Promise.all([
    db.select().from(processingJobs).where(inArray(processingJobs.documentVersionId, versionIds)).orderBy(desc(processingJobs.createdAt), asc(processingJobs.id)),
    db
      .select({ versionId: documentChunks.documentVersionId, n: count() })
      .from(documentChunks)
      .where(inArray(documentChunks.documentVersionId, versionIds))
      .groupBy(documentChunks.documentVersionId),
    db
      .select({
        cardId: knowledgeCards.id,
        originVersionId: knowledgeCards.originDocumentVersionId,
        title: knowledgeCardVersions.title,
        status: knowledgeCardVersions.status,
      })
      .from(knowledgeCards)
      .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
      .where(inArray(knowledgeCards.originDocumentVersionId, versionIds)),
    db
      .select()
      .from(bibliographicReferences)
      .where(inArray(bibliographicReferences.documentVersionId, versionIds)),
  ]);

  return {
    document: doc,
    versions: versions.map((v) => ({
      ...v.version,
      uploadedBy: v.uploadedBy,
      chunkCount: chunkCounts.find((c) => c.versionId === v.version.id)?.n ?? 0,
      jobs: jobs.filter((j) => j.documentVersionId === v.version.id),
    })),
    cards,
    references,
  };
}

/** Fragments of a version, for provenance inspection. */
export async function getVersionChunks(actor: Actor, versionId: string) {
  requirePermission(actor, "documents:read");
  const db = getDb();
  const [version] = await db.select().from(documentVersions).where(eq(documentVersions.id, versionId)).limit(1);
  if (!version) throw new DomainError("NOT_FOUND", "Versión no encontrada");
  await getDocumentForActor(actor, version.documentId, "read");
  return db
    .select()
    .from(documentChunks)
    .where(eq(documentChunks.documentVersionId, versionId))
    .orderBy(documentChunks.chunkIndex, asc(documentChunks.id));
}
