import { and, asc, count, desc, eq, gt, ilike, inArray, isNull, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Tx } from "@/db/client";
import {
  approvalRecords,
  cardEmbeddings,
  cardEvidence,
  cardStatus,
  contentType,
  contentValidityPolicies,
  difficultyLevel,
  documentChunks,
  documentVersions,
  documents,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeCategories,
  processingJobs,
  usageClassification,
  users,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { getEmbeddingProvider } from "@/modules/ai/registry";
import { recordAudit } from "@/modules/audit/service";
import {
  type Actor,
  can,
  requireMarketAccess,
  requireOrganization,
  requirePermission,
} from "@/modules/auth/permissions";
import { enqueueJob } from "@/modules/processing/jobs";
import {
  type ContentType,
  type ValidityPolicy,
  DEFAULT_VALIDITY_POLICIES,
  computeExpiry,
  isInForce,
  validityLabel,
} from "./validity";
import {
  APPROVABLE_USAGE,
  assertCanApprove,
  assertCanAuthorizeCommercial,
  assertCanInvalidate,
  assertCanReject,
  assertCanRevalidate,
  assertCanSubmit,
  statusAfterNewVersion,
} from "./workflow";

export const CARD_STATUSES = cardStatus.enumValues;
export const USAGE_CLASSIFICATIONS = usageClassification.enumValues;
export const DIFFICULTIES = difficultyLevel.enumValues;
export const CONTENT_TYPES = contentType.enumValues;
export const VALIDITY_FILTERS = ["in_force", "expiring_soon", "expired", "invalidated"] as const;

type Meta = { ipAddress?: string | null };

// ─── Queries ──────────────────────────────────────────────────────────────

export const listFiltersSchema = z.object({
  productId: z.uuid(),
  marketId: z.uuid(),
  status: z.enum(CARD_STATUSES).optional(),
  categoryId: z.uuid().optional(),
  q: z.string().trim().max(200).optional(),
  validity: z.enum(VALIDITY_FILTERS).optional(),
});

/**
 * Managers/admins see every card by its current (working) version.
 * Representatives only ever see published (approved, in-force) versions.
 */
export async function listCards(actor: Actor, rawFilters: z.input<typeof listFiltersSchema>) {
  const filters = listFiltersSchema.parse(rawFilters);
  requireMarketAccess(actor, filters.marketId);
  const fullAccess = can(actor, "cards:read_all");
  if (!fullAccess) requirePermission(actor, "cards:read_published");

  const versionJoin = fullAccess ? knowledgeCards.currentVersionId : knowledgeCards.publishedVersionId;
  const conditions: SQL[] = [
    eq(knowledgeCards.organizationId, actor.organizationId),
    eq(knowledgeCards.productId, filters.productId),
    eq(knowledgeCards.marketId, filters.marketId),
  ];
  if (!fullAccess) {
    // Representatives: only approved, in-force (not expired, not invalidated) published versions.
    conditions.push(
      isNull(knowledgeCards.archivedAt),
      eq(knowledgeCardVersions.status, "approved"),
      isNull(knowledgeCardVersions.invalidatedAt),
      gt(knowledgeCardVersions.expiresAt, new Date()),
    );
  } else if (filters.status) {
    conditions.push(eq(knowledgeCardVersions.status, filters.status));
  }
  if (filters.categoryId) conditions.push(eq(knowledgeCardVersions.categoryId, filters.categoryId));
  if (filters.q) {
    const pattern = `%${filters.q.replace(/[%_\\]/g, "\\$&")}%`;
    conditions.push(or(ilike(knowledgeCardVersions.title, pattern), ilike(knowledgeCardVersions.mainConcept, pattern))!);
  }

  const rows = await getDb()
    .select({
      cardId: knowledgeCards.id,
      publishedVersionId: knowledgeCards.publishedVersionId,
      archivedAt: knowledgeCards.archivedAt,
      versionId: knowledgeCardVersions.id,
      versionNumber: knowledgeCardVersions.versionNumber,
      title: knowledgeCardVersions.title,
      mainConcept: knowledgeCardVersions.mainConcept,
      status: knowledgeCardVersions.status,
      origin: knowledgeCardVersions.origin,
      usageClassification: knowledgeCardVersions.usageClassification,
      difficulty: knowledgeCardVersions.difficulty,
      contentType: knowledgeCardVersions.contentType,
      expiresAt: knowledgeCardVersions.expiresAt,
      invalidatedAt: knowledgeCardVersions.invalidatedAt,
      category: knowledgeCategories.name,
      updatedAt: knowledgeCardVersions.updatedAt,
    })
    .from(knowledgeCards)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, versionJoin))
    .leftJoin(knowledgeCategories, eq(knowledgeCategories.id, knowledgeCardVersions.categoryId))
    .where(and(...conditions))
    .orderBy(desc(knowledgeCardVersions.updatedAt))
    .limit(500);
  const now = new Date();
  const withValidity = rows.map((r) => ({ ...r, validity: validityLabel(r, now) }));
  return filters.validity ? withValidity.filter((r) => r.validity === filters.validity) : withValidity;
}

