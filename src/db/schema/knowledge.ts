import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { createdAt, id, tsz, updatedAt, contentScopeColumns } from "./_shared";
import { markets, organizations, users } from "./access";
import { knowledgeCategories, products } from "./catalog";
import { bibliographicReferences, documentChunks, documentVersions, sources } from "./documents";
import {
  approvalAction,
  cardOrigin,
  cardStatus,
  contentType,
  difficultyLevel,
  evidenceKind,
  usageClassification,
} from "./enums";

export type SupersededReason = "consolidation" | "duplicate_consolidation";

/** Fixed vector size. Changing it requires a migration and re-indexing. */
export const EMBEDDING_DIMENSIONS = 1536;

/**
 * Stable identity of a knowledge card. Content lives in versions.
 *  - `currentVersionId`: latest working version (what editors see).
 *  - `publishedVersionId`: the approved, in-force version. The ONLY version
 *    that official retrieval may serve. Null when nothing is approved.
 */
export const knowledgeCards = pgTable(
  "knowledge_cards",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    ...contentScopeColumns(),
    currentVersionId: uuid("current_version_id").references((): AnyPgColumn => knowledgeCardVersions.id, {
      onDelete: "set null",
    }),
    publishedVersionId: uuid("published_version_id").references((): AnyPgColumn => knowledgeCardVersions.id, {
      onDelete: "set null",
    }),
    /** Document version that originated this card, if any. */
    originDocumentVersionId: uuid("origin_document_version_id").references(() => documentVersions.id, {
      onDelete: "set null",
    }),
    archivedAt: tsz("archived_at"),
    /**
     * Set when this card was incorporated into a consolidated card (or is a
     * duplicate consolidated card). It leaves the main review queue; versions,
     * evidence and history are untouched. Cleared to restore it to the queue.
     */
    supersededByCardId: uuid("superseded_by_card_id").references((): AnyPgColumn => knowledgeCards.id, {
      onDelete: "set null",
    }),
    /** Consolidation proposal that justified the retirement (no FK: lives in import schema). */
    supersededByProposalId: uuid("superseded_by_proposal_id"),
    supersededReason: text("superseded_reason").$type<SupersededReason>(),
    supersededAt: tsz("superseded_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("knowledge_cards_scope_idx").on(t.organizationId, t.productId, t.marketId),
    index("knowledge_cards_published_idx").on(t.publishedVersionId),
    index("knowledge_cards_superseded_by_idx").on(t.supersededByCardId),
  ],
);

export const knowledgeCardVersions = pgTable(
  "knowledge_card_versions",
  {
    id: id(),
    cardId: uuid("card_id")
      .notNull()
      .references(() => knowledgeCards.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    status: cardStatus("status").notNull(),
    origin: cardOrigin("origin").notNull(),

    title: text("title").notNull(),
    categoryId: uuid("category_id").references(() => knowledgeCategories.id, { onDelete: "set null" }),
    mainConcept: text("main_concept").notNull(),
    introExplanation: text("intro_explanation").notNull(),
    advancedExplanation: text("advanced_explanation").notNull(),
    keyPoints: text("key_points").array().notNull().default(sql`'{}'::text[]`),
    learningObjectives: text("learning_objectives").array().notNull().default(sql`'{}'::text[]`),
    prerequisites: text("prerequisites").array().notNull().default(sql`'{}'::text[]`),
    limitations: text("limitations").array().notNull().default(sql`'{}'::text[]`),
    difficulty: difficultyLevel("difficulty").notNull(),
    usageClassification: usageClassification("usage_classification").notNull().default("pending_review"),
    /** Determines the validity policy. Proposed by AI/editor, confirmed by the reviewer. */
    contentType: contentType("content_type"),

    /** Human author; null for AI-extracted versions (see `origin`). */
    authorId: uuid("author_id").references(() => users.id, { onDelete: "restrict" }),
    changeSummary: text("change_summary"),
    /** Ingestion job that produced the version (AI extraction). */
    processingJobId: uuid("processing_job_id"),

    /** Scientific/content review. */
    reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "restrict" }),
    reviewedAt: tsz("reviewed_at"),
    reviewNotes: text("review_notes"),
    /** Separate commercial authorization (required for `commercial_authorized`). */
    commercialAuthorizedById: uuid("commercial_authorized_by_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    commercialAuthorizedAt: tsz("commercial_authorized_at"),

    /** Validity: an approved version is official only while now < expiresAt and not invalidated. */
    expiresAt: tsz("expires_at"),
    lastRevalidatedAt: tsz("last_revalidated_at"),
    lastRevalidatedById: uuid("last_revalidated_by_id").references(() => users.id, { onDelete: "restrict" }),
    /** Early invalidation (critical change). History is kept; the version stops being official. */
    invalidatedAt: tsz("invalidated_at"),
    invalidatedById: uuid("invalidated_by_id").references(() => users.id, { onDelete: "restrict" }),
    invalidationReason: text("invalidation_reason"),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("kcv_card_number_uq").on(t.cardId, t.versionNumber),
    index("kcv_status_idx").on(t.status),
    check(
      "kcv_commercial_requires_authorization",
      sql`${t.usageClassification} <> 'commercial_authorized' OR (${t.commercialAuthorizedAt} IS NOT NULL AND ${t.commercialAuthorizedById} IS NOT NULL)`,
    ),
    check(
      "kcv_approved_requires_validity",
      sql`${t.status} <> 'approved' OR (${t.expiresAt} IS NOT NULL AND ${t.contentType} IS NOT NULL)`,
    ),
    check(
      "kcv_invalidation_complete",
      sql`${t.invalidatedAt} IS NULL OR (${t.invalidatedById} IS NOT NULL AND ${t.invalidationReason} IS NOT NULL)`,
    ),
    index("kcv_expires_idx").on(t.expiresAt),
    check(
      "kcv_approved_requires_review",
      sql`${t.status} <> 'approved' OR (${t.reviewerId} IS NOT NULL AND ${t.reviewedAt} IS NOT NULL AND ${t.usageClassification} <> 'pending_review')`,
    ),
  ],
);

