import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, real, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, tsz, updatedAt, contentScopeColumns } from "./_shared";
import { markets, organizations, users } from "./access";
import { products } from "./catalog";
import { documentVersions, documents } from "./documents";
import { knowledgeCardVersions, knowledgeCards } from "./knowledge";
import {
  consolidationGroupStatus,
  consolidationRunStatus,
  consolidationStatus,
  importBatchStatus,
  importItemStage,
  knowledgeConflictKind,
  knowledgeConflictStatus,
} from "./enums";

export type DocumentClassificationProposal = {
  documentType: string | null;
  productHint: string | null;
  marketOriginHint: string | null;
  language: string | null;
  authorInstitution: string | null;
  publishedOn: string | null;
  apparentVersion: string | null;
  mainTopic: string | null;
  audience: string | null;
  suggestedConfidentiality: string | null;
  category: "scientific" | "commercial" | "operational" | "mixed" | "unknown" | null;
  relevanceToProduct: "high" | "medium" | "low" | "unknown" | null;
  needsExtraReview: boolean;
  missingMetadata: string[];
  rationale: string;
};

export const importBatches = pgTable(
  "import_batches",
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
    title: text("title").notNull(),
    status: importBatchStatus("status").notNull().default("draft"),
    defaultConfidentiality: text("default_confidentiality").notNull().default("confidential"),
    /** User confirmed high-cost AI ops. */
    aiProcessingConfirmed: boolean("ai_processing_confirmed").notNull().default(false),
    estimatedAiCostUsd: real("estimated_ai_cost_usd"),
    recordedAiCostUsd: real("recorded_ai_cost_usd"),
    /**
     * Batch-scoped authorization to send confidential documents in THIS batch
     * to an external AI provider. Prefer this over the global env flag.
     */
    aiExternalAuthorizedAt: tsz("ai_external_authorized_at"),
    aiExternalAuthorizedById: uuid("ai_external_authorized_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    aiExternalProvider: text("ai_external_provider"),
    aiExternalPurpose: text("ai_external_purpose"),
    /** Human-readable scope, e.g. "22 text_only docs in batch; OCR excluded". */
    aiExternalScope: text("ai_external_scope"),
    aiExternalNotes: text("ai_external_notes"),
    /** Soft budget ceiling for AI spend on this batch (USD). */
    aiBudgetUsd: real("ai_budget_usd"),
    itemCount: integer("item_count").notNull().default(0),
    completedCount: integer("completed_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    needsAttentionCount: integer("needs_attention_count").notNull().default(0),
    createdById: uuid("created_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    startedAt: tsz("started_at"),
    finishedAt: tsz("finished_at"),
    /**
     * Stable id of the operation that created the batch (e.g. an assistant card). A retry after a
     * cut finds and relinks the same batch instead of creating another one. Unique per organization.
     */
    creationKey: text("creation_key"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("import_batches_scope_idx").on(t.organizationId, t.productId, t.marketId),
    index("import_batches_status_idx").on(t.status),
    uniqueIndex("import_batches_creation_key_uq")
      .on(t.organizationId, t.creationKey)
      .where(sql`${t.creationKey} IS NOT NULL`),
  ],
);

export const importBatchItems = pgTable(
  "import_batch_items",
  {
    id: id(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => importBatches.id, { onDelete: "cascade" }),
    originalFilename: text("original_filename").notNull(),
    relativePath: text("relative_path"),
    mimeType: text("mime_type"),
    sizeBytes: integer("size_bytes"),
    sha256: text("sha256"),
    stage: importItemStage("stage").notNull().default("uploaded"),
    statusDetail: text("status_detail"),
    documentId: uuid("document_id").references(() => documents.id, { onDelete: "set null" }),
    documentVersionId: uuid("document_version_id").references(() => documentVersions.id, {
      onDelete: "set null",
    }),
    /** Exact duplicate of an existing document in scope. */
    duplicateOfDocumentId: uuid("duplicate_of_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    classification: jsonb("classification").$type<DocumentClassificationProposal | null>(),
    metadataOverrides: jsonb("metadata_overrides").$type<Record<string, unknown>>().default({}),
    fromZip: boolean("from_zip").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("import_batch_items_batch_idx").on(t.batchId),
    index("import_batch_items_sha_idx").on(t.sha256),
    uniqueIndex("import_batch_items_batch_sha_uq").on(t.batchId, t.sha256),
  ],
);

/** One incremental consolidation pass for a batch (resumable). */
export const cardConsolidationRuns = pgTable(
  "card_consolidation_runs",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => importBatches.id, { onDelete: "cascade" }),
    status: consolidationRunStatus("status").notNull().default("planning"),
    totalGroups: integer("total_groups").notNull().default(0),
    completedGroups: integer("completed_groups").notNull().default(0),
    failedGroups: integer("failed_groups").notNull().default(0),
    deferredGroups: integer("deferred_groups").notNull().default(0),
    pendingGroups: integer("pending_groups").notNull().default(0),
    estimatedCostUsd: real("estimated_cost_usd"),
    recordedCostUsd: real("recorded_cost_usd").notNull().default(0),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    lastError: text("last_error"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("card_consolidation_runs_batch_idx").on(t.batchId),
    index("card_consolidation_runs_status_idx").on(t.status),
  ],
);

/** Bounded thematic unit processed independently (idempotent per batch+theme+partition). */
export const cardConsolidationGroups = pgTable(
  "card_consolidation_groups",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => importBatches.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => cardConsolidationRuns.id, { onDelete: "cascade" }),
    status: consolidationGroupStatus("status").notNull().default("pending"),
    themeKey: text("theme_key").notNull(),
    title: text("title").notNull(),
    contentType: text("content_type"),
    usageBucket: text("usage_bucket"),
    sourceCardIds: jsonb("source_card_ids").$type<string[]>().notNull().default([]),
    sourceVersionIds: jsonb("source_version_ids").$type<string[]>().notNull().default([]),
    partitionIndex: integer("partition_index").notNull().default(0),
    partitionCount: integer("partition_count").notNull().default(1),
    relatedConflictIds: jsonb("related_conflict_ids").$type<string[]>().notNull().default([]),
    proposalId: uuid("proposal_id"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(2),
    lastError: text("last_error"),
    inputTokenEstimate: integer("input_token_estimate"),
    outputTokenEstimate: integer("output_token_estimate"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("card_consolidation_groups_idempotency_uq").on(t.batchId, t.themeKey, t.partitionIndex),
    index("card_consolidation_groups_run_status_idx").on(t.runId, t.status),
    index("card_consolidation_groups_batch_idx").on(t.batchId),
  ],
);

/** Proposed merge of related card drafts from multiple sources. */
export const cardConsolidationProposals = pgTable(
  "card_consolidation_proposals",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    batchId: uuid("batch_id").references(() => importBatches.id, { onDelete: "set null" }),
    groupId: uuid("group_id").references(() => cardConsolidationGroups.id, { onDelete: "set null" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    status: consolidationStatus("status").notNull().default("proposed"),
    title: text("title").notNull(),
    mainConcept: text("main_concept").notNull(),
    proposal: jsonb("proposal").$type<Record<string, unknown>>().notNull(),
    sourceCardIds: jsonb("source_card_ids").$type<string[]>().notNull().default([]),
    sourceVersionIds: jsonb("source_version_ids").$type<string[]>().notNull().default([]),
    differences: jsonb("differences").$type<string[]>().notNull().default([]),
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    resultingCardId: uuid("resulting_card_id").references(() => knowledgeCards.id, {
      onDelete: "set null",
    }),
    reviewNotes: text("review_notes"),
    reviewedById: uuid("reviewed_by_id").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: tsz("reviewed_at"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("card_consolidation_batch_idx").on(t.batchId),
    index("card_consolidation_scope_idx").on(t.organizationId, t.productId, t.marketId),
  ],
);

export const knowledgeConflicts = pgTable(
  "knowledge_conflicts",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    batchId: uuid("batch_id").references(() => importBatches.id, { onDelete: "set null" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    kind: knowledgeConflictKind("kind").notNull(),
    status: knowledgeConflictStatus("status").notNull().default("open"),
    summary: text("summary").notNull(),
    explanation: text("explanation"),
    claimA: text("claim_a").notNull(),
    claimB: text("claim_b").notNull(),
    sourceCardVersionIds: jsonb("source_card_version_ids").$type<string[]>().notNull().default([]),
    sourceDocumentVersionIds: jsonb("source_document_version_ids").$type<string[]>().notNull().default([]),
    relatedGroupIds: jsonb("related_group_ids").$type<string[]>().notNull().default([]),
    resolution: text("resolution"),
    resolvedById: uuid("resolved_by_id").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: tsz("resolved_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("knowledge_conflicts_batch_idx").on(t.batchId),
    index("knowledge_conflicts_status_idx").on(t.status),
  ],
);

/** Soft links between related (non-exact) documents. */
export const documentRelations = pgTable(
  "document_relations",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    documentIdA: uuid("document_id_a")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    documentIdB: uuid("document_id_b")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    relation: text("relation").notNull(), // related_version | translation | derived_presentation | semantic_overlap
    confidence: real("confidence"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("document_relations_a_idx").on(t.documentIdA), index("document_relations_b_idx").on(t.documentIdB)],
);
