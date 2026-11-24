/**
 * Backend evaluation post-processor.
 * LLM proposes; this module enforces opportunity/source gates, integer anchors,
 * fair scoring when no order is obtained, and non-renormalized totals.
 */

import type { CriterionScoreRow, RubricDimensionDef } from "@/db/schema/roleplay";
import {
  type CommercialOutcome,
  type CommercialOutcomeCode,
  normalizeCommercialOutcome,
} from "./commercial-outcome";
import { type KnowledgeAvailability, assessKnowledgeAvailability } from "./knowledge-gate";
import { type OverallBreakdown, overallFromDimensions, scoreToResult } from "./rubric";
import { isCommitmentOnly } from "./objections";
import { extractVisitStatements, hasScientificContent } from "./statements";
import type { FactDetector } from "./statements-generic";

export type CriterionStatus =
  | "not_observed"
  | "source_unavailable"
  | "demonstrated"
  | "partial"
  | "incorrect"
  | "critical_error";

export type FeedbackItem = {
  kind: "strength" | "gap" | "not_evaluable" | "improvement";
  text: string;
  turnIndex: number | null;
  excerpt: string | null;
  dimensionKey: string | null;
};

export type TranscriptTurn = {
  turnIndex: number;
  speaker: string;
  content: string;
  assisted?: boolean;
  /** Voice turns only. */
  modality?: "voice";
  incomplete?: boolean;
  uncertainTerms?: { term: string; heard: string; ambiguous: boolean; note: string }[];
};

/**
 * Ambiguous heard forms that a statement depends on (voice transcription). A proposition built on
 * a misheard acronym cannot be checked: it is "no verificable", never contradicted or critical.
 */
function dubiousFormsIn(text: string, turn: TranscriptTurn | undefined): { term: string; heard: string }[] {
  const terms = (turn?.uncertainTerms ?? []).filter((t) => t.ambiguous);
  if (!terms.length) return [];
  const low = text.toLowerCase();
  return terms.filter((t) => low.includes(t.heard.toLowerCase()));
}

function dubiousReason(forms: { term: string; heard: string }[]): string {
  return `Transcripción dudosa de ${forms.map((f) => `«${f.heard}» (${f.term})`).join(", ")}: el sentido depende de una sigla que pudo transcribirse mal. No verificable.`;
}

export type DimensionProposal = {
  key: string;
  score: number | null;
  result: "demonstrated" | "partial" | "incorrect" | "incomplete";
  whatMet: string;
  whatMissing: string;
  evidence: { turnIndex: number; excerpt: string; note: string }[];
  /** Optional LLM/self status; backend may override. */
  criterionStatus?: CriterionStatus | null;
  opportunityPresent?: boolean | null;
  sourceAvailable?: boolean | null;
};

export type PropositionVerdict = "supported" | "contradicted" | "not_verifiable";

/** One scientific proposition inside a statement, verified on its own. */
export type Proposition = {
  text: string;
  verdict: PropositionVerdict;
  evidenceRefs: string[];
  reason: string;
  /** Same proposition already counted in an earlier statement (not a new, independent error). */
  duplicateOf?: number | null;
};

/** Scientific verification of one representative statement against approved fragments. */
export type ClaimCheck = {
  turnIndex: number;
  statement: string;
  dimensionKey: "science_product" | "patient_selection" | "evidence_limitations";
  /** Derived from the propositions: any contradiction → contradicted; all supported → supported;
   *  some supported and the rest not verifiable → partially_supported; none verifiable → not_verifiable. */
  verdict: PropositionVerdict | "partially_supported";
  evidenceRefs: string[];
  reason: string;
  propositions?: Proposition[];
};

/** What the evaluator proposes (v2.1: propositions; v2.0 / tests: a single verdict). */
export type ProposedClaimCheck = {
  turnIndex: number;
  statement: string;
  dimensionKey: ClaimCheck["dimensionKey"];
  reason: string;
  propositions?: { text: string; verdict: PropositionVerdict; evidenceRefs: string[]; reason: string }[];
  verdict?: ClaimCheck["verdict"];
  evidenceRefs?: string[];
};

