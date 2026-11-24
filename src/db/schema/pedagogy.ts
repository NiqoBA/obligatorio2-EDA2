import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, tsz, updatedAt, contentScopeColumns } from "./_shared";
import { markets, organizations, users } from "./access";
import { products } from "./catalog";
import { knowledgeCards, knowledgeCardVersions } from "./knowledge";
import {
  activityKind,
  assessmentItemKind,
  attemptStatus,
  blueprintStatus,
  claimStatus,
  competencyKind,
  curriculumProposalStatus,
  difficultyLevel,
  evidenceResult,
  learningPlanRoute,
  learningPlanStatus,
  learningSessionKind,
  learningSessionStatus,
  masteryState,
  programStatus,
} from "./enums";

/* ─── Competencies (org-scoped catalog) ─── */

export const competencies = pgTable(
  "competencies",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    kind: competencyKind("kind").notNull(),
    description: text("description"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("competencies_org_key_uq").on(t.organizationId, t.key)],
);

/* ─── Learning programs (versioned) ─── */

export type PublishedPlanLayout = {
  phases: { order: number; title: string; description: string }[];
  complementaryCardIds: string[];
  slideEdits?: Record<string, { title?: string | null; hidden?: boolean }>;
  extraSlides?: { key: string; kind: "intro" | "transition"; afterKey: string; title: string }[];
  proposalId: string;
};

export const learningPrograms = pgTable(
  "learning_programs",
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
    /** BCP 47 field language, e.g. es-MX. */
    locale: text("locale").notNull().default("es-MX"),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    status: programStatus("status").notNull().default("draft"),
    publishedVersionId: uuid("published_version_id"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("learning_programs_org_slug_uq").on(t.organizationId, t.slug),
    index("learning_programs_scope_idx").on(t.organizationId, t.productId, t.marketId),
  ],
);