/**
 * Evidence backing a card version. For document evidence, `quote` is a
 * verbatim excerpt that was verified to exist in `chunkId`.
 */
export const cardEvidence = pgTable(
  "card_evidence",
  {
    id: id(),
    cardVersionId: uuid("card_version_id")
      .notNull()
      .references(() => knowledgeCardVersions.id, { onDelete: "cascade" }),
    kind: evidenceKind("kind").notNull(),
    chunkId: uuid("chunk_id").references(() => documentChunks.id, { onDelete: "restrict" }),
    referenceId: uuid("reference_id").references(() => bibliographicReferences.id, { onDelete: "restrict" }),
    sourceId: uuid("source_id").references(() => sources.id, { onDelete: "restrict" }),
    quote: text("quote"),
    /** Human-readable locator, e.g. "p. 4" or "Sección: Resultados". */
    locator: text("locator"),
    note: text("note"),
    /** manager_statement: the manager who said it (quote = their words, locator = where/when). */
    statedById: uuid("stated_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("card_evidence_version_idx").on(t.cardVersionId),
    check(
      "card_evidence_target",
      sql`(${t.kind}::text = 'document_chunk' AND ${t.chunkId} IS NOT NULL)
        OR (${t.kind}::text = 'bibliographic_reference' AND ${t.referenceId} IS NOT NULL)
        OR (${t.kind}::text = 'external_source' AND ${t.sourceId} IS NOT NULL)
        OR (${t.kind}::text = 'manager_statement' AND ${t.quote} IS NOT NULL)`,
    ),
  ],
);

/** Immutable log of review decisions. */
export const approvalRecords = pgTable(
  "approval_records",
  {
    id: id(),
    cardVersionId: uuid("card_version_id")
      .notNull()
      .references(() => knowledgeCardVersions.id, { onDelete: "cascade" }),
    action: approvalAction("action").notNull(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    fromStatus: cardStatus("from_status"),
    toStatus: cardStatus("to_status"),
    usageClassification: usageClassification("usage_classification"),
    notes: text("notes"),
    createdAt: createdAt(),
  },
  (t) => [index("approval_records_version_idx").on(t.cardVersionId)],
);

/**
 * Vector index of card versions. Rows are keyed by version; official search
 * joins through `knowledge_cards.published_version_id`, so stale rows of
 * superseded/archived versions can never be served.
 */
export const cardEmbeddings = pgTable(
  "card_embeddings",
  {
    id: id(),
    cardVersionId: uuid("card_version_id")
      .notNull()
      .references(() => knowledgeCardVersions.id, { onDelete: "cascade" }),
    segmentIndex: integer("segment_index").notNull(),
    content: text("content").notNull(),
    contentSha256: text("content_sha256").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("card_embeddings_version_model_segment_uq").on(t.cardVersionId, t.model, t.segmentIndex),
    index("card_embeddings_hnsw_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
  ],
);
