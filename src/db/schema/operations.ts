import { index, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, tsz, updatedAt } from "./_shared";
import { markets, organizations, users } from "./access";
import { products } from "./catalog";
import { documentVersions } from "./documents";
import { knowledgeCardVersions, knowledgeCards } from "./knowledge";
import { jobKind, jobStatus, researchClaimStatus, researchRunStatus } from "./enums";

/**
 * Durable background job queue in PostgreSQL. Workers claim jobs with a lease
 * (`lockedUntil`); a crashed or interrupted worker's job is re-claimed when
 * the lease expires, up to `maxAttempts`.
 */
export const processingJobs = pgTable(
  "processing_jobs",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    kind: jobKind("kind").notNull(),
    status: jobStatus("status").notNull().default("queued"),
    /** Current pipeline stage, for progress display (e.g. "extracting_text"). */
    stage: text("stage"),
    documentVersionId: uuid("document_version_id").references(() => documentVersions.id, {
      onDelete: "cascade",
    }),
    cardVersionId: uuid("card_version_id").references(() => knowledgeCardVersions.id, { onDelete: "cascade" }),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAfter: tsz("run_after").notNull().defaultNow(),
    lockedUntil: tsz("locked_until"),
    lockedBy: text("locked_by"),
    lastError: text("last_error"),
    /** Small structured summary of the outcome (counts, warnings). */
    result: jsonb("result").$type<Record<string, unknown>>(),
    startedAt: tsz("started_at"),
    finishedAt: tsz("finished_at"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("processing_jobs_claim_idx").on(t.status, t.runAfter),
    index("processing_jobs_doc_version_idx").on(t.documentVersionId),
  ],
);

/** One row per provider call: model, tokens, latency, outcome. */
export const aiInvocations = pgTable(
  "ai_invocations",
  {
    id: id(),
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "set null" }),
    processingJobId: uuid("processing_job_id").references(() => processingJobs.id, { onDelete: "set null" }),
    purpose: text("purpose").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    status: text("status").notNull(), // "succeeded" | "failed" | "refused" | "invalid_output"
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    latencyMs: integer("latency_ms"),
    errorMessage: text("error_message"),
    createdAt: createdAt(),
  },
  (t) => [index("ai_invocations_job_idx").on(t.processingJobId)],
);

/**
 * External scientific research (future module). Structures only: no provider
 * is implemented in this sprint. Every claim lands as `pending_review`.
 */
export const researchRuns = pgTable(
  "research_runs",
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
    query: text("query").notNull(),
    provider: text("provider").notNull(),
    status: researchRunStatus("status").notNull().default("queued"),
    limitations: text("limitations"),
    errorMessage: text("error_message"),
    requestedById: uuid("requested_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    startedAt: tsz("started_at"),
    completedAt: tsz("completed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("research_runs_scope_idx").on(t.organizationId, t.productId, t.marketId)],
);

export const researchSources = pgTable(
  "research_sources",
  {
    id: id(),
    researchRunId: uuid("research_run_id")
      .notNull()
      .references(() => researchRuns.id, { onDelete: "cascade" }),
    /** 1 partner official · 2 primary publication · 3 clinical guideline · 4 institution */
    priorityTier: integer("priority_tier").notNull(),
    title: text("title").notNull(),
    url: text("url"),
    doi: text("doi"),
    publishedOn: text("published_on"),
    accessedAt: tsz("accessed_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("research_sources_run_idx").on(t.researchRunId)],
);

export const researchClaims = pgTable(
  "research_claims",
  {
    id: id(),
    researchRunId: uuid("research_run_id")
      .notNull()
      .references(() => researchRuns.id, { onDelete: "cascade" }),
    researchSourceId: uuid("research_source_id")
      .notNull()
      .references(() => researchSources.id, { onDelete: "cascade" }),
    claim: text("claim").notNull(),
    evidenceQuote: text("evidence_quote"),
    limitations: text("limitations"),
    relatedCardId: uuid("related_card_id").references(() => knowledgeCards.id, { onDelete: "set null" }),
    status: researchClaimStatus("status").notNull().default("pending_review"),
    reviewedById: uuid("reviewed_by_id").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: tsz("reviewed_at"),
    createdAt: createdAt(),
  },
  (t) => [index("research_claims_run_idx").on(t.researchRunId)],
);

/** Append-only audit trail of security- and content-relevant actions. */
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: id(),
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "set null" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id"),
    marketId: uuid("market_id"),
    /** Small, non-sensitive context (ids, status transitions, counts). */
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    ipAddress: text("ip_address"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_logs_entity_idx").on(t.entityType, t.entityId),
    index("audit_logs_actor_idx").on(t.actorId),
    index("audit_logs_created_idx").on(t.createdAt),
  ],
);
