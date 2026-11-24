import { z } from "zod";

/**
 * Structured actions the conversational agent may propose. Never applied blindly.
 * OpenAI Structured Outputs require every property to be required; use `.nullable()`
 * instead of bare `.optional()`.
 */
export const coachActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("TEACH_CONCEPT"),
    concept: z.string(),
    explanation: z.string(),
    cardIds: z.array(z.string().uuid()),
  }),
  z.object({
    type: z.literal("ASK_QUESTION"),
    question: z.string(),
    expectedFocus: z.string().nullable(),
    suggestions: z.array(z.string()).max(4),
  }),
  z.object({
    type: z.literal("PROVIDE_FEEDBACK"),
    tone: z.enum(["ok", "partial", "incorrect", "info"]),
    text: z.string(),
    proposedEvidenceResult: z
      .enum(["correct", "partial", "incorrect", "incomplete", "critical_error"])
      .nullable(),
  }),
  z.object({
    type: z.literal("SHOW_KNOWLEDGE_CARD"),
    cardId: z.string().uuid(),
    note: z.string().nullable(),
  }),
  z.object({
    type: z.literal("SHOW_RESOURCE"),
    title: z.string(),
    kind: z.enum(["table", "list", "comparison", "summary"]),
    /** Structured rows/cells only — no free-form maps (OpenAI strict JSON Schema). */
    headers: z.array(z.string()),
    rows: z.array(z.array(z.string())),
    citations: z.array(z.string()),
  }),
  z.object({
    type: z.literal("SUMMARIZE"),
    bullets: z.array(z.string()).min(1).max(8),
  }),
  z.object({
    type: z.literal("PROPOSE_PRACTICE"),
    exercise: z.string(),
    suggestions: z.array(z.string()).max(4),
  }),
  z.object({
    type: z.literal("PROPOSE_OBJECTIVE_COMPLETION"),
    objectiveId: z.string().uuid(),
    rationale: z.string(),
  }),
  z.object({
    type: z.literal("REQUEST_CLARIFICATION"),
    question: z.string(),
  }),
  z.object({
    type: z.literal("ESCALATE_UNSUPPORTED_QUESTION"),
    reason: z.string(),
    userQuestion: z.string(),
  }),
]);

export type CoachAction = z.infer<typeof coachActionSchema>;

export const coachTurnSchema = z.object({
  message: z.string().min(1),
  actions: z.array(coachActionSchema).max(5),
  /** Card ids the model claims to have used — verified against retrieval. */
  usedCardIds: z.array(z.string().uuid()),
  returnToObjective: z.boolean(),
});

export type CoachTurn = z.infer<typeof coachTurnSchema>;