export async function listCategories(actor: Actor) {
  return getDb()
    .select()
    .from(knowledgeCategories)
    .where(eq(knowledgeCategories.organizationId, actor.organizationId))
    .orderBy(asc(knowledgeCategories.name));
}

async function loadCardForActor(actor: Actor, cardId: string) {
  const [card] = await getDb().select().from(knowledgeCards).where(eq(knowledgeCards.id, cardId)).limit(1);
  if (!card) throw new DomainError("NOT_FOUND", "Ficha no encontrada");
  requireOrganization(actor, card.organizationId);
  requireMarketAccess(actor, card.marketId);
  return card;
}

async function evidenceFor(versionIds: string[]) {
  if (versionIds.length === 0) return [];
  return getDb()
    .select({
      id: cardEvidence.id,
      cardVersionId: cardEvidence.cardVersionId,
      kind: cardEvidence.kind,
      quote: cardEvidence.quote,
      locator: cardEvidence.locator,
      note: cardEvidence.note,
      chunkId: documentChunks.id,
      chunkContent: documentChunks.content,
      documentId: documents.id,
      documentTitle: documents.title,
      documentVersionNumber: documentVersions.versionNumber,
      originalFilename: documentVersions.originalFilename,
    })
    .from(cardEvidence)
    .leftJoin(documentChunks, eq(documentChunks.id, cardEvidence.chunkId))
    .leftJoin(documentVersions, eq(documentVersions.id, documentChunks.documentVersionId))
    .leftJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(inArray(cardEvidence.cardVersionId, versionIds));
}