export const learningProgramVersions = pgTable(
  "learning_program_versions",
  {
    id: id(),
    programId: uuid("program_id")
      .notNull()
      .references(() => learningPrograms.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    status: programStatus("status").notNull().default("draft"),
    changelog: text("changelog"),
    /**
     * Plan mode: the published plan's layout (phase texts, complementary material, slide titles /
     * hidden). NULL for versions published card by card.
     */
    planLayout: jsonb("plan_layout").$type<PublishedPlanLayout | null>(),
    publishedAt: tsz("published_at"),
    publishedById: uuid("published_by_id").references(() => users.id, { onDelete: "set null" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("lpv_program_version_uq").on(t.programId, t.versionNumber)],
);

export const learningPhases = pgTable(
  "learning_phases",
  {
    id: id(),
    programVersionId: uuid("program_version_id")
      .notNull()
      .references(() => learningProgramVersions.id, { onDelete: "cascade" }),
    orderIndex: integer("order_index").notNull(),
    code: text("code").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    /** Template phases are structural only — not scientific content. */
    isTemplate: boolean("is_template").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("learning_phases_version_order_uq").on(t.programVersionId, t.orderIndex)],
);

export const learningObjectives = pgTable(
  "learning_objectives",
  {
    id: id(),
    phaseId: uuid("phase_id")
      .notNull()
      .references(() => learningPhases.id, { onDelete: "cascade" }),
    orderIndex: integer("order_index").notNull(),
    code: text("code").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    competencyId: uuid("competency_id").references(() => competencies.id, { onDelete: "set null" }),
    difficulty: difficultyLevel("difficulty").notNull().default("basic"),
    /** True when backed by at least one approved card link. */
    contentBacked: boolean("content_backed").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("learning_objectives_phase_order_uq").on(t.phaseId, t.orderIndex)],
);

export const objectivePrerequisites = pgTable(
  "objective_prerequisites",
  {
    id: id(),
    objectiveId: uuid("objective_id")
      .notNull()
      .references(() => learningObjectives.id, { onDelete: "cascade" }),
    prerequisiteObjectiveId: uuid("prerequisite_objective_id")
      .notNull()
      .references(() => learningObjectives.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("obj_prereq_uq").on(t.objectiveId, t.prerequisiteObjectiveId),
    check("obj_prereq_no_self", sql`${t.objectiveId} <> ${t.prerequisiteObjectiveId}`),
  ],
);

export const objectiveCardLinks = pgTable(
  "objective_card_links",
  {
    id: id(),
    objectiveId: uuid("objective_id")
      .notNull()
      .references(() => learningObjectives.id, { onDelete: "cascade" }),
    cardId: uuid("card_id")
      .notNull()
      .references(() => knowledgeCards.id, { onDelete: "restrict" }),
    cardVersionId: uuid("card_version_id").references(() => knowledgeCardVersions.id, { onDelete: "set null" }),
    required: boolean("required").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("obj_card_uq").on(t.objectiveId, t.cardId)],
);

/* ─── Assessment blueprints & items ─── */

export const assessmentBlueprints = pgTable(
  "assessment_blueprints",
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
    locale: text("locale").notNull().default("es-MX"),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    kind: text("kind").notNull().default("diagnostic"),
    status: blueprintStatus("status").notNull().default("draft"),
    publishedVersionId: uuid("published_version_id"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("assessment_blueprints_org_slug_uq").on(t.organizationId, t.slug)],
);

export const assessmentBlueprintVersions = pgTable(
  "assessment_blueprint_versions",
  {
    id: id(),
    blueprintId: uuid("blueprint_id")
      .notNull()
      .references(() => assessmentBlueprints.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    status: blueprintStatus("status").notNull().default("draft"),
    publishedAt: tsz("published_at"),
    publishedById: uuid("published_by_id").references(() => users.id, { onDelete: "set null" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("abv_blueprint_version_uq").on(t.blueprintId, t.versionNumber)],
);

export const assessmentItems = pgTable(
  "assessment_items",
  {
    id: id(),
    blueprintVersionId: uuid("blueprint_version_id")
      .notNull()
      .references(() => assessmentBlueprintVersions.id, { onDelete: "cascade" }),
    orderIndex: integer("order_index").notNull(),
    competencyId: uuid("competency_id")
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
    kind: assessmentItemKind("kind").notNull(),
    prompt: text("prompt").notNull(),
    /** Options for MCQ / multi-select: [{ id, label }]. */
    options: jsonb("options").$type<{ id: string; label: string }[]>().notNull().default([]),
    /** Correct option id(s) or short-answer rubric notes — never shown during attempt. */
    scoring: jsonb("scoring")
      .$type<{ correctOptionIds?: string[]; keywords?: string[]; notes?: string }>()
      .notNull()
      .default({}),
    /** Optional approved card / source backing (null = conceptual foundation item). */
    sourceCardId: uuid("source_card_id").references(() => knowledgeCards.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("assessment_items_version_order_uq").on(t.blueprintVersionId, t.orderIndex)],
);

export const assessmentAttempts = pgTable(
  "assessment_attempts",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    blueprintVersionId: uuid("blueprint_version_id")
      .notNull()
      .references(() => assessmentBlueprintVersions.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    status: attemptStatus("status").notNull().default("in_progress"),
    /** Isolated from official metrics when true. */
    isDemo: boolean("is_demo").notNull().default(false),
    startedAt: tsz("started_at").notNull().defaultNow(),
    completedAt: tsz("completed_at"),
    /** Snapshot of item order at start (immutable for the attempt). */
    itemOrder: jsonb("item_order").$type<string[]>().notNull().default([]),
    overallScore: real("overall_score"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("assessment_attempts_user_idx").on(t.userId, t.status),
    index("assessment_attempts_scope_idx").on(t.organizationId, t.productId, t.marketId),
  ],
);

export const assessmentAnswers = pgTable(
  "assessment_answers",
  {
    id: id(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => assessmentAttempts.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => assessmentItems.id, { onDelete: "restrict" }),
    /** Null / empty = unanswered. */
    selectedOptionIds: jsonb("selected_option_ids").$type<string[]>().notNull().default([]),
    freeText: text("free_text"),
    answeredAt: tsz("answered_at"),
    isCorrect: boolean("is_correct"),
    skipped: boolean("skipped").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("assessment_answers_attempt_item_uq").on(t.attemptId, t.itemId)],
);

export const assessmentCompetencyScores = pgTable(
  "assessment_competency_scores",
  {
    id: id(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => assessmentAttempts.id, { onDelete: "cascade" }),
    competencyId: uuid("competency_id")
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
    /** Null when the competency was not assessed in this attempt. */
    score: real("score"),
    itemsAsked: integer("items_asked").notNull().default(0),
    itemsCorrect: integer("items_correct").notNull().default(0),
    itemsUnanswered: integer("items_unanswered").notNull().default(0),
    proposedMastery: masteryState("proposed_mastery").notNull().default("not_assessed"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("acs_attempt_comp_uq").on(t.attemptId, t.competencyId)],
);

/* ─── Learning plans, sessions, evidence ─── */

export const learningPlans = pgTable(
  "learning_plans",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    programVersionId: uuid("program_version_id")
      .notNull()
      .references(() => learningProgramVersions.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    diagnosticAttemptId: uuid("diagnostic_attempt_id").references(() => assessmentAttempts.id, {
      onDelete: "set null",
    }),
    route: learningPlanRoute("route").notNull(),
    status: learningPlanStatus("status").notNull().default("active"),
    isDemo: boolean("is_demo").notNull().default(false),
    /** Ordered objective ids eligible for this plan. */
    objectiveQueue: jsonb("objective_queue").$type<string[]>().notNull().default([]),
    currentObjectiveId: uuid("current_objective_id").references(() => learningObjectives.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("learning_plans_user_status_idx").on(t.userId, t.status)],
);

export const learningSessions = pgTable(
  "learning_sessions",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    planId: uuid("plan_id").references(() => learningPlans.id, { onDelete: "set null" }),
    kind: learningSessionKind("kind").notNull().default("coach"),
    status: learningSessionStatus("status").notNull().default("active"),
    isDemo: boolean("is_demo").notNull().default(false),
    activeObjectiveId: uuid("active_objective_id").references(() => learningObjectives.id, {
      onDelete: "set null",
    }),
    startedAt: tsz("started_at").notNull().defaultNow(),
    endedAt: tsz("ended_at"),
    summary: jsonb("summary").$type<Record<string, unknown>>(),
    /** «Coach» conversations (kind consult): product × market they were asked in (no plan). */
    productId: uuid("product_id").references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id").references(() => markets.id, { onDelete: "restrict" }),
    title: text("title"),
    lastMessageAt: tsz("last_message_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("learning_sessions_user_status_idx").on(t.userId, t.status),
    index("learning_sessions_user_scope_idx").on(t.userId, t.kind, t.productId, t.marketId, t.lastMessageAt),
  ],
);

export const learningMessages = pgTable(
  "learning_messages",
  {
    id: id(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => learningSessions.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // user | coach | system
    content: text("content").notNull(),
    /** Structured coach action payload (validated). */
    action: jsonb("action").$type<Record<string, unknown>>(),
    citations: jsonb("citations").$type<Record<string, unknown>[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [index("learning_messages_session_idx").on(t.sessionId, t.createdAt)],
);

export const learningActivities = pgTable(
  "learning_activities",
  {
    id: id(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => learningSessions.id, { onDelete: "cascade" }),
    objectiveId: uuid("objective_id").references(() => learningObjectives.id, { onDelete: "set null" }),
    kind: activityKind("kind").notNull(),
    prompt: text("prompt"),
    response: text("response"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("learning_activities_session_idx").on(t.sessionId)],
);

export const competencyEvidence = pgTable(
  "competency_evidence",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    competencyId: uuid("competency_id")
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
    objectiveId: uuid("objective_id").references(() => learningObjectives.id, { onDelete: "set null" }),
    sessionId: uuid("session_id").references(() => learningSessions.id, { onDelete: "set null" }),
    attemptId: uuid("attempt_id").references(() => assessmentAttempts.id, { onDelete: "set null" }),
    criterion: text("criterion").notNull(),
    prompt: text("prompt").notNull(),
    response: text("response").notNull(),
    result: evidenceResult("result").notNull(),
    helped: boolean("helped").notNull().default(false),
    isDemo: boolean("is_demo").notNull().default(false),
    /** LLM proposal before rule application (audit). */
    llmProposal: jsonb("llm_proposal").$type<Record<string, unknown>>(),
    sourceRefs: jsonb("source_refs").$type<Record<string, unknown>[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [index("competency_evidence_user_comp_idx").on(t.userId, t.competencyId)],
);

export const competencyMastery = pgTable(
  "competency_mastery",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    competencyId: uuid("competency_id")
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    state: masteryState("state").notNull().default("not_assessed"),
    isDemo: boolean("is_demo").notNull().default(false),
    lastEvidenceId: uuid("last_evidence_id").references(() => competencyEvidence.id, {
      onDelete: "set null",
    }),
    updatedAt: updatedAt(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("competency_mastery_scope_uq").on(
      t.userId,
      t.competencyId,
      t.productId,
      t.marketId,
      t.isDemo,
    ),
  ],
);

export const objectiveProgress = pgTable(
  "objective_progress",
  {
    id: id(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => learningPlans.id, { onDelete: "cascade" }),
    objectiveId: uuid("objective_id")
      .notNull()
      .references(() => learningObjectives.id, { onDelete: "cascade" }),
    state: text("state").notNull().default("pending"), // pending | in_progress | completed | skipped_check
    evidenceCount: integer("evidence_count").notNull().default(0),
    completedAt: tsz("completed_at"),
    updatedAt: updatedAt(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("objective_progress_plan_obj_uq").on(t.planId, t.objectiveId)],
);

/* ─── Commercial claims (phrase-level authorization) ─── */

export const commercialClaims = pgTable(
  "commercial_claims",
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
    /** Field language for this exact approved wording. */
    locale: text("locale").notNull().default("es-MX"),
    claimCode: text("claim_code").notNull(),
    exactText: text("exact_text").notNull(),
    allowedContext: text("allowed_context"),
    mandatoryLimitations: text("mandatory_limitations"),
    sourceCardId: uuid("source_card_id").references(() => knowledgeCards.id, { onDelete: "set null" }),
    sourceCardVersionId: uuid("source_card_version_id").references(() => knowledgeCardVersions.id, {
      onDelete: "set null",
    }),
    sourceSection: text("source_section"),
    status: claimStatus("status").notNull().default("draft"),
    versionNumber: integer("version_number").notNull().default(1),
    approvedById: uuid("approved_by_id").references(() => users.id, { onDelete: "set null" }),
    approvedAt: tsz("approved_at"),
    expiresAt: tsz("expires_at"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("commercial_claims_code_version_uq").on(
      t.organizationId,
      t.claimCode,
      t.versionNumber,
    ),
    index("commercial_claims_scope_idx").on(t.organizationId, t.productId, t.marketId, t.locale, t.status),
  ],
);

/* ─── Curriculum generation proposals ─── */

export const curriculumProposals = pgTable(
  "curriculum_proposals",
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
    programId: uuid("program_id").references(() => learningPrograms.id, { onDelete: "set null" }),
    status: curriculumProposalStatus("status").notNull().default("draft"),
    proposal: jsonb("proposal").$type<Record<string, unknown>>().notNull().default({}),
    gaps: jsonb("gaps").$type<string[]>().notNull().default([]),
    cardIdsUsed: jsonb("card_ids_used").$type<string[]>().notNull().default([]),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    reviewedById: uuid("reviewed_by_id").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: tsz("reviewed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("curriculum_proposals_scope_idx").on(t.organizationId, t.productId, t.marketId)],
);

/**
 * Self-paced study of the lesson material (approved cards linked to an objective).
 * Reading ≠ mastery: this table only records that the representative opened / marked a card
 * as studied. Mastery stays in objective_progress + competency_evidence (evaluation-based).
 */
export const cardStudyProgress = pgTable(
  "card_study_progress",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => learningPlans.id, { onDelete: "cascade" }),
    objectiveId: uuid("objective_id")
      .notNull()
      .references(() => learningObjectives.id, { onDelete: "cascade" }),
    cardId: uuid("card_id")
      .notNull()
      .references(() => knowledgeCards.id, { onDelete: "cascade" }),
    /** Version read (traceability: what content was studied). */
    cardVersionId: uuid("card_version_id").references(() => knowledgeCardVersions.id, { onDelete: "set null" }),
    /** opened | studied */
    status: text("status").notNull().default("opened"),
    firstOpenedAt: tsz("first_opened_at").notNull().default(sql`now()`),
    studiedAt: tsz("studied_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("card_study_progress_uq").on(t.planId, t.objectiveId, t.cardId),
    index("card_study_progress_user_idx").on(t.userId, t.planId),
    check("card_study_progress_status_chk", sql`${t.status} in ('opened', 'studied')`),
  ],
);

/**
 * Last slide viewed of a study presentation (phase or complementary material), per plan. Only a
 * reading position to resume: it never changes study status or mastery.
 */
export const studyPresentationProgress = pgTable(
  "study_presentation_progress",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => learningPlans.id, { onDelete: "cascade" }),
    /** e.g. "phase:0" or "complementary". */
    presentationKey: text("presentation_key").notNull(),
    /** Stable slide key (cover, obj:<id>, card:<id>:<n>, end). */
    slideKey: text("slide_key").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("study_presentation_progress_uq").on(t.planId, t.presentationKey)],
);
