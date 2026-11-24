/**
 * Assessment Engine (diagnostic) — CONTRACTS ONLY (Sprint 2+).
 *
 * Official questions will come from validated content and a calibrated item
 * bank; results will be persisted and auditable. No implementation yet — the
 * Diagnostico route shows a placeholder until the assessment engine exists.
 */

export type CompetencyKind = "scientific" | "commercial";

export interface Competency {
  key: string;
  label: string;
  kind: CompetencyKind;
}

export type QuestionKind = "multiple_choice" | "conceptual_case";

export interface DiagnosticQuestion {
  id: string;
  competencyKey: string;
  kind: QuestionKind;
  text: string;
  options: { id: string; text: string }[];
}

/** Returned after answering. The correct option is revealed only after an answer is recorded. */
export interface AnswerFeedback {
  questionId: string;
  correctOptionId: string;
  isCorrect: boolean;
  explanation: string;
  /** Approved card that backs the explanation, when available. */
  sourceCardId?: string;
}

export interface CompetencyResult {
  competencyKey: string;
  /** 0-100. */
  score: number;
  answered: number;
}

export interface DiagnosticResult {
  attemptId: string;
  overall: number;
  byCompetency: CompetencyResult[];
  strengths: string[];
  improvementAreas: string[];
  recommendedRoute: "personalized" | "from_scratch";
  completedAt: string;
  isOfficial: boolean;
}

export interface DiagnosticAttempt {
  attemptId: string;
  questions: DiagnosticQuestion[];
  estimatedMinutes: number;
  objectives: string[];
}

export interface DiagnosticService {
  start(): Promise<DiagnosticAttempt>;
  answer(attemptId: string, questionId: string, optionId: string): Promise<AnswerFeedback>;
  finish(attemptId: string): Promise<DiagnosticResult>;
}
