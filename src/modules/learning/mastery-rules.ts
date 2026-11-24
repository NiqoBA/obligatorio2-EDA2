/**
 * Backend rules that apply evidence → mastery. The LLM may propose a result;
 * only these rules mutate persistent mastery.
 */

import type { EvidenceResult, MasteryState } from "@/modules/assessment/types";

const RANK: Record<MasteryState, number> = {
  not_assessed: 0,
  needs_foundation: 1,
  developing: 2,
  proficient: 3,
  advanced: 4,
};

export function applyEvidenceToMastery(
  current: MasteryState,
  result: EvidenceResult,
  opts: { criticalBlocksPromotion?: boolean } = {},
): MasteryState {
  if (result === "incomplete") return current;
  if (result === "critical_error") return "needs_foundation";
  if (result === "incorrect") {
    if (current === "advanced" || current === "proficient") return "developing";
    if (current === "developing") return "needs_foundation";
    return current === "not_assessed" ? "needs_foundation" : current;
  }
  if (result === "partial") {
    if (current === "not_assessed" || current === "needs_foundation") return "developing";
    return current;
  }
  // correct
  if (opts.criticalBlocksPromotion) return current;
  if (current === "not_assessed" || current === "needs_foundation") return "developing";
  if (current === "developing") return "proficient";
  if (current === "proficient") return "advanced";
  return current;
}

export function canCompleteObjective(args: {
  evidence: { result: EvidenceResult }[];
  minCorrect: number;
}): boolean {
  const usable = args.evidence.filter((e) => e.result !== "incomplete");
  if (usable.some((e) => e.result === "critical_error")) return false;
  const correct = usable.filter((e) => e.result === "correct").length;
  return correct >= args.minCorrect && usable.length >= args.minCorrect;
}

export function masteryRank(s: MasteryState): number {
  return RANK[s];
}

/** Personalized plan: skip detailed work when mastery is already proficient+. */
export function needsDeepWork(state: MasteryState): boolean {
  return masteryRank(state) < RANK.proficient;
}