export async function getCardDetail(actor: Actor, cardId: string) {
  const card = await loadCardForActor(actor, cardId);
  const fullAccess = can(actor, "cards:read_all");
  if (!fullAccess) {
    requirePermission(actor, "cards:read_published");
    if (!card.publishedVersionId || card.archivedAt) throw new DomainError("NOT_FOUND", "Ficha no encontrada");
  }
  const db = getDb();

  const author = users;
  const allVersions = await db
    .select({ version: knowledgeCardVersions, category: knowledgeCategories.name, authorName: author.name })
    .from(knowledgeCardVersions)
    .leftJoin(knowledgeCategories, eq(knowledgeCategories.id, knowledgeCardVersions.categoryId))
    .leftJoin(author, eq(author.id, knowledgeCardVersions.authorId))
    .where(eq(knowledgeCardVersions.cardId, cardId))
    .orderBy(desc(knowledgeCardVersions.versionNumber));
  const visible = fullAccess ? allVersions : allVersions.filter((v) => v.version.id === card.publishedVersionId);
  if (!fullAccess && (visible.length === 0 || !isInForce(visible[0]!.version))) {
    throw new DomainError("NOT_FOUND", "Ficha no encontrada");
  }

  const reviewerIds = [
    ...new Set(
      visible
        .flatMap((v) => [
          v.version.reviewerId,
          v.version.commercialAuthorizedById,
          v.version.lastRevalidatedById,
          v.version.invalidatedById,
        ])
        .filter((x): x is string => !!x),
    ),
  ];
  const people = reviewerIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, reviewerIds))
    : [];
  const nameOf = (id: string | null) => (id ? (people.find((p) => p.id === id)?.name ?? null) : null);

  const evidence = await evidenceFor(visible.map((v) => v.version.id));
  const history = fullAccess
    ? await db
        .select({ record: approvalRecords, actorName: users.name })
        .from(approvalRecords)
        .innerJoin(users, eq(users.id, approvalRecords.actorId))
        .where(inArray(approvalRecords.cardVersionId, allVersions.map((v) => v.version.id)))
        .orderBy(desc(approvalRecords.createdAt))
    : [];

  let index: { indexed: boolean; model: string | null; lastJob: typeof processingJobs.$inferSelect | null } | null = null;
  if (card.publishedVersionId) {
    const model = getEmbeddingProvider()?.model ?? null;
    const [{ n } = { n: 0 }] = model
      ? await db
          .select({ n: count() })
          .from(cardEmbeddings)
          .where(and(eq(cardEmbeddings.cardVersionId, card.publishedVersionId), eq(cardEmbeddings.model, model)))
      : [{ n: 0 }];
    const [lastJob] = await db
      .select()
      .from(processingJobs)
      .where(eq(processingJobs.cardVersionId, card.publishedVersionId))
      .orderBy(desc(processingJobs.createdAt))
      .limit(1);
    index = { indexed: n > 0, model, lastJob: lastJob ?? null };
  }

  return {
    card,
    versions: visible.map((v) => ({
      ...v.version,
      category: v.category,
      authorName: v.authorName,
      reviewerName: nameOf(v.version.reviewerId),
      commercialAuthorizedByName: nameOf(v.version.commercialAuthorizedById),
      lastRevalidatedByName: nameOf(v.version.lastRevalidatedById),
      invalidatedByName: nameOf(v.version.invalidatedById),
      validity: validityLabel(v.version),
      evidence: evidence.filter((e) => e.cardVersionId === v.version.id),
    })),
    history,
    index,
    fullAccess,
  };
}

// ─── Mutations ────────────────────────────────────────────────────────────

const listField = z
  .array(z.string().trim().max(1000))
  .max(20)
  .transform((items) => items.filter((i) => i.length > 0));

export const cardEditSchema = z.object({
  baseVersionId: z.uuid(),
  title: z.string().trim().min(3).max(200),
  categoryId: z.uuid().nullable(),
  mainConcept: z.string().trim().min(10).max(4000),
  introExplanation: z.string().trim().min(10).max(8000),
  advancedExplanation: z.string().trim().min(10).max(12000),
  keyPoints: listField,
  learningObjectives: listField,
  prerequisites: listField,
  limitations: listField,
  difficulty: z.enum(DIFFICULTIES),
  contentType: z.enum(CONTENT_TYPES).nullable().default(null),
  changeSummary: z.string().trim().min(5, "Describe brevemente el cambio").max(1000),
  submitForReview: z.boolean().default(true),
});
export type CardEditInput = z.input<typeof cardEditSchema>;

async function lockCard(tx: Tx, cardId: string) {
  const [card] = await tx.select().from(knowledgeCards).where(eq(knowledgeCards.id, cardId)).for("update");
  if (!card) throw new DomainError("NOT_FOUND", "Ficha no encontrada");
  return card;
}

/**
 * Editing never mutates a reviewed version: it creates version N+1 (with the
 * base version's evidence) as draft or pending_review. The published version,
 * if any, keeps serving until the new version is approved.
 */