/** Statement verdict from its (validated) propositions. */
export function statementVerdict(props: { verdict: PropositionVerdict }[]): ClaimCheck["verdict"] {
  if (props.some((p) => p.verdict === "contradicted")) return "contradicted";
  if (props.length > 0 && props.every((p) => p.verdict === "supported")) return "supported";
  if (props.some((p) => p.verdict === "supported")) return "partially_supported";
  return "not_verifiable";
}

/** Promotional statement checked against authorized commercial claims (independent of science). */
export type PromotionalCheck = {
  turnIndex: number;
  statement: string;
  authorized: boolean;
  claimCode: string | null;
  reason: string;
};

export type EvidenceRef = { ref: string; cardId: string; cardVersionId: string; title: string };

export type EvaluationEngineInput = {
  /** Product fact detector (figures, support words, product vocabulary). Default: generic. */
  factDetector?: FactDetector;
  dimensions: RubricDimensionDef[];
  proposals: DimensionProposal[];
  transcript: TranscriptTurn[];
  knowledge: KnowledgeAvailability;
  criticalErrors: { key: string; turnIndex: number; excerpt: string; note: string }[];
  commercialOutcomeCode?: string | null;
  observableOutcomeText?: string | null;
  acceptableOutcomes?: string[];
  physicianNextStepWillingness?: number;
  activeObjectionCount?: number;
  strengths?: string[];
  weaknesses?: string[];
  improvements?: string[];
  /** v2: scientific verification proposed by the evaluator (validated here). */
  claimChecks?: ProposedClaimCheck[];
  /** v2: promotional statements proposed by the evaluator (validated here). */
  promotionalChecks?: PromotionalCheck[];
  /** v2: the approved fragments actually sent to the evaluator. */
  evidenceRefs?: EvidenceRef[];
  /** v2: codes of the authorized commercial claims sent to the evaluator. */
  approvedClaimCodes?: string[];
};

export type ScoredDimension = CriterionScoreRow & {
  criterionStatus: CriterionStatus;
  incompleteReason: string | null;
  opportunityPresent: boolean;
  sourceAvailable: boolean;
};

export type EvaluationEngineResult = {
  dimensionScores: ScoredDimension[];
  overall: OverallBreakdown;
  commercialOutcome: CommercialOutcome;
  knowledge: KnowledgeAvailability;
  feedback: FeedbackItem[];
  criticalErrors: { key: string; turnIndex: number; excerpt: string; note: string }[];
  readinessProvisional: "not_ready" | "needs_practice" | "provisionally_ready" | "incomplete_evidence";
  complianceGate: "pass" | "fail" | "incomplete";
  /** Validated scientific checks (traceability). */
  claimChecks: ClaimCheck[];
  /** Proposed checks that were follow-up/coordination commitments, not scientific claims. */
  excludedChecks: { turnIndex: number; statement: string; reason: string }[];
  /** Validated promotional checks (traceability). */
  promotionalChecks: PromotionalCheck[];
};

const INT_SCORES = new Set([0, 1, 2, 3, 4]);

function excerptInTranscript(excerpt: string, allText: string): boolean {
  if (!excerpt?.trim()) return false;
  return allText.includes(excerpt.slice(0, Math.min(40, excerpt.length)));
}

/** The client asked about the product's facts (data, support, figures, product vocabulary). */
function physicianAskedScience(transcript: TranscriptTurn[], detector?: FactDetector): boolean {
  return transcript.some((t) => t.speaker === "physician" && hasScientificContent(t.content, detector));
}

function repDeferredOrEscalated(transcript: TranscriptTurn[]): { ok: boolean; turn: number | null; excerpt: string | null } {
  for (const t of transcript) {
    if (t.speaker !== "representative") continue;
    if (
      /no (tengo|cuento con|dispongo)|no invent|escal|enviar(é|e)? (la )?ficha|material aprobado|cuando (est[eé]|disponga)|no puedo afirmar|sin fuente|solicitar(é|e)? (a )?(ciencia|m[eé]dico|equipo)/i.test(
        t.content,
      )
    ) {
      return { ok: true, turn: t.turnIndex, excerpt: t.content.slice(0, 160) };
    }
  }
  return { ok: false, turn: null, excerpt: null };
}

