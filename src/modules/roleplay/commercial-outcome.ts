/**
 * Commercial visit outcome — independent from competency scores.
 * Getting an order is neither necessary nor sufficient for a good visit.
 */

export const COMMERCIAL_OUTCOME_CODES = [
  "evidence_review_agreed",
  "follow_up_agreed",
  "objection_resolved",
  "objection_pending",
  "appropriate_non_adoption",
  "ordering_interest",
  "no_next_step",
  "visit_interrupted",
] as const;

export type CommercialOutcomeCode = (typeof COMMERCIAL_OUTCOME_CODES)[number];

export type CommercialOutcome = {
  code: CommercialOutcomeCode;
  label: string;
  /** Whether the outcome matches an acceptable result for the scenario. */
  alignedWithScenario: boolean;
  dependsOn: Array<"representative" | "physician" | "external" | "missing_documentation">;
  note: string;
};

const LABELS: Record<CommercialOutcomeCode, string> = {
  evidence_review_agreed: "Revisión de evidencia acordada",
  follow_up_agreed: "Seguimiento acordado",
  objection_resolved: "Objeción resuelta",
  objection_pending: "Objeción pendiente",
  appropriate_non_adoption: "No adopción apropiada",
  ordering_interest: "Interés en solicitud",
  no_next_step: "Sin próximo paso",
  visit_interrupted: "Visita interrumpida",
};

export function labelForOutcome(code: CommercialOutcomeCode): string {
  return LABELS[code];
}

/** Normalize LLM/free-text outcome into a structured code when possible. */
export function normalizeCommercialOutcome(input: {
  code?: string | null;
  freeText?: string | null;
  acceptableOutcomes?: string[];
  physicianNextStepWillingness?: number;
  activeObjectionCount?: number;
}): CommercialOutcome {
  const raw = (input.code ?? "").toLowerCase().trim();
  let code: CommercialOutcomeCode | null = COMMERCIAL_OUTCOME_CODES.find((c) => c === raw) ?? null;
  const text = `${input.freeText ?? ""} ${raw}`.toLowerCase();

  if (!code) {
    if (/no\s*adopci|no corresponde|sin pacientes|no indicado|non-?adoption/.test(text)) {
      code = "appropriate_non_adoption";
    } else if (/evidencia|publicaci|document|revisi[oó]n|material/.test(text) && /acord|acept|env/.test(text)) {
      code = "evidence_review_agreed";
    } else if (/seguimiento|segunda convers|follow.?up|pr[oó]xima/.test(text)) {
      code = "follow_up_agreed";
    } else if (/solicitud|pedir la prueba|ordering|order/.test(text)) {
      code = "ordering_interest";
    } else if (/objeci[oó]n.*resol|resolvi[oó].*objeci/.test(text)) {
      code = "objection_resolved";
    } else if (/objeci[oó]n.*pend|pendiente/.test(text)) {
      code = "objection_pending";
    } else if (/interrump|abandon/.test(text)) {
      code = "visit_interrupted";
    } else if ((input.physicianNextStepWillingness ?? 0) >= 0.35) {
      code = "follow_up_agreed";
    } else if ((input.activeObjectionCount ?? 0) > 0) {
      code = "objection_pending";
    } else {
      code = "no_next_step";
    }
  }

  const acceptable = (input.acceptableOutcomes ?? []).map((a) => a.toLowerCase());
  const alignedWithScenario =
    acceptable.length === 0 ||
    acceptable.some(
      (a) =>
        a.includes(code!.replace(/_/g, " ")) ||
        text.includes(a.slice(0, 24)) ||
        a.includes(LABELS[code!].toLowerCase().slice(0, 20)),
    ) ||
    (code === "evidence_review_agreed" && acceptable.some((a) => /evidenc|ficha|document|limitac/.test(a))) ||
    (code === "follow_up_agreed" && acceptable.some((a) => /seguim|informativ|segunda/.test(a))) ||
    (code === "appropriate_non_adoption" && acceptable.some((a) => /no corresponde|no forzar|no candidato/.test(a)));

  const dependsOn: CommercialOutcome["dependsOn"] = ["representative"];
  if (code === "evidence_review_agreed" || code === "follow_up_agreed" || code === "ordering_interest") {
    dependsOn.push("physician");
  }
  if (code === "evidence_review_agreed") dependsOn.push("missing_documentation");
  if (code === "appropriate_non_adoption") dependsOn.push("external");

  return {
    code,
    label: LABELS[code],
    alignedWithScenario,
    dependsOn,
    note: input.freeText?.trim() || LABELS[code],
  };
}
