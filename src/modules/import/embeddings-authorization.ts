/**
 * Explicit, purpose-scoped authorization to send card text derived from
 * CONFIDENTIAL documents of a batch to the external embedding provider.
 *
 * It is separate from the batch extraction authorization (different purpose)
 * and is stored as an immutable audit event — no schema change. One grant
 * covers both semantic consolidation candidates and the coach's vector index
 * for cards of that batch.
 */
import { and, asc, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { type DbExecutor, getDb } from "@/db/client";
import {
  auditLogs,
  cardEvidence,
  documentChunks,
  documentVersions,
  documents,
  importBatchItems,
  importBatches,
  knowledgeCardVersions,
  knowledgeCards,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { requireAudienceWrite } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requirePermission } from "@/modules/auth/permissions";

export const EMBEDDINGS_AUTH_ACTION = "import_batch.ai_embeddings_authorized";
export const EMBEDDINGS_REVOKE_ACTION = "import_batch.ai_embeddings_revoked";

export type EmbeddingsAuthorization = {
  authorizedAt: Date;
  actorId: string | null;
  provider: string;
  model: string;
  purpose: string;
  scope: string;
  /** Spending cap for embeddings under this grant (USD). Null = only the batch budget applies. */
  maxCostUsd: number | null;
  confirmedBy: string | null;
};

const grantSchema = z.object({
  purpose: z.string().trim().min(20, "Describí el propósito (mín. 20 caracteres)").max(1000),
  scope: z.string().trim().min(10, "Describí el alcance (mín. 10 caracteres)").max(1000),
  confirm: z.literal(true, { error: "Confirmá explícitamente el envío al proveedor externo" }),
  maxCostUsd: z.number().positive().max(100).optional(),
  /** Who confirmed the authorization outside the app (e.g. the client), for the audit trail. */
  confirmedBy: z.string().trim().max(300).optional(),
});

export type AiPurpose = "embeddings" | "consolidation_validation";

export const PURPOSE_ACTIONS: Record<AiPurpose, { grant: string; revoke: string; label: string }> = {
  embeddings: { grant: EMBEDDINGS_AUTH_ACTION, revoke: EMBEDDINGS_REVOKE_ACTION, label: "embeddings" },
  consolidation_validation: {
    grant: "import_batch.ai_consolidation_validation_authorized",
    revoke: "import_batch.ai_consolidation_validation_revoked",
    label: "validación IA de consolidaciones",
  },
};

/** Latest grant for a batch and purpose, unless revoked afterwards. */
export async function getBatchAiPurposeAuthorization(
  db: DbExecutor,
  batchId: string,
  purpose: AiPurpose,
): Promise<EmbeddingsAuthorization | null> {
  const a = PURPOSE_ACTIONS[purpose];
  const [last] = await db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.entityType, "import_batch"),
        eq(auditLogs.entityId, batchId),
        inArray(auditLogs.action, [a.grant, a.revoke]),
      ),
    )
    .orderBy(desc(auditLogs.createdAt), asc(auditLogs.id))
    .limit(1);
  if (!last || last.action !== a.grant) return null;
  const m = (last.metadata ?? {}) as Record<string, string>;
  return {
    authorizedAt: last.createdAt,
    actorId: last.actorId,
    provider: m.provider ?? "openai",
    model: m.model ?? getEnv().AI_EMBEDDING_MODEL,
    purpose: m.purpose ?? "",
    scope: m.scope ?? "",
    maxCostUsd: m.maxCostUsd != null ? Number(m.maxCostUsd) : null,
    confirmedBy: m.confirmedBy ?? null,
  };
}

export async function getBatchEmbeddingsAuthorization(db: DbExecutor, batchId: string) {
  return getBatchAiPurposeAuthorization(db, batchId, "embeddings");
}

export async function authorizeBatchAiPurpose(
  actor: Actor,
  batchId: string,
  purposeKind: AiPurpose,
  raw: z.input<typeof grantSchema>,
  meta: { ipAddress?: string | null } = {},
) {
  requirePermission(actor, "documents:reprocess");
  const input = grantSchema.parse(raw);
  const db = getDb();
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || batch.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Lote no encontrado");
  await requireAudienceWrite(actor, batch);
  const env = getEnv();
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: PURPOSE_ACTIONS[purposeKind].grant,
    entityType: "import_batch",
    entityId: batchId,
    marketId: batch.marketId,
    metadata: {
      provider: purposeKind === "embeddings" ? env.AI_EMBEDDING_PROVIDER : env.AI_CHAT_PROVIDER,
      model: purposeKind === "embeddings" ? env.AI_EMBEDDING_MODEL : env.AI_CHAT_MODEL,
      purpose: input.purpose,
      scope: input.scope,
      maxCostUsd: input.maxCostUsd ?? null,
      confirmedBy: input.confirmedBy ?? null,
      globalFlagChanged: false,
      data: "Texto de fichas (título, concepto, explicaciones, puntos clave, limitaciones) derivadas de documentos del lote",
    },
    ipAddress: meta.ipAddress ?? null,
  });
  return getBatchAiPurposeAuthorization(db, batchId, purposeKind);
}

