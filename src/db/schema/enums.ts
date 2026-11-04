import { pgEnum } from "drizzle-orm/pg-core";

export const userRole = pgEnum("user_role", ["admin", "manager", "representative"]);

export const documentType = pgEnum("document_type", [
  "scientific_presentation",
  "publication",
  "product_manual",
  "commercial_guide",
  "sop",
  "faq",
  "partner_material",
  "other",
]);

/** Lifecycle of an uploaded file version through ingestion. */
export const documentVersionStatus = pgEnum("document_version_status", [
  "uploaded", // stored, waiting for processing
  "processing",
  "processed", // text extracted, chunked and AI extraction finished
  "text_only", // text extracted and chunked, AI extraction unavailable or failed
  "empty", // no extractable text (e.g. scanned PDF without OCR)
  "failed",
]);

export const sourceType = pgEnum("source_type", [
  "internal_document",
  "partner_material",
  "primary_publication",
  "clinical_guideline",
  "medical_institution",
  "other_external",
]);

export const cardStatus = pgEnum("card_status", [
  "draft",
  "pending_review",
  "approved",
  "rejected",
  "archived",
  /** A newer version replaced this one. Kept for history; never served. */
  "superseded",
]);

/**
 * How approved content may be used. Scientific validation (status=approved) is
 * independent of commercial authorization: only `commercial_authorized` content
 * may ever back promotional messaging, and it requires an explicit, separately
 * recorded commercial authorization.
 */
export const usageClassification = pgEnum("usage_classification", [
  "scientific_educational",
  "internal_operational",
  "commercial_authorized",
  "pending_review",
]);

export const difficultyLevel = pgEnum("difficulty_level", ["basic", "intermediate", "advanced"]);

export const cardOrigin = pgEnum("card_origin", ["ai_extraction", "manual", "research"]);

export const approvalAction = pgEnum("approval_action", [
  "submitted",
  "approved",
  "rejected",
  "commercially_authorized",
  "archived",
  "revalidated",
  "invalidated",
]);

/** Kind of content, which determines its validity policy (review/expiry period). */
export const contentType = pgEnum("content_type", [
  "scientific_evidence",
  "product_information",
  "commercial_message",
  "sop",
  "pricing",
]);

/**
 * Confidentiality of an uploaded document. `confidential` documents are not
 * sent to external AI providers unless processing has been authorized
 * (AI_CONFIDENTIAL_PROCESSING_APPROVED=true).
 */
export const documentConfidentiality = pgEnum("document_confidentiality", ["public", "internal", "confidential"]);

export const evidenceKind = pgEnum("evidence_kind", [
  "document_chunk",
  "bibliographic_reference",
  "external_source",
]);

export const jobKind = pgEnum("job_kind", ["document_ingestion", "card_indexing"]);

export const jobStatus = pgEnum("job_status", ["queued", "running", "succeeded", "failed", "cancelled"]);

export const researchRunStatus = pgEnum("research_run_status", [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

export const researchClaimStatus = pgEnum("research_claim_status", [
  "pending_review",
  "accepted",
  "rejected",
]);

export const referenceOrigin = pgEnum("reference_origin", [
  "extracted_from_document",
  "manual",
  "research",
]);