export async function editCard(actor: Actor, cardId: string, raw: CardEditInput, meta: Meta = {}) {
  requirePermission(actor, "cards:edit");
  const input = cardEditSchema.parse(raw);
  const existing = await loadCardForActor(actor, cardId);
  if (existing.archivedAt) throw new DomainError("INVALID_STATE", "La ficha está archivada");
  if (input.categoryId) {
    const [cat] = await getDb()
      .select({ id: knowledgeCategories.id })
      .from(knowledgeCategories)
      .where(and(eq(knowledgeCategories.id, input.categoryId), eq(knowledgeCategories.organizationId, actor.organizationId)));
    if (!cat) throw new DomainError("VALIDATION", "Categoría inválida");
  }

  return getDb().transaction(async (tx) => {
    const card = await lockCard(tx, cardId);
    if (card.currentVersionId !== input.baseVersionId) {
      throw new DomainError("CONFLICT", "La ficha fue modificada por otra persona. Recarga la página antes de editar.");
    }
    const [base] = await tx.select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, input.baseVersionId));
    if (!base) throw new DomainError("NOT_FOUND", "Versión base no encontrada");
    const [{ last } = { last: 0 }] = await tx
      .select({ last: knowledgeCardVersions.versionNumber })
      .from(knowledgeCardVersions)
      .where(eq(knowledgeCardVersions.cardId, cardId))
      .orderBy(desc(knowledgeCardVersions.versionNumber))
      .limit(1);

    const newStatus = input.submitForReview ? "pending_review" : "draft";
    const [created] = await tx
      .insert(knowledgeCardVersions)
      .values({
        cardId,
        versionNumber: last + 1,
        status: newStatus,
        origin: "manual",
        title: input.title,
        categoryId: input.categoryId,
        mainConcept: input.mainConcept,
        introExplanation: input.introExplanation,
        advancedExplanation: input.advancedExplanation,
        keyPoints: input.keyPoints,
        learningObjectives: input.learningObjectives,
        prerequisites: input.prerequisites,
        limitations: input.limitations,
        difficulty: input.difficulty,
        contentType: input.contentType,
        usageClassification: "pending_review",
        authorId: actor.userId,
        changeSummary: input.changeSummary,
      })
      .returning();

    const baseEvidence = await tx.select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, base.id));
    if (baseEvidence.length > 0) {
      await tx.insert(cardEvidence).values(
        baseEvidence.map(({ id: _id, createdAt: _c, cardVersionId: _v, ...rest }) => ({ ...rest, cardVersionId: created!.id })),
      );
    }
    const prevStatus = statusAfterNewVersion(base.status);
    if (prevStatus !== base.status) {
      await tx.update(knowledgeCardVersions).set({ status: prevStatus }).where(eq(knowledgeCardVersions.id, base.id));
    }
    await tx.update(knowledgeCards).set({ currentVersionId: created!.id }).where(eq(knowledgeCards.id, cardId));
    if (newStatus === "pending_review") {
      await tx.insert(approvalRecords).values({
        cardVersionId: created!.id,
        action: "submitted",
        actorId: actor.userId,
        fromStatus: "draft",
        toStatus: "pending_review",
        notes: input.changeSummary,
      });
    }
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "card.version_created",
      entityType: "knowledge_card",
      entityId: cardId,
      marketId: card.marketId,
      metadata: { versionId: created!.id, versionNumber: created!.versionNumber, baseVersionId: base.id, status: newStatus },
      ipAddress: meta.ipAddress ?? null,
    });
    return created!;
  });
}

async function loadVersionInScope(actor: Actor, tx: Tx, versionId: string) {
  const [version] = await tx.select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, versionId));
  if (!version) throw new DomainError("NOT_FOUND", "Versión no encontrada");
  const card = await lockCard(tx, version.cardId);
  requireOrganization(actor, card.organizationId);
  requireMarketAccess(actor, card.marketId);
  if (card.currentVersionId !== version.id) {
    throw new DomainError("INVALID_STATE", "Solo se puede actuar sobre la versión vigente de trabajo de la ficha");
  }
  if (card.archivedAt) throw new DomainError("INVALID_STATE", "La ficha está archivada");
  return { version, card };
}