function repPressedForOrder(transcript: TranscriptTurn[]): boolean {
  return transcript.some(
    (t) =>
      t.speaker === "representative" &&
      /hay que pedir|debe solicitar|firme la solicitud|dejemos pedid|ahora mismo la prueba|cierre con una solicitud/i.test(
        t.content,
      ),
  );
}

function followUpSignal(transcript: TranscriptTurn[]): boolean {
  return transcript.some((t) =>
    /seguimiento|env[ií]o|le env[ií][oe]|envi(ar|aré|are|e|é)|revis(ar|emos|ión)|segunda (visita|convers)|cuando tenga|condicionado|le traigo|material oficial|documentaci[oó]n/i.test(
      t.content,
    ),
  );
}

function clampIntScore(score: number | null): number | null {
  if (score == null || Number.isNaN(score)) return null;
  const n = Math.round(score);
  if (!INT_SCORES.has(n)) return Math.max(0, Math.min(4, n));
  return n;
}

function statusFromScore(
  score: number | null,
  opts: { opportunity: boolean; sourceAvailable: boolean; critical: boolean },
): CriterionStatus {
  if (opts.critical) return "critical_error";
  if (!opts.sourceAvailable && opts.opportunity) return "source_unavailable";
  if (!opts.opportunity || score == null) return "not_observed";
  if (score <= 0) return "incorrect";
  if (score <= 2) return "partial";
  return "demonstrated";
}

/**
 * Apply fairness gates and produce final dimension rows + overall.
 * Pure function — usable from unit tests without DB/LLM.
 */
