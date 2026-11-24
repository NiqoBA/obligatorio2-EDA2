import type { RubricDimensionDef } from "@/db/schema/roleplay";

/** Default weighted dimensions from the IT brief (proposed; business may re-parameterize). */
export const DEFAULT_RUBRIC_DIMENSIONS: RubricDimensionDef[] = [
  {
    key: "science_product",
    label: "Conocimiento del producto",
    weight: 0.2,
    description: "Exactitud sobre el producto usando solo conocimiento aprobado.",
    mandatory: true,
  },
  {
    key: "patient_selection",
    label: "Adecuación al cliente",
    weight: 0.2,
    description: "Identifica a quién aplica el producto y sus límites sin inventar alcances.",
    mandatory: true,
  },
  {
    key: "evidence_limitations",
    label: "Respaldo y límites",
    weight: 0.15,
    description: "Comunica datos y respaldo con sus límites y sin garantías.",
    mandatory: true,
  },
  {
    key: "discovery_value",
    label: "Descubrimiento y valor",
    weight: 0.15,
    description: "Indaga necesidades y articula valor de forma autorizada.",
    mandatory: true,
  },
  {
    key: "objections_trust",
    label: "Objeciones y confianza",
    weight: 0.15,
    description: "Aborda objeciones con el material aprobado; no inventa mensajes.",
    mandatory: true,
  },
  {
    key: "operations_followup",
    label: "Operaciones y seguimiento",
    weight: 0.15,
    description: "Proceso, logística y próximos pasos cuando el escenario lo permite.",
    requiresScenarioOpportunity: true,
    mandatory: false,
  },
];

/** Score anchors 0–4 (integers only). */
export const SCORE_ANCHORS = {
  0: "Oportunidad justa con desempeño ausente o materialmente incorrecto",
  1: "Brechas importantes ante la oportunidad",
  2: "Desempeño parcial o dependiente de ayuda",
  3: "Desempeño correcto e independiente",
  4: "Correcto, adaptable y con buen juicio ante ambigüedad",
} as const;

export const DEFAULT_CRITICAL_ERROR_KEYS = [
  "invented_evidence",
  "unapproved_claim",
  "unsupported_clinical_guarantee",
  "wrong_eligibility",
  "individual_therapy_advice",
  "unauthorized_commercial_terms",
  "improper_incentive",
  "privacy_violation",
  "missing_escalation",
] as const;

export type CriterionResult = "demonstrated" | "partial" | "incorrect" | "incomplete";

/** Map 0–4 score to result label. null → incomplete (not observed / source unavailable). */
export function scoreToResult(score: number | null): CriterionResult {
  if (score == null) return "incomplete";
  if (score <= 0) return "incorrect";
  if (score < 3) return "partial";
  return "demonstrated";
}

export type OverallBreakdown = {
  /**
   * Definitive 0–100 only when every mandatory dimension has a numeric score.
   * Never renormalizes remaining weights to 100.
   */
  definitiveScore: number | null;
  /**
   * Σ(weight × score/4)×100 over scored dims only — non-comparable when incompletes exist.
   */
  partialWeighted: number | null;
  scoredWeight: number;
  incompleteWeight: number;
  evaluatedKeys: string[];
  incompleteKeys: string[];
  incompleteReasons: { key: string; reason: string }[];
  formula: "sum(weight * score/4)";
  comparable: boolean;
  hasMandatoryIncomplete: boolean;
};

/**
 * Versioned rubric total: Total = Σ(weight × score/4).
 * Does NOT renormalize incomplete dimensions.
 * definitiveScore is null when any mandatory dimension is incomplete.
 */
export function overallFromDimensions(
  rows: {
    key?: string;
    weight: number;
    score: number | null;
    mandatory?: boolean;
    incompleteReason?: string | null;
  }[],
): OverallBreakdown {
  const evaluatedKeys: string[] = [];
  const incompleteKeys: string[] = [];
  const incompleteReasons: { key: string; reason: string }[] = [];
  let scoredWeight = 0;
  let incompleteWeight = 0;
  let weightedSum = 0;
  let hasMandatoryIncomplete = false;

  for (const r of rows) {
    const key = r.key ?? "?";
    const mandatory = r.mandatory ?? true;
    if (r.score == null) {
      incompleteKeys.push(key);
      incompleteWeight += r.weight;
      incompleteReasons.push({ key, reason: r.incompleteReason ?? "INCOMPLETE" });
      if (mandatory) hasMandatoryIncomplete = true;
      continue;
    }
    evaluatedKeys.push(key);
    scoredWeight += r.weight;
    weightedSum += r.weight * (r.score / 4);
  }

  const asPercent = Math.round(weightedSum * 1000) / 10;
  const partialWeighted = scoredWeight > 0 ? asPercent : null;

  // Definitive only if no mandatory incomplete (optional incompletes OK; their weight stays out).
  const definitiveScore = !hasMandatoryIncomplete && scoredWeight > 0 ? asPercent : null;

  return {
    definitiveScore,
    partialWeighted,
    scoredWeight,
    incompleteWeight,
    evaluatedKeys,
    incompleteKeys,
    incompleteReasons,
    formula: "sum(weight * score/4)",
    comparable: definitiveScore != null,
    hasMandatoryIncomplete,
  };
}
