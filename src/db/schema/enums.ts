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
  "needs_attention", // format/OCR/extractor missing or low-quality extraction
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

/** manager = knowledge given by the manager in the Asistente (plan mode), with a manager_statement quote. */
export const cardOrigin = pgEnum("card_origin", ["ai_extraction", "manual", "research", "manager"]);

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
  /** Verbatim words of the manager (Asistente), with who and when. */
  "manager_statement",
]);

export const jobKind = pgEnum("job_kind", [
  "document_ingestion",
  "card_indexing",
  "batch_classify",
  "batch_consolidate",
  "batch_conflict_scan",
]);

/* ─── Sprint 3.5: import batches ─── */

export const importBatchStatus = pgEnum("import_batch_status", [
  "draft",
  "uploading",
  "queued",
  "processing",
  "ready_for_consolidation",
  "consolidating",
  "pending_review",
  "completed",
  "cancelled",
  "failed",
]);

export const importItemStage = pgEnum("import_item_stage", [
  "uploaded",
  "validating",
  "classifying",
  "extracting",
  "analyzing",
  "ready_for_consolidation",
  "consolidating",
  "pending_review",
  "completed",
  "failed",
  "cancelled",
  "needs_attention",
  "duplicate_exact",
]);

export const consolidationStatus = pgEnum("consolidation_status", [
  "proposed",
  "accepted",
  "edited",
  "rejected",
  "merged",
  "split",
]);

export const consolidationRunStatus = pgEnum("consolidation_run_status", [
  "planning",
  "running",
  "completed",
  "partial",
  "failed",
  "cancelled",
]);

export const consolidationGroupStatus = pgEnum("consolidation_group_status", [
  "pending",
  "processing",
  "completed",
  "failed",
  "deferred_budget",
  "skipped",
]);

export const knowledgeConflictStatus = pgEnum("knowledge_conflict_status", [
  "open",
  "resolved",
  "dismissed",
]);

export const knowledgeConflictKind = pgEnum("knowledge_conflict_kind", [
  "different_figures",
  "different_population",
  "indication_mismatch",
  "outdated_vs_newer",
  "commercial_exceeds_evidence",
  "cross_market_terms",
  "methodological_difference",
  "other",
]);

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

/* ─── Sprint 2: pedagogy / assessment ─── */

export const programStatus = pgEnum("program_status", ["draft", "pending_review", "published", "archived"]);

export const competencyKind = pgEnum("competency_kind", ["scientific", "commercial"]);

export const masteryState = pgEnum("mastery_state", [
  "not_assessed",
  "needs_foundation",
  "developing",
  "proficient",
  "advanced",
]);

export const assessmentItemKind = pgEnum("assessment_item_kind", [
  "multiple_choice",
  "multi_select",
  "short_answer",
  "clinical_case",
]);

export const blueprintStatus = pgEnum("blueprint_status", ["draft", "published", "archived"]);

export const attemptStatus = pgEnum("attempt_status", ["in_progress", "completed", "abandoned"]);

export const learningPlanRoute = pgEnum("learning_plan_route", ["personalized", "from_scratch"]);

export const learningPlanStatus = pgEnum("learning_plan_status", ["active", "completed", "superseded"]);

/** consult = «Coach» general (menú lateral): consulta sin plan; nunca cambia el progreso. */
export const learningSessionKind = pgEnum("learning_session_kind", ["coach", "diagnostic", "practice", "consult"]);

export const learningSessionStatus = pgEnum("learning_session_status", [
  "active",
  "paused",
  "completed",
  "abandoned",
]);

export const activityKind = pgEnum("activity_kind", [
  "explanation",
  "question",
  "exercise",
  "summary",
  "free_question",
  "resource",
]);

export const evidenceResult = pgEnum("evidence_result", [
  "correct",
  "partial",
  "incorrect",
  "incomplete",
  "critical_error",
]);

export const claimStatus = pgEnum("claim_status", ["draft", "approved", "expired", "revoked"]);

export const curriculumProposalStatus = pgEnum("curriculum_proposal_status", [
  "draft",
  "pending_review",
  "accepted",
  "rejected",
]);

/* ─── Sprint 3: medical roleplay ─── */

export const scenarioStatus = pgEnum("scenario_status", ["draft", "published", "archived"]);

export const scenarioMode = pgEnum("scenario_mode", ["practice", "evaluated"]);

export const physicianAttitude = pgEnum("physician_attitude", [
  "receptive",
  "neutral",
  "skeptical",
  "resistant",
  "hostile",
]);

export const roleplaySessionStatus = pgEnum("roleplay_session_status", [
  "active",
  "paused",
  "completed",
  "abandoned",
]);

export const roleplaySpeaker = pgEnum("roleplay_speaker", ["physician", "representative", "system"]);

export const rubricCriterionResult = pgEnum("rubric_criterion_result", [
  "demonstrated",
  "partial",
  "incorrect",
  "incomplete",
]);

export const complianceGate = pgEnum("compliance_gate", ["pass", "fail", "incomplete"]);

export const readinessProvisional = pgEnum("readiness_provisional", [
  "not_ready",
  "needs_practice",
  "provisionally_ready",
  "incomplete_evidence",
]);
