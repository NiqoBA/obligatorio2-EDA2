/**
 * Pure contracts of the manager assistant (no I/O) — unit-testable.
 *
 * The conversational model only PROPOSES structured parameters. Everything here validates and
 * normalizes them before any Trainer service is called; identities, organization, product,
 * market and permissions are resolved on the server, never taken from the model.
 */
import { z } from "zod";

export const ATTITUDES = ["receptive", "neutral", "skeptical", "resistant", "hostile"] as const;
export const DIFFICULTIES = ["basic", "intermediate", "advanced"] as const;
export const MODES = ["practice", "evaluated"] as const;
export const CONFIDENTIALITY = ["public", "internal", "confidential"] as const;
export type Confidentiality = (typeof CONFIDENTIALITY)[number];

const line = z.string().max(400);
const list = z.array(line).max(12);

/**
 * Scenario proposal: the fields the CURRENT scenario model accepts (public briefing, physician
 * profile, hidden objections, criteria). Strict (every key present) so it doubles as the
 * model's Structured Output; empty string = not decided yet.
 */
export const scenarioProposalSchema = z.object({
  title: z.string().max(200),
  description: z.string().max(2000),
  mode: z.enum(MODES),
  difficulty: z.enum(DIFFICULTIES),
  specialty: z.string().max(120),
  physicianDisplayName: z.string().max(120),
  physicianInitials: z.string().max(8),
  initialAttitude: z.enum(ATTITUDES),
  personalitySummary: z.string().max(2000),
  consultationContext: z.string().max(4000),
  priorProductKnowledge: z.string().max(2000),
  visitObjective: z.string().max(1000),
  explicitNeeds: list,
  secondaryObjectives: z.array(line).max(8),
  successConditions: z.array(line).max(8),
  scenarioLimitations: z.array(line).max(8),
  barriersVisible: z.array(line).max(8),
  estimatedMinutes: z.number().int().min(5).max(90),
  personalityInternal: z.string().max(4000),
  hiddenNeeds: list,
  hiddenObjections: list,
  adoptionBarriers: list,
  knowledgeLimits: list,
  acceptableOutcomes: list,
  systemGuardrails: list,
});
export type ScenarioProposal = z.infer<typeof scenarioProposalSchema>;

/** Required by the scenario service (createScenarioSchema min(1)). */
export const REQUIRED_SCENARIO_FIELDS = [
  "title",
  "specialty",
  "physicianDisplayName",
  "physicianInitials",
  "personalitySummary",
  "consultationContext",
  "visitObjective",
  "personalityInternal",
] as const satisfies readonly (keyof ScenarioProposal)[];

export const SCENARIO_FIELD_LABEL: Record<(typeof REQUIRED_SCENARIO_FIELDS)[number], string> = {
  title: "nombre del escenario",
  specialty: "especialidad",
  physicianDisplayName: "nombre del cliente",
  physicianInitials: "iniciales",
  personalitySummary: "perfil visible",
  consultationContext: "briefing (contexto de la consulta)",
  visitObjective: "objetivo de la visita",
  personalityInternal: "personalidad interna (oculta)",
};