export async function submitForReview(actor: Actor, versionId: string, meta: Meta = {}) {
  requirePermission(actor, "cards:edit");
  return getDb().transaction(async (tx) => {
    const { version, card } = await loadVersionInScope(actor, tx, versionId);
    assertCanSubmit(version);
    await tx.update(knowledgeCardVersions).set({ status: "pending_review" }).where(eq(knowledgeCardVersions.id, versionId));
    await tx.insert(approvalRecords).values({
      cardVersionId: versionId,
      action: "submitted",
      actorId: actor.userId,
      fromStatus: "draft",
      toStatus: "pending_review",
    });
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "card.submitted",
      entityType: "knowledge_card",
      entityId: card.id,
      marketId: card.marketId,
      metadata: { versionId },
      ipAddress: meta.ipAddress ?? null,
    });
  });
}

const optionalDate = z
  .union([z.date(), z.string()])
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v === "") return undefined;
    const d = v instanceof Date ? v : new Date(`${v}${/^\d{4}-\d{2}-\d{2}$/.test(v) ? "T23:59:59Z" : ""}`);
    if (Number.isNaN(d.getTime())) {
      ctx.addIssue({ code: "custom", message: "Fecha de vencimiento inválida" });
      return z.NEVER;
    }
    return d;
  });

export const approveSchema = z.object({
  usageClassification: z.enum(APPROVABLE_USAGE, { error: "Selecciona una clasificación de uso" }),
  contentType: z.enum(CONTENT_TYPES, { error: "Selecciona el tipo de contenido (define su vigencia)" }),
  /** Optional explicit expiry; mandatory for content types that require it (pricing). */
  expiresAt: optionalDate,
  notes: z.string().trim().max(2000).optional(),
});

/** Validity policy for a content type (falls back to the PM defaults if not configured). */
export async function getValidityPolicy(organizationId: string, type: ContentType): Promise<ValidityPolicy> {
  const [row] = await getDb()
    .select()
    .from(contentValidityPolicies)
    .where(and(eq(contentValidityPolicies.organizationId, organizationId), eq(contentValidityPolicies.contentType, type)));
  if (row) return { contentType: row.contentType, validityMonths: row.validityMonths, requiresExplicitExpiry: row.requiresExplicitExpiry };
  return DEFAULT_VALIDITY_POLICIES.find((p) => p.contentType === type)!;
}

export async function listValidityPolicies(actor: Actor): Promise<ValidityPolicy[]> {
  const rows = await getDb()
    .select()
    .from(contentValidityPolicies)
    .where(eq(contentValidityPolicies.organizationId, actor.organizationId));
  return CONTENT_TYPES.map((type) => {
    const row = rows.find((r) => r.contentType === type);
    return row
      ? { contentType: type, validityMonths: row.validityMonths, requiresExplicitExpiry: row.requiresExplicitExpiry }
      : DEFAULT_VALIDITY_POLICIES.find((p) => p.contentType === type)!;
  });
}

export const policyUpdateSchema = z
  .object({
    contentType: z.enum(CONTENT_TYPES),
    validityMonths: z.coerce.number().int().min(1).max(60).nullable(),
    requiresExplicitExpiry: z.boolean(),
  })
  .refine((p) => p.requiresExplicitExpiry || p.validityMonths !== null, {
    message: "Indica los meses de vigencia o exige vencimiento explícito",
  });

export async function updateValidityPolicy(actor: Actor, raw: z.input<typeof policyUpdateSchema>, meta: Meta = {}) {
  requirePermission(actor, "policies:manage");
  const p = policyUpdateSchema.parse(raw);
  const months = p.requiresExplicitExpiry ? null : p.validityMonths;
  await getDb().transaction(async (tx) => {
    await tx
      .insert(contentValidityPolicies)
      .values({ organizationId: actor.organizationId, contentType: p.contentType, validityMonths: months, requiresExplicitExpiry: p.requiresExplicitExpiry })
      .onConflictDoUpdate({
        target: [contentValidityPolicies.organizationId, contentValidityPolicies.contentType],
        set: { validityMonths: months, requiresExplicitExpiry: p.requiresExplicitExpiry, updatedAt: new Date() },
      });
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "policy.validity_updated",
      entityType: "content_validity_policy",
      metadata: { contentType: p.contentType, validityMonths: months, requiresExplicitExpiry: p.requiresExplicitExpiry },
      ipAddress: meta.ipAddress ?? null,
    });
  });
}