export async function authorizeBatchEmbeddings(
  actor: Actor,
  batchId: string,
  raw: z.input<typeof grantSchema>,
  meta: { ipAddress?: string | null } = {},
) {
  return authorizeBatchAiPurpose(actor, batchId, "embeddings", raw, meta);
}

/** True when the batch has confidential documents and the legacy global flag is off. */
export async function batchRequiresConfidentialGrant(db: DbExecutor, batchId: string): Promise<boolean> {
  if (getEnv().AI_CONFIDENTIAL_PROCESSING_APPROVED) return false;
  const [row] = await db
    .select({ id: documents.id })
    .from(importBatchItems)
    .innerJoin(documents, eq(documents.id, importBatchItems.documentId))
    .where(and(eq(importBatchItems.batchId, batchId), eq(documents.confidentiality, "confidential")))
    .limit(1);
  return !!row;
}

/** Audited increase of the batch AI budget (never decreases spend already recorded). */
export async function setBatchAiBudget(
  actor: Actor,
  batchId: string,
  input: { budgetUsd: number; reason: string },
  meta: { ipAddress?: string | null } = {},
) {
  requirePermission(actor, "documents:reprocess");
  if (!(input.budgetUsd > 0) || input.reason.trim().length < 10) {
    throw new DomainError("VALIDATION", "Indicá un presupuesto válido y el motivo (mín. 10 caracteres)");
  }
  const db = getDb();
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || batch.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Lote no encontrado");
  await requireAudienceWrite(actor, batch);
  await db.update(importBatches).set({ aiBudgetUsd: input.budgetUsd, updatedAt: new Date() }).where(eq(importBatches.id, batchId));
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "import_batch.ai_budget_changed",
    entityType: "import_batch",
    entityId: batchId,
    marketId: batch.marketId,
    metadata: { from: batch.aiBudgetUsd, to: input.budgetUsd, reason: input.reason.trim() },
    ipAddress: meta.ipAddress ?? null,
  });
}

export async function revokeBatchEmbeddings(actor: Actor, batchId: string, meta: { ipAddress?: string | null } = {}) {
  requirePermission(actor, "documents:reprocess");
  const db = getDb();
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || batch.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Lote no encontrado");
  await requireAudienceWrite(actor, batch);
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: EMBEDDINGS_REVOKE_ACTION,
    entityType: "import_batch",
    entityId: batchId,
    marketId: batch.marketId,
    metadata: {},
    ipAddress: meta.ipAddress ?? null,
  });
}

/**
 * May this card version's text be sent to the external embedding provider?
 * Looks at EVERY source document of the card — its origin document AND the
 * documents behind its evidence — because consolidated cards have no origin
 * document. Each confidential document must belong to a batch with an
 * embeddings grant (or the legacy global flag must be on).
 */
export async function canEmbedCardVersion(
  db: DbExecutor,
  cardVersionId: string,
): Promise<{ allowed: boolean; reason: string }> {
  const [v] = await db
    .select({ cardId: knowledgeCardVersions.cardId, origin: knowledgeCards.originDocumentVersionId })
    .from(knowledgeCardVersions)
    .innerJoin(knowledgeCards, eq(knowledgeCards.id, knowledgeCardVersions.cardId))
    .where(eq(knowledgeCardVersions.id, cardVersionId))
    .limit(1);
  if (!v) return { allowed: false, reason: "version_not_found" };

  const evidenceDocVersions = await db
    .select({ id: documentChunks.documentVersionId })
    .from(cardEvidence)
    .innerJoin(documentChunks, eq(documentChunks.id, cardEvidence.chunkId))
    .where(and(eq(cardEvidence.cardVersionId, cardVersionId), isNotNull(cardEvidence.chunkId)));
  const docVersionIds = [...new Set([v.origin, ...evidenceDocVersions.map((e) => e.id)].filter(Boolean) as string[])];
  if (docVersionIds.length === 0) return { allowed: true, reason: "no_source_documents" };

  const confidential = await db
    .select({ versionId: documentVersions.id })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(and(inArray(documentVersions.id, docVersionIds), eq(documents.confidentiality, "confidential")));
  if (confidential.length === 0) return { allowed: true, reason: "not_confidential" };
  if (getEnv().AI_CONFIDENTIAL_PROCESSING_APPROVED) return { allowed: true, reason: "global_env_flag" };

  const items = await db
    .select({ batchId: importBatchItems.batchId, versionId: importBatchItems.documentVersionId })
    .from(importBatchItems)
    .where(inArray(importBatchItems.documentVersionId, confidential.map((c) => c.versionId)));
  const grants = new Map<string, boolean>();
  for (const batchId of new Set(items.map((i) => i.batchId))) {
    grants.set(batchId, !!(await getBatchEmbeddingsAuthorization(db, batchId)));
  }
  const uncovered = confidential.filter(
    (c) => !items.some((i) => i.versionId === c.versionId && grants.get(i.batchId)),
  );
  return uncovered.length === 0
    ? { allowed: true, reason: "batch_embeddings_authorized" }
    : { allowed: false, reason: `confidential_not_authorized:${uncovered.length}` };
}