export function missingScenarioFields(p: ScenarioProposal): (typeof REQUIRED_SCENARIO_FIELDS)[number][] {
  return REQUIRED_SCENARIO_FIELDS.filter((k) => !String(p[k] ?? "").trim());
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const cleanList = (xs: string[]) => [...new Set(xs.map(clean).filter(Boolean))];

/** Trim, dedupe lists and derive initials when absent. Never invents content. */
export function normalizeProposal(p: ScenarioProposal): ScenarioProposal {
  const out = { ...p };
  for (const k of Object.keys(out) as (keyof ScenarioProposal)[]) {
    const v = out[k];
    if (typeof v === "string") (out as Record<string, unknown>)[k] = k === "consultationContext" || k === "personalityInternal" || k === "description" ? v.trim() : clean(v);
    else if (Array.isArray(v)) (out as Record<string, unknown>)[k] = cleanList(v);
  }
  if (!out.physicianInitials && out.physicianDisplayName) out.physicianInitials = initialsOf(out.physicianDisplayName);
  return out;
}

export function initialsOf(name: string): string {
  const words = name
    .replace(/^(dra?\.?|doctora?)\s+/i, "")
    .split(/\s+/)
    .filter(Boolean);
  return (words.map((w) => w[0]!.toUpperCase()).join("").slice(0, 3) || "MD").slice(0, 8);
}

export function emptyProposal(): ScenarioProposal {
  return {
    title: "",
    description: "",
    mode: "practice",
    difficulty: "intermediate",
    specialty: "",
    physicianDisplayName: "",
    physicianInitials: "",
    initialAttitude: "neutral",
    personalitySummary: "",
    consultationContext: "",
    priorProductKnowledge: "",
    visitObjective: "",
    explicitNeeds: [],
    secondaryObjectives: [],
    successConditions: [],
    scenarioLimitations: [],
    barriersVisible: [],
    estimatedMinutes: 15,
    personalityInternal: "",
    hiddenNeeds: [],
    hiddenObjections: [],
    adoptionBarriers: [],
    knowledgeLimits: [],
    acceptableOutcomes: [],
    systemGuardrails: [],
  };
}

/** Deterministic slug: a retry after a partial failure finds the same scenario instead of a copy. */
export function scenarioSlug(title: string, artifactId: string): string {
  const base = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return `${base || "escenario"}-${artifactId.replace(/-/g, "").slice(0, 8)}`;
}

/** Shape accepted by createScenario / updateDraftVersion (the same service as the form). */
export function toScenarioServiceInput(p: ScenarioProposal) {
  return {
    title: p.title,
    description: p.description || undefined,
    mode: p.mode,
    difficulty: p.difficulty,
    publicConfig: {
      specialty: p.specialty,
      physicianDisplayName: p.physicianDisplayName,
      physicianInitials: p.physicianInitials,
      personalitySummary: p.personalitySummary,
      consultationContext: p.consultationContext,
      priorProductKnowledge: p.priorProductKnowledge,
      initialAttitude: p.initialAttitude,
      explicitNeeds: p.explicitNeeds,
      visitObjective: p.visitObjective,
      secondaryObjectives: p.secondaryObjectives,
      successConditions: p.successConditions,
      scenarioLimitations: p.scenarioLimitations,
      evaluableDimensionKeys: [] as string[],
      estimatedMinutes: p.estimatedMinutes,
      barriersVisible: p.barriersVisible,
    },
    hiddenConfig: {
      personalityInternal: p.personalityInternal,
      hiddenNeeds: p.hiddenNeeds,
      hiddenObjections: p.hiddenObjections,
      adoptionBarriers: p.adoptionBarriers,
      knowledgeLimits: p.knowledgeLimits,
      acceptableOutcomes: p.acceptableOutcomes,
      systemGuardrails: p.systemGuardrails,
    },
  };
}

// ── Model turn (Structured Output) ─────────────────────────────────────────────

/**
 * One assistant turn. `reply` is FIRST so it can be streamed while the rest is generated.
 * The model never sends database ids: `scopeKey` is one of the opaque keys listed in the prompt
 * (validated against the actor's accessible scopes) and `scenarioTarget` is resolved by the server.
 */
/**
 * One change to the training plan (plan-mode products). The model refers to cards, questions and
 * slides by the short tags listed in DATOS (C3, P1, C3:1, O:1.2) — never by database ids.
 */
export const PLAN_OPS = [
  "rename_phase",
  "slide_title",
  "hide_slide",
  "show_slide",
  "move_card",
  "add_topic",
  "remove_topic",
  "wording",
  "fact_change",
  "add_info",
  "answer_contradiction",
  "add_restrictions",
  "no_restrictions",
] as const;
export const planOpModelSchema = z.object({
  op: z.enum(PLAN_OPS),
  /** Phase number (rename_phase, add_topic). */
  phase: z.number().int().nullable(),
  /** Topic code inside the plan (e.g. «1.2»): target of move_card / add_info, remove_topic. */
  topic: z.string().max(12).nullable(),
  /** Card tag (C3): move_card, wording, fact_change (the card behind the slide). */
  card: z.string().max(12).nullable(),
  /** Slide tag (C3:1 or O:1.2): slide_title, hide_slide, show_slide. */
  slide: z.string().max(20).nullable(),
  /** Question tag (P1): answer_contradiction, add_restrictions, no_restrictions. */
  question: z.string().max(12).nullable(),
  /** wording: which card text changes. */
  field: z.enum(["title", "mainConcept", "introExplanation", "advancedExplanation", "keyPoints", "limitations"]).nullable(),
  /** New title / new text / description / the manager's answer. */
  text: z.string().max(4000).nullable(),
  /** add_info: short title of the new information. */
  title: z.string().max(200).nullable(),
  /** fact_change / answer_contradiction: the fact exactly as written today and its replacement. */
  oldFact: z.string().max(300).nullable(),
  newFact: z.string().max(300).nullable(),
  /** The manager's own words (kept as the citation of a data change or new information). */
  statement: z.string().max(2000).nullable(),
  /** add_restrictions: one sentence per thing that must never be promised. */
  items: z.array(z.string().max(500)).max(20).nullable(),
});
export type PlanOpModel = z.infer<typeof planOpModelSchema>;

export const assistantTurnSchema = z.object({
  reply: z.string().max(4000),
  intent: z.enum(["chat", "scenario", "import", "plan"]),
  scopeKey: z.string().max(12).nullable(),
  scenarioTarget: z.enum(["new", "current"]).nullable(),
  scenario: scenarioProposalSchema.nullable(),
  importDetails: z
    .object({
      title: z.string().max(200).nullable(),
      confidentiality: z.enum(CONFIDENTIALITY).nullable(),
    })
    .nullable(),
  /** intent = plan: the changes to apply, in order (null otherwise). */
  planOps: z.array(planOpModelSchema).max(12).nullable(),
});
export type AssistantTurn = z.infer<typeof assistantTurnSchema>;

// ── Import parameters ──────────────────────────────────────────────────────────

/** «Base» (every market of the product) or a set of its markets; null = only the working market. */
export const audienceChoiceSchema = z.object({ scope: z.enum(["base", "markets"]), marketIds: z.array(z.string().uuid()).max(40).default([]) });
export type AudienceChoice = z.infer<typeof audienceChoiceSchema>;

export type ImportParams = { title: string; confidentiality: Confidentiality | null; audience?: AudienceChoice | null };

export function missingImportFields(p: ImportParams): ("title" | "confidentiality")[] {
  const out: ("title" | "confidentiality")[] = [];
  if (clean(p.title).length < 3) out.push("title");
  if (!p.confidentiality) out.push("confidentiality");
  return out;
}

export const IMPORT_FIELD_LABEL = { title: "nombre del lote", confidentiality: "confidencialidad" } as const;

/** Files the import flow accepts (same list as the batch uploader). */
export const ACCEPTED_IMPORT_EXT = [".pdf", ".docx", ".txt", ".md", ".pptx", ".png", ".jpg", ".jpeg", ".zip"];

export const attachmentSchema = z.object({
  localId: z.string().min(1).max(80),
  name: z.string().min(1).max(260),
  size: z.number().int().positive(),
  type: z.string().max(120),
});

export const sendMessageSchema = z.object({
  clientMessageId: z.string().min(8).max(80),
  text: z.string().max(4000),
  attachments: z.array(attachmentSchema).max(50).default([]),
});

/** Batch stages the card shows as "en curso" (the worker keeps going with the browser closed). */
export const BATCH_ACTIVE = ["queued", "processing", "consolidating"] as const;

export const BATCH_STATUS_LABEL: Record<string, string> = {
  draft: "Borrador",
  uploading: "Recibiendo archivos",
  queued: "En cola",
  processing: "Procesando",
  ready_for_consolidation: "Procesamiento terminado",
  consolidating: "Consolidando",
  pending_review: "Pendiente de revisión",
  completed: "Completado",
  cancelled: "Cancelado",
  failed: "Con errores",
};

export const ITEM_STAGE_LABEL: Record<string, string> = {
  uploaded: "Transferido",
  validating: "En cola",
  classifying: "Clasificando",
  extracting: "Extrayendo texto",
  analyzing: "Generando propuestas de fichas",
  ready_for_consolidation: "Propuestas generadas",
  consolidating: "Consolidando",
  pending_review: "Pendiente de revisión",
  completed: "Completado",
  failed: "Error",
  cancelled: "Cancelado",
  needs_attention: "Requiere atención",
  duplicate_exact: "Duplicado (no se reprocesa)",
};

// ── Views shared by server and client ──────────────────────────────────────────

export type ScenarioArtifactView = {
  id: string;
  kind: "scenario";
  status: "proposal" | "saving" | "saved";
  revision: number;
  proposal: ScenarioProposal;
  missing: string[];
  scope: { productName: string; marketCode: string };
  saved: null | {
    scenarioId: string;
    versionId: string | null;
    href: string;
    scenarioStatus: string;
    /** The proposal changed after saving and the draft version can still be updated. */
    dirty: boolean;
    editable: boolean;
  };
};

export type ImportArtifactView = {
  id: string;
  kind: "import";
  status: "collecting" | "creating" | "ready" | "starting" | "started";
  revision: number;
  params: ImportParams;
  missing: string[];
  files: { localId: string; name: string; size: number; type: string; uploaded: boolean; removed: boolean }[];
  scope: { productName: string; marketCode: string };
  batch: null | {
    id: string;
    title: string;
    status: string;
    statusLabel: string;
    active: boolean;
    itemCount: number;
    completedCount: number;
    failedCount: number;
    needsAttentionCount: number;
    duplicateCount: number;
    cardsGenerated: number;
    /** Cards the pipeline produced (first ones), opened in the usual review screen. */
    cards: { id: string; title: string; status: string; href: string }[];
    aiAuthorized: boolean;
    acceptsFiles: boolean;
    items: { id: string; filename: string; stage: string; stageLabel: string; detail: string | null; retryable: boolean }[];
    /** Reasons the pipeline recorded for not proposing cards (job notes), shown on a zero-card result. */
    zeroReasons: string[];
    href: string;
  };
  /**
   * Plan-mode product: the manager never reviews cards. Cost estimate of this upload (extraction,
   * integration and plan) and the product's monthly AI spend against its cap. Null in card mode.
   */
  plan: null | {
    estimateUsd: number;
    spentThisMonthUsd: number;
    monthlyCapUsd: number | null;
    near: boolean;
    over: boolean;
  };
};

/** «Agregar producto»: created on confirmation (never by opening the task). */
export type ProductArtifactView = {
  id: string;
  kind: "product";
  status: "created";
  product: { id: string; name: string; description: string | null };
  /** Working market (the first country chosen). */
  market: { id: string; code: string; name: string };
  /** Every country where it is now available (first = working market). */
  markets?: { id: string; code: string; name: string }[];
  /** Countries whose language differs from the product's base language (no translations yet). */
  otherLanguageMarkets?: string[];
  /** true: the product already existed and was made available in this market (not duplicated). */
  associated: boolean;
  /** Select it (dashboard), Conocimiento, and «Cargar material» for it (all switch the scope). */
  links: { select: string; knowledge: string; material: string };
};

/** Plan card (plan-mode products): the training plan the manager reviews, iterates and publishes. */
export type PlanArtifactView = {
  id: string;
  kind: "plan";
  status: "draft" | "published";
  revision: number;
  proposalId: string;
  scope: { productName: string; marketCode: string };
  /** Published version this draft iterates on (null for the first plan). */
  basedOnVersion: number | null;
  phases: {
    order: number;
    title: string;
    description: string;
    previewHref: string;
    topics: { code: string; title: string; cards: { cardId: string; title: string; pending: boolean }[] }[];
  }[];
  complementary: { count: number; previewHref: string | null };
  gaps: string[];
  questions: { id: string; tag: string; kind: "contradiction" | "restriction"; question: string }[];
  pendingChanges: {
    id: string;
    oldFact: string;
    newFact: string;
    cards: { cardId: string; title: string; before: string; after: string }[];
  }[];
  restrictions: string[];
  /** Why the plan cannot be published yet (empty = it can). */
  blockers: string[];
  canPublish: boolean;
  /** What publishing does: cards approved together with the plan (draft only). */
  publication: null | { cards: number; toApprove: number; selfApprovals: number; needsExpiry: number };
  published: null | { versionNumber: number; at: string };
};

export type ArtifactView = ScenarioArtifactView | ImportArtifactView | ProductArtifactView | PlanArtifactView;

// ── Tasks opened from the management screens (Escenarios, Conocimiento) ───────

/** `?tarea=` values: each opens its fields directly (no prompt needed for structured ones). */
export const ASSISTANT_TASKS = ["escenario", "producto", "material", "fichas", "plan"] as const;
export type AssistantTaskKind = (typeof ASSISTANT_TASKS)[number];

/** Server-resolved context of a task (validated against permissions and the actor's scopes). */
export type AssistantTask =
  | { kind: "escenario"; allowed: boolean; scopeLabel: string }
  | {
      kind: "producto";
      allowed: boolean;
      markets: { id: string; code: string; name: string }[];
      categories: { id: string; name: string }[];
      defaultMarketId: string | null;
      /** Existing organization products: typing one of them associates it instead of duplicating it. */
      catalog: { name: string; slug: string; isActive: boolean; marketIds: string[] }[];
    }
  | {
      kind: "material" | "fichas";
      allowed: boolean;
      scopeLabel: string;
      suggestedTitle: string;
      /** Batch of origin (same product × market): files go into it while it accepts them, else into a new batch. */
      sourceBatch: null | { id: string; title: string; statusLabel: string; acceptsFiles: boolean; href: string };
    }
  | { kind: "plan"; allowed: boolean; scopeLabel: string; planMode: boolean; hasPlan: boolean };

/**
 * Entry link of a task. It goes through /gerente/asistente/tarea, which validates the product ×
 * market (or the batch / scenario of origin), selects it as the working scope and opens the task.
 */
export function assistantTaskHref(
  kind: AssistantTaskKind,
  ctx: { producto?: string; mercado?: string; lote?: string } = {},
): string {
  const p = new URLSearchParams({ tipo: kind });
  for (const [k, v] of Object.entries(ctx)) if (v) p.set(k, v);
  return `/gerente/asistente/tarea?${p.toString()}`;
}

/** Any manager page of a given product × market (switches the scope first, after validating it). */
export function assistantScopeHref(ctx: { producto: string; mercado: string }, to: string): string {
  const p = new URLSearchParams({ tipo: "ir", producto: ctx.producto, mercado: ctx.mercado, a: to });
  return `/gerente/asistente/tarea?${p.toString()}`;
}

export const productTaskSchema = z.object({
  clientMessageId: z.string().min(8).max(80),
  name: z.string().max(120),
  internalDescription: z.string().max(2000).default(""),
  categoryId: z.string().uuid().nullable().default(null),
  /** Latin American countries (ISO codes) where the product will be available; the first is the working one. */
  countryCodes: z.array(z.string().length(2)).min(1, "Elegí al menos un país").max(20),
});

export const importTaskSchema = z.object({
  clientMessageId: z.string().min(8).max(80),
  title: z.string().max(200),
  confidentiality: z.enum(CONFIDENTIALITY).nullable(),
  files: z.array(attachmentSchema).min(1, "Adjuntá al menos un archivo").max(50),
  sourceBatchId: z.string().uuid().nullable().default(null),
  audience: audienceChoiceSchema.nullish(),
});

export type AssistantMessageDto = {
  id: string;
  role: "user" | "assistant";
  content: string;
  attachments: { localId: string; name: string; size: number; type: string }[];
  artifactIds: string[];
  createdAt: string;
};

export type AssistantStreamEvent =
  | { type: "user_message"; id: string; conversationId: string }
  | { type: "delta"; text: string }
  | { type: "done"; message: AssistantMessageDto; artifacts: ArtifactView[]; replayed: boolean; title: string }
  | { type: "error"; error: string; retryable: boolean; partialDiscarded: boolean };