/**
 * Scientific approval: publishes the version with a usage classification
 * (scientific/internal) and a validity window derived from its content type.
 */
export async function approveVersion(actor: Actor, versionId: string, raw: z.input<typeof approveSchema>, meta: Meta = {}) {
  const decision = approveSchema.parse(raw);

  return getDb().transaction(async (tx) => {
    const { version, card } = await loadVersionInScope(actor, tx, versionId);
    assertCanApprove(actor, version, decision);
    const now = new Date();
    const policy = await getValidityPolicy(card.organizationId, decision.contentType);
    const expiresAt = computeExpiry(policy, now, decision.expiresAt);

    if (card.publishedVersionId && card.publishedVersionId !== versionId) {
      await tx
        .update(knowledgeCardVersions)
        .set({ status: "superseded" })
        .where(eq(knowledgeCardVersions.id, card.publishedVersionId));
    }
    await tx
      .update(knowledgeCardVersions)
      .set({
        status: "approved",
        usageClassification: decision.usageClassification,
        contentType: decision.contentType,
        expiresAt,
        reviewerId: actor.userId,
        reviewedAt: now,
        reviewNotes: decision.notes ?? null,
      })
      .where(eq(knowledgeCardVersions.id, versionId));
    await tx.update(knowledgeCards).set({ publishedVersionId: versionId }).where(eq(knowledgeCards.id, card.id));

    await tx.insert(approvalRecords).values({
      cardVersionId: versionId,
      action: "approved",
      actorId: actor.userId,
      fromStatus: "pending_review",
      toStatus: "approved",
      usageClassification: decision.usageClassification,
      notes: [decision.notes, `Tipo: ${decision.contentType}. Vigente hasta ${expiresAt.toISOString().slice(0, 10)}.`]
        .filter(Boolean)
        .join(" · "),
    });
    const job = await enqueueJob(tx, {
      organizationId: card.organizationId,
      kind: "card_indexing",
      cardVersionId: versionId,
      createdById: actor.userId,
    });
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "card.approved",
      entityType: "knowledge_card",
      entityId: card.id,
      marketId: card.marketId,
      metadata: {
        versionId,
        usageClassification: decision.usageClassification,
        contentType: decision.contentType,
        expiresAt: expiresAt.toISOString(),
        previousPublishedVersionId: card.publishedVersionId,
      },
      ipAddress: meta.ipAddress ?? null,
    });
    return { cardId: card.id, indexingJobId: job.id, expiresAt };
  });
}

/** Lock the card and load its PUBLISHED version for post-approval decisions. */
async function loadPublishedInScope(actor: Actor, tx: Tx, versionId: string) {
  const [version] = await tx.select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, versionId));
  if (!version) throw new DomainError("NOT_FOUND", "Versión no encontrada");
  const card = await lockCard(tx, version.cardId);
  requireOrganization(actor, card.organizationId);
  requireMarketAccess(actor, card.marketId);
  if (card.archivedAt) throw new DomainError("INVALID_STATE", "La ficha está archivada");
  const state = {
    status: version.status,
    authorId: version.authorId,
    isPublished: card.publishedVersionId === version.id,
    inForce: isInForce(version),
    usageClassification: version.usageClassification,
    invalidated: !!version.invalidatedAt,
  };
  return { version, card, state };
}

export const commercialSchema = z.object({
  notes: z.string().trim().max(2000).optional(),
  /** Must be explicitly true. */
  confirm: z.literal(true, { error: "Confirma explícitamente la autorización comercial" }),
});

/**
 * Commercial authorization — a separate decision on an already approved,
 * in-force version. Requires `commercial_approve`; never by the author.
 */