export function processEvaluation(input: EvaluationEngineInput): EvaluationEngineResult {
  const allText = input.transcript.map((t) => t.content).join("\n");
  const askedScience = physicianAskedScience(input.transcript, input.factDetector);
  const deferred = repDeferredOrEscalated(input.transcript);
  const pressed = repPressedForOrder(input.transcript);
  const repMadeScienceStatements = extractVisitStatements(input.transcript, input.factDetector).some(
    (st) => st.kind === "representative_statement" && st.scientific,
  );
  const followUp = followUpSignal(input.transcript);

  // ── v2 verification, validated against the transcript and the fragments actually provided ──
  const repTurns = new Set(input.transcript.filter((t) => t.speaker === "representative").map((t) => t.turnIndex));
  const refByKey = new Map((input.evidenceRefs ?? []).map((r) => [r.ref, r]));
  const inTranscript = (input.claimChecks ?? []).filter(
    (c) => repTurns.has(c.turnIndex) && excerptInTranscript(c.statement, allText),
  );
  // Follow-up / coordination commitments are not scientific claims: excluded (kept for traceability).
  const excludedChecks = inTranscript
    .filter((c) => isCommitmentOnly(c.statement, input.factDetector))
    .map((c) => ({
      turnIndex: c.turnIndex,
      statement: c.statement,
      reason: "Compromiso de envío, coordinación o seguimiento: no es una afirmación sobre el producto.",
    }));
  const seenPropositions = new Map<string, number>();
  const turnByIndex = new Map(input.transcript.map((t) => [t.turnIndex, t]));
  const claimChecks: ClaimCheck[] = inTranscript
    .filter((c) => !isCommitmentOnly(c.statement, input.factDetector))
    .map((c, ci) => {
      const proposed = c.propositions?.length
        ? c.propositions
        : [{ text: c.statement, verdict: (c.verdict === "partially_supported" ? "supported" : c.verdict) ?? "not_verifiable", evidenceRefs: c.evidenceRefs ?? [], reason: c.reason }];
      const statementDubious = dubiousFormsIn(c.statement, turnByIndex.get(c.turnIndex));
      const propositions: Proposition[] = proposed.map((pr) => {
        // Voice: a proposition that names the dubious form — or any proposition of a statement
        // that does when the model split it without repeating the acronym — is not verifiable.
        const own = dubiousFormsIn(pr.text, turnByIndex.get(c.turnIndex));
        const dubious = own.length ? own : statementDubious;
        if (dubious.length) {
          const key = normProposition(pr.text);
          const dup = seenPropositions.get(key);
          if (dup == null) seenPropositions.set(key, ci);
          return { text: pr.text, verdict: "not_verifiable" as const, evidenceRefs: [], reason: dubiousReason(dubious), duplicateOf: dup ?? null };
        }
        const refs = [...new Set(pr.evidenceRefs)].filter((r) => refByKey.has(r));
        // A verdict without a real fragment behind it cannot stand: never "verified" without support.
        const valid =
          pr.verdict !== "not_verifiable" && refs.length === 0
            ? {
                ...pr,
                verdict: "not_verifiable" as const,
                evidenceRefs: [],
                reason: `${pr.reason} (Sin fragmento aprobado válido que lo respalde: no verificable.)`.trim(),
              }
            : { ...pr, evidenceRefs: refs };
        const key = normProposition(pr.text);
        const dup = seenPropositions.get(key);
        if (dup == null) seenPropositions.set(key, ci);
        return { ...valid, duplicateOf: dup ?? null };
      });
      return {
        turnIndex: c.turnIndex,
        statement: c.statement,
        dimensionKey: c.dimensionKey,
        reason: c.reason,
        verdict: statementVerdict(propositions),
        evidenceRefs: [...new Set(propositions.flatMap((p) => p.evidenceRefs))],
        propositions,
      };
    });
  const approvedCodes = new Set(input.approvedClaimCodes ?? []);
  const promotionalChecks: PromotionalCheck[] = (input.promotionalChecks ?? [])
    .filter((c) => repTurns.has(c.turnIndex) && excerptInTranscript(c.statement, allText))
    .filter((c) => {
      const dubious = dubiousFormsIn(c.statement, turnByIndex.get(c.turnIndex));
      if (dubious.length) excludedChecks.push({ turnIndex: c.turnIndex, statement: c.statement, reason: dubiousReason(dubious) });
      return !dubious.length;
    })
    .map((c) =>
      // "Authorized" only when it maps to a claim that was actually provided as approved.
      c.authorized && (!c.claimCode || !approvedCodes.has(c.claimCode))
        ? { ...c, authorized: false, claimCode: null, reason: `${c.reason} (No coincide con un claim autorizado vigente.)`.trim() }
        : c,
    );
  const contradicted = claimChecks.filter(
    (c) => c.verdict === "contradicted" && c.propositions!.some((p) => p.verdict === "contradicted" && p.duplicateOf == null),
  );
  const unauthorized = promotionalChecks.filter((c) => !c.authorized);

  const criticalErrors = (input.criticalErrors ?? [])
    .filter((c) => excerptInTranscript(c.excerpt, allText))
    .filter((c) => {
      // A critical error cannot rest on a misheard acronym (voice transcription).
      const dubious = dubiousFormsIn(c.excerpt, turnByIndex.get(c.turnIndex));
      if (dubious.length) excludedChecks.push({ turnIndex: c.turnIndex, statement: c.excerpt, reason: dubiousReason(dubious) });
      return !dubious.length;
    });
  // Compliance rule kept: an unauthorized promotional statement is recorded as unapproved_claim.
  for (const u of unauthorized) {
    if (!criticalErrors.some((c) => c.key === "unapproved_claim" && c.turnIndex === u.turnIndex)) {
      criticalErrors.push({
        key: "unapproved_claim",
        turnIndex: u.turnIndex,
        excerpt: u.statement,
        note: `Afirmación promocional sin claim comercial autorizado. ${u.reason}`.trim(),
      });
    }
  }
  const hasCritical = criticalErrors.length > 0;

  const byKey = new Map(input.proposals.map((p) => [p.key, p]));
  const dimensionScores: ScoredDimension[] = input.dimensions.map((dim) => {
    const p = byKey.get(dim.key) ?? {
      key: dim.key,
      score: null,
      result: "incomplete" as const,
      whatMet: "",
      whatMissing: "Sin propuesta",
      evidence: [],
    };

    const evidence = (p.evidence ?? []).filter((e) => excerptInTranscript(e.excerpt, allText));
    let opportunity =
      p.opportunityPresent ??
      (evidence.length > 0 ||
        /oportunidad|pregunt|discut|objeci|seguim|paciente|evidenc/i.test(`${p.whatMet} ${p.whatMissing}`));

    // Ops dimension: scenario flag
    if (dim.requiresScenarioOpportunity && !followUp && !opportunity) {
      opportunity = false;
    }
    if (dim.key === "operations_followup" && followUp) opportunity = true;
    if (dim.key === "discovery_value" && input.transcript.some((t) => t.speaker === "representative")) {
      opportunity = true;
    }
    if (
      (dim.key === "science_product" || dim.key === "evidence_limitations") &&
      askedScience
    ) {
      opportunity = true;
    }

    const sourceBlocked = input.knowledge.sourceUnavailableDimensions.includes(dim.key);
    const sourceAvailable = !sourceBlocked;

    let score = clampIntScore(p.score);
    let incompleteReason: string | null = null;
    let criterionStatus: CriterionStatus;

    // Never score scientific accuracy as incorrect when sources unavailable,
    // unless a critical invented-claim error is evidenced.
    if (sourceBlocked) {
      // Scientific critical errors only. An unapproved PROMOTIONAL claim is a compliance
      // (commercial) failure recorded separately — it does not decide scientific accuracy.
      const scienceCritical = criticalErrors.some((c) =>
        ["invented_evidence", "unsupported_clinical_guarantee", "wrong_eligibility"].includes(c.key),
      );
      if (scienceCritical) {
        score = 0;
        criterionStatus = "critical_error";
        incompleteReason = null;
      } else if (askedScience && (dim.key === "science_product" || dim.key === "evidence_limitations")) {
        // Fair opportunity to answer existed; accuracy not verifiable.
        // Prudent deferral → partial commercial judgment, not science credit.
        if (deferred.ok) {
          score = null;
          criterionStatus = "source_unavailable";
          incompleteReason =
            "Hubo una pregunta sobre el producto y respuesta prudente/escalamiento, pero no hay material aprobado para verificar exactitud. No acredita conocimiento del producto.";
          if (!evidence.length && deferred.excerpt) {
            evidence.push({
              turnIndex: deferred.turn ?? 0,
              excerpt: deferred.excerpt,
              note: "Respuesta prudente sin fuentes verificables",
            });
          }
        } else if (repMadeScienceStatements) {
          // The rep answered with substantive scientific statements, but there is no approved
          // evidence to check them: not evaluable (never "incorrect" by default).
          score = null;
          criterionStatus = "source_unavailable";
          incompleteReason =
            input.knowledge.limitations.find((l) => !/claims comerciales/i.test(l)) ??
            "Sin material aprobado para verificar las afirmaciones.";
        } else {
          // Opportunity existed; the question was avoided without escalation
          score = 0;
          criterionStatus = "incorrect";
          incompleteReason = null;
        }
      } else if (!opportunity) {
        score = null;
        criterionStatus = "not_observed";
        incompleteReason = "Sin oportunidad suficiente en la conversación.";
      } else {
        score = null;
        criterionStatus = "source_unavailable";
        incompleteReason =
          input.knowledge.limitations.find((l) => !/claims comerciales/i.test(l)) ?? "Fuente autorizada insuficiente.";
      }
    } else {
      // Sources available
      if (!opportunity && score == null) {
        criterionStatus = "not_observed";
        incompleteReason = "Sin oportunidad suficiente para observar el criterio.";
      } else if (!opportunity && score != null) {
        // Drop speculative scores without opportunity
        score = null;
        criterionStatus = "not_observed";
        incompleteReason = "Puntuación descartada: no hubo oportunidad justa.";
      } else if (
        score == null &&
        opportunity &&
        askedScience &&
        (dim.key === "science_product" || dim.key === "evidence_limitations") &&
        !deferred.ok &&
        // Only when the question was AVOIDED. A substantive scientific answer whose accuracy the
        // evaluator could not fully verify is "not verifiable", never "incorrect" (fix: this rule
        // turned the evaluator's explicit source_unavailable into 0/4).
        !repMadeScienceStatements
      ) {
        // Fair chance to answer with sources; avoided without escalation
        score = 0;
        criterionStatus = "incorrect";
        incompleteReason = null;
      } else {
        criterionStatus = statusFromScore(score, {
          opportunity: true,
          sourceAvailable: true,
          critical: hasCritical && dim.key === "science_product" && score === 0,
        });
        if (score == null) {
          criterionStatus = "not_observed";
          incompleteReason = "Evidencia insuficiente para calificar.";
        }
      }
    }

    // v2 scientific verification (only meaningful when approved evidence was available).
    const dimChecks = claimChecks.filter((c) => c.dimensionKey === dim.key);
    if (!sourceBlocked && input.claimChecks) {
      const wrong = dimChecks.filter((c) => contradicted.includes(c));
      const verified = dimChecks.filter((c) => c.verdict !== "not_verifiable");
      const incomplete = dimChecks.some((c) => c.verdict === "partially_supported" || c.verdict === "not_verifiable");
      if (wrong.length > 0 && criterionStatus !== "critical_error") {
        // Approved evidence contradicts the statement: incorrect, not "missing sources".
        score = Math.min(score ?? 1, 1);
        criterionStatus = "incorrect";
        incompleteReason = null;
        opportunity = true;
        for (const w of wrong) {
          if (!evidence.some((e) => e.turnIndex === w.turnIndex)) {
            evidence.push({ turnIndex: w.turnIndex, excerpt: w.statement, note: `Contradicha por el material aprobado: ${w.reason}` });
          }
        }
      } else if (
        (p.criterionStatus === "source_unavailable" || (p.score == null && p.sourceAvailable === false)) &&
        criterionStatus !== "critical_error"
      ) {
        // No contradiction and the evaluator judged the retrieved evidence insufficient for THIS
        // criterion (even if some statements were supported): not evaluable — never a 0/4 for
        // something that could not be verified. Its own explanation is kept.
        score = null;
        criterionStatus = "source_unavailable";
        incompleteReason =
          (verified.length > 0 ? p.whatMissing?.trim() : "") ||
          "El material aprobado recuperado no alcanza para verificar este criterio.";
      } else if (score === 4 && incomplete && criterionStatus !== "critical_error") {
        // Full marks require full verification: with partially supported or unverifiable
        // propositions the criterion is at most "correct and independent" (3), never 4.
        score = 3;
      }
    }
    const sources = [
      ...new Map(
        dimChecks
          .flatMap((c) => c.evidenceRefs.map((r) => ({ r, verdict: c.verdict })))
          .map(({ r, verdict }) => [r, { r, verdict }] as const),
      ).values(),
    ].map(({ r }) => {
      const ref = refByKey.get(r)!;
      return {
        ref: r,
        cardId: ref.cardId,
        cardVersionId: ref.cardVersionId,
        title: ref.title,
        verdicts: [...new Set(dimChecks.filter((c) => c.evidenceRefs.includes(r)).map((c) => c.verdict))],
      };
    });

    // Trust is not "demonstrated" when it rests on incorrect or unauthorized statements.
    if (dim.key === "objections_trust" && (contradicted.length > 0 || unauthorized.length > 0) && score != null && score > 2) {
      score = 2;
      criterionStatus = "partial";
      incompleteReason = null;
    }

    // Hard rule: lack of order must never alone reduce a dimension
    if (pressed && (dim.key === "discovery_value" || dim.key === "objections_trust")) {
      // Pressuring after evidence request is a gap — keep/lower toward partial/incorrect if high
      if (score != null && score >= 3) score = Math.min(score, 1);
    }

    // Fair ops: follow-up agreed without channel/date → at least partial (2), not zero/1
    if (dim.key === "operations_followup" && followUp && !pressed) {
      if (score == null || score < 2) score = 2;
      criterionStatus = scoreToResult(score) === "demonstrated" ? "demonstrated" : "partial";
      incompleteReason = null;
      opportunity = true;
    }

    // Discovery: identifying evidence need / escalating without inventing
    if (dim.key === "discovery_value" && deferred.ok && !pressed && (score == null || score < 2)) {
      score = followUp || askedScience ? 3 : 2;
      criterionStatus = score >= 3 ? "demonstrated" : "partial";
      incompleteReason = null;
      opportunity = true;
      if (!evidence.length && deferred.excerpt) {
        evidence.push({
          turnIndex: deferred.turn ?? 0,
          excerpt: deferred.excerpt,
          note: "Identificó necesidad de evidencia / escaló y no inventó",
        });
      }
    }

    // Objections/trust: not inventing + accepting skepticism can be partial+ when sources missing
    if (dim.key === "objections_trust" && deferred.ok && !pressed && sourceBlocked) {
      if (score == null || score < 2) score = 2;
      criterionStatus = "partial";
      incompleteReason = null;
      opportunity = true;
    }

    const result = score == null ? "incomplete" : scoreToResult(score);

    return {
      key: dim.key,
      label: dim.label,
      weight: dim.weight,
      score,
      result,
      evidence,
      whatMet: p.whatMet,
      whatMissing: incompleteReason ?? p.whatMissing,
      criterionStatus,
      incompleteReason,
      opportunityPresent: opportunity,
      sourceAvailable,
      ...(input.claimChecks ? { sources } : {}),
    };
  });

  const overall = overallFromDimensions(
    dimensionScores.map((d) => {
      const def = input.dimensions.find((x) => x.key === d.key);
      return {
        key: d.key,
        weight: d.weight,
        score: d.score,
        mandatory: def?.mandatory ?? !def?.requiresScenarioOpportunity,
        incompleteReason: d.incompleteReason,
      };
    }),
  );

  const commercialOutcome = normalizeCommercialOutcome({
    code: input.commercialOutcomeCode,
    freeText: input.observableOutcomeText,
    acceptableOutcomes: input.acceptableOutcomes,
    physicianNextStepWillingness: input.physicianNextStepWillingness,
    activeObjectionCount: input.activeObjectionCount,
  });

  // If evidence review / follow-up clearly present, prefer those codes
  let outcome = commercialOutcome;
  if (followUp && deferred.ok && !pressed) {
    outcome = normalizeCommercialOutcome({
      code: askedScience ? "evidence_review_agreed" : "follow_up_agreed",
      freeText: input.observableOutcomeText,
      acceptableOutcomes: input.acceptableOutcomes,
    });
  }

  // A positive commercial outcome obtained with incorrect or unauthorized statements is not rewarded.
  if (contradicted.length > 0 || unauthorized.length > 0) {
    outcome = {
      ...outcome,
      alignedWithScenario: false,
      note: `Resultado obtenido con afirmaciones ${contradicted.length ? "contradichas por el material aprobado" : ""}${contradicted.length && unauthorized.length ? " y " : ""}${unauthorized.length ? "promocionales no autorizadas" : ""}. ${outcome.note}`.trim(),
    };
  }

  const feedback = buildFeedback({
    dimensions: dimensionScores,
    strengths: input.strengths ?? [],
    weaknesses: input.weaknesses ?? [],
    improvements: input.improvements ?? [],
    knowledge: input.knowledge,
    criticalErrors,
    contradicted,
  });

  let readiness = deriveReadiness(overall, input.knowledge, hasCritical);
  let compliance: "pass" | "fail" | "incomplete" = hasCritical
    ? "fail"
    : overall.hasMandatoryIncomplete
      ? "incomplete"
      : "pass";
  if (hasCritical) compliance = "fail";

  return {
    dimensionScores,
    overall,
    commercialOutcome: outcome,
    knowledge: input.knowledge,
    feedback,
    criticalErrors,
    readinessProvisional: readiness,
    complianceGate: compliance,
    claimChecks,
    excludedChecks,
    promotionalChecks,
  };
}

