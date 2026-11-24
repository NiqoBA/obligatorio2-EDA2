export type MasteryState =
  | "not_assessed"
  | "needs_foundation"
  | "developing"
  | "proficient"
  | "advanced";

export type AssessmentItemKind = "multiple_choice" | "multi_select" | "short_answer" | "clinical_case";

export type EvidenceResult = "correct" | "partial" | "incorrect" | "incomplete" | "critical_error";