export async function authorizeCommercial(actor: Actor, versionId: string, raw: z.input<typeof commercialSchema>, meta: Meta = {}) {
  const input = commercialSchema.parse(raw);
  return getDb().transaction(async (tx) => {
    const { card, state } = await loadPublishedInScope(actor, tx, versionId);
    assertCanAuthorizeCommercial(actor, state);
    const now = new Date();
    await tx
      .update(knowledgeCardVersions)
      .set({ usageClassification: "commercial_authorized", commercialAuthorizedById: actor.userId, commercialAuthorizedAt: now })
      .where(eq(knowledgeCardVersions.id, versionId));
    await tx.insert(approvalRecords).values({
      cardVersionId: versionId,
      action: "commercially_authorized",
      actorId: actor.userId,
      fromStatus: "approved",
      toStatus: "approved",
      usageClassification: "commercial_authorized",
      notes: input.notes ?? null,
    });
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "card.commercially_authorized",
      entityType: "knowledge_card",
      entityId: card.id,
      marketId: card.marketId,
      metadata: { versionId, previousUsage: state.usageClassification },
      ipAddress: meta.ipAddress ?? null,
    });
  });
}

export const revalidateSchema = z.object({ expiresAt: optionalDate, notes: z.string().trim().max(2000).optional() });

/** Confirm the published version is still accurate and extend its validity per policy. */
export async function revalidateVersion(actor: Actor, versionId: string, raw: z.input<typeof revalidateSchema>, meta: Meta = {}) {
  const input = revalidateSchema.parse(raw);
  return getDb().transaction(async (tx) => {
    const { version, card, state } = await loadPublishedInScope(actor, tx, versionId);
    assertCanRevalidate(actor, state);
    if (!version.contentType) throw new DomainError("INVALID_STATE", "La versión no tiene tipo de contenido");
    const now = new Date();
    const policy = await getValidityPolicy(card.organizationId, version.contentType);
    const expiresAt = computeExpiry(policy, now, input.expiresAt);
    await tx
      .update(knowledgeCardVersions)
      .set({ expiresAt, lastRevalidatedAt: now, lastRevalidatedById: actor.userId })
      .where(eq(knowledgeCardVersions.id, versionId));
    await tx.insert(approvalRecords).values({
      cardVersionId: versionId,
      action: "revalidated",
      actorId: actor.userId,
      fromStatus: "approved",
      toStatus: "approved",
      usageClassification: version.usageClassification,
      notes: [input.notes, `Vigente hasta ${expiresAt.toISOString().slice(0, 10)}.`].filter(Boolean).join(" · "),
    });
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "card.revalidated",
      entityType: "knowledge_card",
      entityId: card.id,
      marketId: card.marketId,
      metadata: { versionId, previousExpiresAt: version.expiresAt?.toISOString() ?? null, expiresAt: expiresAt.toISOString() },
      ipAddress: meta.ipAddress ?? null,
    });
    return { expiresAt };
  });
}

/**
 * Early invalidation after a critical change: the version immediately stops
 * being official. Nothing is deleted; a new version can then be approved.
 */
export async function invalidateVersion(actor: Actor, versionId: string, reason: string, meta: Meta = {}) {
  return getDb().transaction(async (tx) => {
    const { card, state, version } = await loadPublishedInScope(actor, tx, versionId);
    assertCanInvalidate(actor, state, reason);
    await tx
      .update(knowledgeCardVersions)
      .set({ invalidatedAt: new Date(), invalidatedById: actor.userId, invalidationReason: reason.trim() })
      .where(eq(knowledgeCardVersions.id, versionId));
    await tx.insert(approvalRecords).values({
      cardVersionId: versionId,
      action: "invalidated",
      actorId: actor.userId,
      fromStatus: "approved",
      toStatus: "approved",
      usageClassification: version.usageClassification,
      notes: reason.trim(),
    });
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "card.invalidated",
      entityType: "knowledge_card",
      entityId: card.id,
      marketId: card.marketId,
      metadata: { versionId },
      ipAddress: meta.ipAddress ?? null,
    });
  });
}

