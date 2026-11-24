import { z } from "zod";

/** Structured physician turn — OpenAI strict: nullable instead of optional. */
export const physicianTurnSchema = z.object({
  message: z.string().min(1),
  stateDelta: z.object({
    interestDelta: z.number(),
    trustDelta: z.number(),
    comprehensionDelta: z.number(),
    nextStepDelta: z.number(),
    resolveObjection: z.string().nullable(),
    activateObjection: z.string().nullable(),
    discoverInfo: z.string().nullable(),
    resolveBarrier: z.string().nullable(),
    attitude: z.string().nullable(),
    note: z.string().nullable(),
  }),
  usedCardIds: z.array(z.string().uuid()),
  /**
   * What the representative explained in THIS turn that the physician now knows (short paraphrase),
   * or null. Lets her comprehension evolve without granting knowledge she was never given.
   */
  learnedFromRepresentative: z.string().nullable(),
  /**
   * Status changes of the physician's concerns this turn (by id from tusPreocupaciones). Only what
   * the representative actually did; a promise to send evidence does not resolve a scientific one.
   */
  objectionUpdates: z.array(
    z.object({
      id: z.string(),
      status: z.enum(["pending", "partially_addressed", "resolved", "reopened"]),
      needsEvidence: z.boolean(),
      reason: z.string(),
    }),
  ),
  /** Never reveal hidden objections; this is for backend only. */
  internalTag: z.string().nullable(),
});

export type PhysicianTurn = z.infer<typeof physicianTurnSchema>;

export const evaluationProposalSchema = z.object({
  visitSummary: z.string(),
  observableOutcome: z.string(),
  commercialOutcomeCode: z
    .enum([
      "evidence_review_agreed",
      "follow_up_agreed",
      "objection_resolved",
      "objection_pending",
      "appropriate_non_adoption",
      "ordering_interest",
      "no_next_step",
      "visit_interrupted",
    ])
    .nullable(),
  dimensions: z.array(
    z.object({
      key: z.string(),
      score: z.number().min(0).max(4).nullable(),
      result: z.enum(["demonstrated", "partial", "incorrect", "incomplete"]),
      criterionStatus: z
        .enum([
          "not_observed",
          "source_unavailable",
          "demonstrated",
          "partial",
          "incorrect",
          "critical_error",
        ])
        .nullable(),
      opportunityPresent: z.boolean(),
      sourceAvailable: z.boolean(),
      whatMet: z.string(),
      whatMissing: z.string(),
      evidence: z.array(
        z.object({
          turnIndex: z.number().int().min(0),
          excerpt: z.string(),
          note: z.string(),
        }),
      ),
    }),
  ),
  strengths: z.array(
    z.object({
      text: z.string(),
      turnIndex: z.number().int().nullable(),
      excerpt: z.string().nullable(),
    }),
  ),
  weaknesses: z.array(
    z.object({
      text: z.string(),
      turnIndex: z.number().int().nullable(),
      excerpt: z.string().nullable(),
    }),
  ),
  improvements: z.array(
    z.object({
      text: z.string(),
      turnIndex: z.number().int().nullable(),
      excerpt: z.string().nullable(),
    }),
  ),
  objectionsHandled: z.array(z.string()),
  objectionsPending: z.array(z.string()),
  criticalErrors: z.array(
    z.object({
      key: z.string(),
      turnIndex: z.number().int().min(0),
      excerpt: z.string(),
      note: z.string(),
    }),
  ),
  complianceGate: z.enum(["pass", "fail", "incomplete"]),
  readinessProvisional: z.enum(["not_ready", "needs_practice", "provisionally_ready", "incomplete_evidence"]),
  coachRecommendations: z.array(
    z.object({
      objectiveTitle: z.string().nullable(),
      reason: z.string(),
    }),
  ),
  /**
   * Scientific verification: one entry per relevant scientific statement of the representative,
   * checked ONLY against the provided evidence fragments (refs E1, E2…).
   */
  claimChecks: z.array(
    z.object({
      turnIndex: z.number().int().min(0),
      statement: z.string(),
      dimensionKey: z.enum(["science_product", "patient_selection", "evidence_limitations"]),
      /**
       * Each distinct scientific proposition in the statement, verified on its own. The statement
       * verdict (supported / partially supported / not verifiable / contradicted) is derived by the
       * backend from these, never taken from the model.
       */
      propositions: z.array(
        z.object({
          text: z.string(),
          verdict: z.enum(["supported", "contradicted", "not_verifiable"]),
          evidenceRefs: z.array(z.string()),
          reason: z.string(),
        }),
      ),
      reason: z.string(),
    }),
  ),
  /** Promotional statements checked against the authorized commercial claims (separately). */
  promotionalChecks: z.array(
    z.object({
      turnIndex: z.number().int().min(0),
      statement: z.string(),
      authorized: z.boolean(),
      claimCode: z.string().nullable(),
      reason: z.string(),
    }),
  ),
});

export type EvaluationProposal = z.infer<typeof evaluationProposalSchema>;

const communicationAreaSchema = z
  .object({
    examples: z.array(
      z.object({
        turnIndex: z.number().int().min(0),
        excerpt: z.string(),
        note: z.string(),
      }),
    ),
    suggestion: z.string(),
  })
  .nullable();

/**
 * Voice visits only: same evaluation plus clarity/listening coaching (examples + one actionable
 * suggestion each). Not a score: the rubric is unchanged. Chat visits keep `evaluationProposalSchema`.
 */
export const voiceEvaluationProposalSchema = evaluationProposalSchema.extend({
  communication: z
    .object({
      clarity: communicationAreaSchema,
      listening: communicationAreaSchema,
    })
    .nullable(),
});
