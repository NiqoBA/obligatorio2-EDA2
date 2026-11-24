import {
  boolean,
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
import { knowledgeCards } from "./knowledge";
import { competencies, learningObjectives } from "./pedagogy";
import {
  complianceGate,
  difficultyLevel,
  physicianAttitude,
  readinessProvisional,
  roleplaySessionStatus,
  roleplaySpeaker,
  rubricCriterionResult,
  scenarioMode,
  scenarioStatus,
} from "./enums";

/** Snapshot of public scenario fields shown to the representative before/during a visit. */
export type ScenarioPublicConfig = {
  specialty: string;
  physicianDisplayName: string;
  physicianInitials: string;
  personalitySummary: string;
  consultationContext: string;
  priorProductKnowledge: string;
  initialAttitude: string;
  explicitNeeds: string[];
  /** Primary visit objective (contextual). */
  visitObjective: string;
  /** Secondary objectives that also count as success. */
  secondaryObjectives?: string[];
  /** Explicit success conditions for this scenario. */
  successConditions?: string[];
  /** Scenario limitations visible to the rep (e.g. no approved cards). */
  scenarioLimitations?: string[];
  /** Dimension keys that this scenario can fairly evaluate when sources exist. */
  evaluableDimensionKeys?: string[];
  estimatedMinutes: number;
  barriersVisible: string[];
};

/** Hidden coach/physician config — never exposed via representative APIs. */
export type ScenarioHiddenConfig = {
  personalityInternal: string;
  hiddenNeeds: string[];
  hiddenObjections: string[];
  adoptionBarriers: string[];
  knowledgeLimits: string[];
  acceptableOutcomes: string[];
  systemGuardrails: string[];
};

/** Practice-voice configuration of a scenario (null/disabled = chat only). */
export type ScenarioVoiceConfig = {
  enabled: boolean;
  /** Realtime voice id (e.g. "marin"). */
  voice: string;
};

/** A dubious transcription of a term that changes scientific meaning (voice turns only). */
export type VoiceUncertainTerm = {
  term: string;
  heard: string;
  /** True when the misheard form could change the meaning of a scientific statement. */
  ambiguous: boolean;
  note: string;
};

/** Voice metadata of a confirmed turn. Audio itself is never stored. */
export type VoiceTurnMeta = {
  /** Provider conversation item id (dedupe key per session). */
  itemId: string;
  segmentId: string;
  /** Epoch ms (client clock) when the turn started / ended being spoken or played. */
  startedAt: number | null;
  endedAt: number | null;
  /** The physician was cut off by the representative. */
  interrupted: boolean;
  /** Not everything in `content` can be verified as heard/transcribed. */
  incomplete: boolean;
  /** End of representative speech → start of physician audio (ms). Physician turns only. */
  latencyMs: number | null;
  /** End of representative speech → first audible physician audio on the device (ms). */
  audibleLatencyMs?: number | null;
  /** Audio actually played before an interruption (ms), when the provider reported it. */
  playedMs?: number | null;
  uncertainTerms: VoiceUncertainTerm[];
};

export type RubricDimensionDef = {
  key: string;
  label: string;
  weight: number;
  description: string;
  /** When true, ops dimension may score incomplete if scenario lacks ops opportunities. */
  requiresScenarioOpportunity?: boolean;
  /** Mandatory dims block definitive overall when incomplete. Default true. */
  mandatory?: boolean;
};

export type PhysicianStateSnapshot = {
  interest: number;
  trust: number;
  comprehension: number;
  activeObjections: string[];
  resolvedObjections: string[];
  pendingBarriers: string[];
  discoveredInfo: string[];
  nextStepWillingness: number;
  attitude: string;
  notes: string[];
  /** What the representative has explained so far (physician comprehension grows only from this). */
  learnedFromRep?: string[];
  /** Dynamic objection tracking (pending / partially addressed / resolved / reopened). */
  objections?: {
    id: string;
    text: string;
    scientific: boolean;
    kind?: "scientific" | "communication" | "operational" | "economic" | "other";
    status: "pending" | "partially_addressed" | "resolved" | "reopened";
    needsEvidence: boolean;
    history: {
      turn: number;
      from: "pending" | "partially_addressed" | "resolved" | "reopened";
      to: "pending" | "partially_addressed" | "resolved" | "reopened";
      reason: string;
    }[];
  }[];
};

export const roleplayScenarios = pgTable(
  "roleplay_scenarios",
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
    status: scenarioStatus("status").notNull().default("draft"),
    publishedVersionId: uuid("published_version_id"),
    voiceConfig: jsonb("voice_config").$type<ScenarioVoiceConfig | null>(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("roleplay_scenarios_org_slug_uq").on(t.organizationId, t.slug),
    index("roleplay_scenarios_scope_idx").on(t.organizationId, t.productId, t.marketId),
  ],
);

export const roleplayScenarioVersions = pgTable(
  "roleplay_scenario_versions",
  {
    id: id(),
    scenarioId: uuid("scenario_id")
      .notNull()
      .references(() => roleplayScenarios.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    status: scenarioStatus("status").notNull().default("draft"),
    mode: scenarioMode("mode").notNull().default("practice"),
    difficulty: difficultyLevel("difficulty").notNull().default("basic"),
    publicConfig: jsonb("public_config").$type<ScenarioPublicConfig>().notNull(),
    hiddenConfig: jsonb("hidden_config").$type<ScenarioHiddenConfig>().notNull(),
    rubric: jsonb("rubric").$type<{ dimensions: RubricDimensionDef[]; criticalErrorKeys: string[] }>().notNull(),
    competencyIds: jsonb("competency_ids").$type<string[]>().notNull().default([]),
    approvedCardIds: jsonb("approved_card_ids").$type<string[]>().notNull().default([]),
    changelog: text("changelog"),
    publishedAt: tsz("published_at"),
    publishedById: uuid("published_by_id").references(() => users.id, { onDelete: "set null" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("rsv_scenario_version_uq").on(t.scenarioId, t.versionNumber)],
);

export const roleplaySessions = pgTable(
  "roleplay_sessions",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scenarioVersionId: uuid("scenario_version_id")
      .notNull()
      .references(() => roleplayScenarioVersions.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "restrict" }),
    mode: scenarioMode("mode").notNull(),
    status: roleplaySessionStatus("status").notNull().default("active"),
    isDemo: boolean("is_demo").notNull().default(false),
    /** Explicit coaching pause — never injected as physician speech. */
    hintPaused: boolean("hint_paused").notNull().default(false),
    physicianState: jsonb("physician_state").$type<PhysicianStateSnapshot>().notNull(),
    startedAt: tsz("started_at").notNull().defaultNow(),
    endedAt: tsz("ended_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("roleplay_sessions_user_status_idx").on(t.userId, t.status),
    index("roleplay_sessions_scope_idx").on(t.organizationId, t.productId, t.marketId),
  ],
);

export const roleplayMessages = pgTable(
  "roleplay_messages",
  {
    id: id(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => roleplaySessions.id, { onDelete: "cascade" }),
    turnIndex: integer("turn_index").notNull(),
    speaker: roleplaySpeaker("speaker").notNull(),
    content: text("content").notNull(),
    modality: text("modality").notNull().default("text"), // text | voice
    assisted: boolean("assisted").notNull().default(false),
    physicianStateAfter: jsonb("physician_state_after").$type<PhysicianStateSnapshot | null>(),
    citations: jsonb("citations").$type<{ cardId?: string; title?: string; excerpt?: string; usedByModel?: boolean }[]>().notNull().default([]),
    voiceMeta: jsonb("voice_meta").$type<VoiceTurnMeta | null>(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("roleplay_messages_session_turn_uq").on(t.sessionId, t.turnIndex),
    index("roleplay_messages_session_idx").on(t.sessionId),
  ],
);

/** Session events of a voice visit (segments, mic, disconnects, state tool calls, usage). */
export const roleplayVoiceEvents = pgTable(
  "roleplay_voice_events",
  {
    id: id(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => roleplaySessions.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    segmentId: text("segment_id").notNull(),
    /** Idempotency key (unique per session): a resent or replayed event is stored once. */
    eventKey: text("event_key").notNull(),
    type: text("type").notNull(),
    itemId: text("item_id"),
    turnIndex: integer("turn_index"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: tsz("occurred_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("roleplay_voice_events_key_uq").on(t.sessionId, t.eventKey),
    index("roleplay_voice_events_session_idx").on(t.sessionId, t.occurredAt),
  ],
);

export type CriterionScoreRow = {
  key: string;
  label: string;
  weight: number;
  score: number | null;
  result: "demonstrated" | "partial" | "incorrect" | "incomplete";
  evidence: { turnIndex: number; excerpt: string; note: string }[];
  whatMet: string;
  whatMissing: string;
  /** Opportunity/source-aware status (hotfix Sprint 3). */
  criterionStatus?:
    | "not_observed"
    | "source_unavailable"
    | "demonstrated"
    | "partial"
    | "incorrect"
    | "critical_error";
  incompleteReason?: string | null;
  opportunityPresent?: boolean;
  sourceAvailable?: boolean;
  /** Approved fragments used to verify this criterion (scientific dimensions, v2 evaluations). */
  sources?: { ref: string; cardId: string; cardVersionId: string; title: string; verdicts: string[] }[];
};

export const roleplayEvaluations = pgTable(
  "roleplay_evaluations",
  {
    id: id(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => roleplaySessions.id, { onDelete: "cascade" }),
    scenarioVersionId: uuid("scenario_version_id")
      .notNull()
      .references(() => roleplayScenarioVersions.id, { onDelete: "restrict" }),
    overallScore: real("overall_score"),
    dimensionScores: jsonb("dimension_scores").$type<CriterionScoreRow[]>().notNull().default([]),
    strengths: jsonb("strengths").$type<string[]>().notNull().default([]),
    weaknesses: jsonb("weaknesses").$type<string[]>().notNull().default([]),
    objectionsHandled: jsonb("objections_handled").$type<string[]>().notNull().default([]),
    objectionsPending: jsonb("objections_pending").$type<string[]>().notNull().default([]),
    criticalErrors: jsonb("critical_errors").$type<{ key: string; turnIndex: number; excerpt: string; note: string }[]>().notNull().default([]),
    complianceGate: complianceGate("compliance_gate").notNull().default("incomplete"),
    readinessProvisional: readinessProvisional("readiness_provisional").notNull().default("incomplete_evidence"),
    visitSummary: text("visit_summary"),
    observableOutcome: text("observable_outcome"),
    coachRecommendations: jsonb("coach_recommendations")
      .$type<{ objectiveId?: string; objectiveTitle?: string; cardId?: string; reason: string }[]>()
      .notNull()
      .default([]),
    llmRaw: jsonb("llm_raw").$type<Record<string, unknown>>(),
    isOfficial: boolean("is_official").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("roleplay_evaluations_session_uq").on(t.sessionId)],
);

/** Optional link: evaluation recommendation → learning objective (audit). */
export const roleplayCoachLinks = pgTable(
  "roleplay_coach_links",
  {
    id: id(),
    evaluationId: uuid("evaluation_id")
      .notNull()
      .references(() => roleplayEvaluations.id, { onDelete: "cascade" }),
    objectiveId: uuid("objective_id").references(() => learningObjectives.id, { onDelete: "set null" }),
    cardId: uuid("card_id").references(() => knowledgeCards.id, { onDelete: "set null" }),
    competencyId: uuid("competency_id").references(() => competencies.id, { onDelete: "set null" }),
    reason: text("reason").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("roleplay_coach_links_eval_idx").on(t.evaluationId)],
);
