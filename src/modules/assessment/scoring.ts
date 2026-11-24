/**
 * Pure scoring rules for diagnostic attempts.
 * Distinguishes NOT_ASSESSED (no items for competency) from score 0 (all wrong).
 */

import type { MasteryState } from "./types";

export interface ItemScoreInput {
  competencyId: string;
  isCorrect: boolean | null;
  unanswered: boolean;
}

export interface CompetencyScoreResult {
  competencyId: string;
  score: number | null;
  itemsAsked: number;
  itemsCorrect: number;
  itemsUnanswered: number;
  proposedMastery: MasteryState;
}

/** Map a competency score (0–100) to a mastery proposal. Null → not_assessed. */
export function scoreToMastery(score: number | null): MasteryState {
  if (score == null) return "not_assessed";
  if (score < 40) return "needs_foundation";
  if (score < 70) return "developing";
  if (score < 90) return "proficient";
  return "advanced";
}

export function scoreCompetencies(items: ItemScoreInput[]): CompetencyScoreResult[] {
  const by = new Map<string, ItemScoreInput[]>();
  for (const it of items) {
    const list = by.get(it.competencyId) ?? [];
    list.push(it);
    by.set(it.competencyId, list);
  }
  return [...by.entries()].map(([competencyId, list]) => {
    const itemsAsked = list.length;
    const itemsUnanswered = list.filter((x) => x.unanswered).length;
    const answered = list.filter((x) => !x.unanswered);
    const itemsCorrect = answered.filter((x) => x.isCorrect === true).length;
    // Competency with only unanswered items → not assessed (null), not zero.
    const score =
      answered.length === 0 ? null : Math.round((itemsCorrect / answered.length) * 100);
    return {
      competencyId,
      score,
      itemsAsked,
      itemsCorrect,
      itemsUnanswered,
      proposedMastery: scoreToMastery(score),
    };
  });
}

export function overallScore(results: CompetencyScoreResult[]): number | null {
  const assessed = results.filter((r) => r.score != null);
  if (assessed.length === 0) return null;
  return Math.round(assessed.reduce((a, r) => a + (r.score ?? 0), 0) / assessed.length);
}