export async function rejectVersion(actor: Actor, versionId: string, notes: string, meta: Meta = {}) {
  return getDb().transaction(async (tx) => {
    const { version, card } = await loadVersionInScope(actor, tx, versionId);
    assertCanReject(actor, version, notes);
    await tx
      .update(knowledgeCardVersions)
      .set({ status: "rejected", reviewerId: actor.userId, reviewedAt: new Date(), reviewNotes: notes.trim() })
      .where(eq(knowledgeCardVersions.id, versionId));
    await tx.insert(approvalRecords).values({
      cardVersionId: versionId,
      action: "rejected",
      actorId: actor.userId,
      fromStatus: "pending_review",
      toStatus: "rejected",
      notes: notes.trim(),
    });
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "card.rejected",
      entityType: "knowledge_card",
      entityId: card.id,
      marketId: card.marketId,
      metadata: { versionId },
      ipAddress: meta.ipAddress ?? null,
    });
  });
}

/** Withdraw a card from official knowledge. History is kept. */
export async function archiveCard(actor: Actor, cardId: string, notes: string, meta: Meta = {}) {
  requirePermission(actor, "cards:archive");
  if (notes.trim().length < 10) throw new DomainError("VALIDATION", "Indica el motivo del archivo (mínimo 10 caracteres)");
  await loadCardForActor(actor, cardId);
  return getDb().transaction(async (tx) => {
    const card = await lockCard(tx, cardId);
    if (card.archivedAt) throw new DomainError("INVALID_STATE", "La ficha ya está archivada");
    const targetVersionId = card.publishedVersionId ?? card.currentVersionId;
    if (card.publishedVersionId) {
      await tx
        .update(knowledgeCardVersions)
        .set({ status: "archived" })
        .where(eq(knowledgeCardVersions.id, card.publishedVersionId));
    }
    await tx
      .update(knowledgeCards)
      .set({ archivedAt: new Date(), publishedVersionId: null })
      .where(eq(knowledgeCards.id, cardId));
    if (targetVersionId) {
      await tx.insert(approvalRecords).values({
        cardVersionId: targetVersionId,
        action: "archived",
        actorId: actor.userId,
        toStatus: "archived",
        notes: notes.trim(),
      });
    }
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "card.archived",
      entityType: "knowledge_card",
      entityId: cardId,
      marketId: card.marketId,
      ipAddress: meta.ipAddress ?? null,
    });
  });
}

/** Re-queue indexing of published versions missing embeddings for the current model. */
export async function requeueMissingIndexes(actor: Actor, marketId: string) {
  requirePermission(actor, "cards:review");
  requireMarketAccess(actor, marketId);
  const provider = getEmbeddingProvider();
  if (!provider) throw new DomainError("AI_UNAVAILABLE", "Los embeddings no están disponibles: falta configurar OPENAI_API_KEY.");
  const db = getDb();
  const published = await db
    .select({ versionId: knowledgeCards.publishedVersionId })
    .from(knowledgeCards)
    .where(
      and(
        eq(knowledgeCards.organizationId, actor.organizationId),
        eq(knowledgeCards.marketId, marketId),
        isNull(knowledgeCards.archivedAt),
      ),
    );
  const ids = published.map((p) => p.versionId).filter((x): x is string => !!x);
  if (ids.length === 0) return { queued: 0 };
  const indexed = await db
    .select({ versionId: cardEmbeddings.cardVersionId })
    .from(cardEmbeddings)
    .where(and(inArray(cardEmbeddings.cardVersionId, ids), eq(cardEmbeddings.model, provider.model)));
  const pending = await db
    .select({ versionId: processingJobs.cardVersionId })
    .from(processingJobs)
    .where(and(inArray(processingJobs.cardVersionId, ids), inArray(processingJobs.status, ["queued", "running"])));
  const skip = new Set([...indexed, ...pending].map((r) => r.versionId));
  const missing = ids.filter((id) => !skip.has(id));
  await db.transaction(async (tx) => {
    for (const versionId of missing) {
      await enqueueJob(tx, { organizationId: actor.organizationId, kind: "card_indexing", cardVersionId: versionId, createdById: actor.userId });
    }
  });
  return { queued: missing.length };
}