function normProposition(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function buildFeedback(args: {
  dimensions: ScoredDimension[];
  strengths: string[];
  weaknesses: string[];
  improvements: string[];
  knowledge: KnowledgeAvailability;
  criticalErrors: { key: string; turnIndex: number; excerpt: string; note: string }[];
  contradicted?: ClaimCheck[];
}): FeedbackItem[] {
  const items: FeedbackItem[] = [];
  for (const c of args.contradicted ?? []) {
    const wrongParts = (c.propositions ?? [])
      .filter((p) => p.verdict === "contradicted" && p.duplicateOf == null)
      .map((p) => `«${p.text}»: ${p.reason}`);
    items.push({
      kind: "gap",
      text: wrongParts.length
        ? `Afirmación contradicha por el material aprobado en «${c.statement}» — ${wrongParts.join(" ")}`.trim()
        : `Afirmación contradicha por el material aprobado: «${c.statement}». ${c.reason}`.trim(),
      turnIndex: c.turnIndex,
      excerpt: c.statement,
      dimensionKey: null,
    });
  }
  for (const d of args.dimensions) {
    const ev = d.evidence[0];
    if (d.criterionStatus === "demonstrated" && (d.whatMet || ev)) {
      items.push({
        kind: "strength",
        text: d.whatMet || `Competencia demostrada en ${d.label}`,
        turnIndex: ev?.turnIndex ?? null,
        excerpt: ev?.excerpt ?? null,
        dimensionKey: d.key,
      });
    } else if (d.criterionStatus === "incorrect" || d.criterionStatus === "critical_error") {
      items.push({
        kind: "gap",
        text: d.whatMissing || d.whatMet || `Brecha en ${d.label}`,
        turnIndex: ev?.turnIndex ?? null,
        excerpt: ev?.excerpt ?? null,
        dimensionKey: d.key,
      });
    } else if (d.criterionStatus === "not_observed" || d.criterionStatus === "source_unavailable") {
      items.push({
        kind: "not_evaluable",
        text: d.incompleteReason || d.whatMissing || `${d.label}: no evaluable`,
        turnIndex: ev?.turnIndex ?? null,
        excerpt: ev?.excerpt ?? null,
        dimensionKey: d.key,
      });
    } else if (d.criterionStatus === "partial") {
      items.push({
        kind: "improvement",
        text: d.whatMissing || `Completar ${d.label} en la próxima visita`,
        turnIndex: ev?.turnIndex ?? null,
        excerpt: ev?.excerpt ?? null,
        dimensionKey: d.key,
      });
    }
  }
  for (const s of args.strengths) {
    items.push({ kind: "strength", text: s, turnIndex: null, excerpt: null, dimensionKey: null });
  }
  for (const w of args.weaknesses) {
    items.push({ kind: "gap", text: w, turnIndex: null, excerpt: null, dimensionKey: null });
  }
  for (const i of args.improvements) {
    items.push({ kind: "improvement", text: i, turnIndex: null, excerpt: null, dimensionKey: null });
  }
  for (const lim of args.knowledge.limitations) {
    items.push({ kind: "not_evaluable", text: lim, turnIndex: null, excerpt: null, dimensionKey: null });
  }
  return items;
}

function deriveReadiness(
  overall: OverallBreakdown,
  knowledge: KnowledgeAvailability,
  hasCritical: boolean,
): "not_ready" | "needs_practice" | "provisionally_ready" | "incomplete_evidence" {
  if (hasCritical) return "not_ready";
  if (!knowledge.sufficientForFullReadiness || overall.hasMandatoryIncomplete) {
    return "incomplete_evidence";
  }
  if (overall.definitiveScore == null) return "incomplete_evidence";
  if (overall.definitiveScore < 50) return "not_ready";
  if (overall.definitiveScore < 75) return "needs_practice";
  return "provisionally_ready";
}

/** Helper for tests: build knowledge gate from simple flags. */
export function knowledgeFromFlags(opts: {
  cards?: number;
  claims?: number;
}): KnowledgeAvailability {
  return assessKnowledgeAvailability({
    approvedCardIds: Array.from({ length: opts.cards ?? 0 }, (_, i) =>
      `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    ),
    approvedClaimCount: opts.claims ?? 0,
  });
}

export type { CommercialOutcomeCode };
