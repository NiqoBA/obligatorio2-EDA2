/**
 * Pure ranking for the coach's knowledge retrieval (no I/O).
 *
 * Objective-linked cards are a PEDAGOGICAL PRIORITY, never an exclusive filter:
 *  - candidates come from a global search over ALL official cards AND a search restricted to
 *    the objective's cards (so a linked card is considered even when it is not in the global top);
 *  - central (linked) cards get a small boost; complementary cards compete on relevance;
 *  - a relevance floor drops noise, and `sufficient=false` tells the coach to admit it has no
 *    approved evidence for the question.
 */

export type RankInput = {
  cardId: string;
  score: number;
  usageClassification: string;
};

export type RankedHit<T extends RankInput> = T & {
  role: "central" | "complementario";
  finalScore: number;
  internalUse: boolean;
};

export type CoachRankingOptions = {
  /** Max cards handed to the coach in one turn. */
  limit?: number;
  /** Boost added to linked (central) cards. Small: relevance still dominates. */
  priorityBoost?: number;
  /** Absolute cosine floor below which a card is considered unrelated. */
  minRelevance?: number;
  /** Cards more than this below the best hit are dropped (relative floor). */
  relativeWindow?: number;
  /** Best relevance needed to consider the evidence sufficient. */
  sufficientRelevance?: number;
  /** Slots always available to complementary cards when relevant ones exist. */
  minComplementarySlots?: number;
  /** Slots always available to relevant linked (central) cards, even if others score higher. */
  minCentralSlots?: number;
};

/**
 * Provisional defaults for text-embedding-3-small. Recalibrate with real coach queries
 * (query→card similarities differ from card→card similarities).
 */
export const COACH_RANKING_DEFAULTS: Required<CoachRankingOptions> = {
  limit: 8,
  priorityBoost: 0.05,
  minRelevance: 0.3,
  relativeWindow: 0.2,
  sufficientRelevance: 0.4,
  minComplementarySlots: 2,
  minCentralSlots: 2,
};

export function rankCoachKnowledge<T extends RankInput>(input: {
  global: T[];
  priority: T[];
  priorityCardIds: Iterable<string>;
  options?: CoachRankingOptions;
}): { hits: RankedHit<T>[]; sufficient: boolean; bestRelevance: number; consideredCards: number } {
  const o = { ...COACH_RANKING_DEFAULTS, ...(input.options ?? {}) };
  const central = new Set(input.priorityCardIds);

  // Merge both candidate sets (same card may come from both searches: keep the best score).
  const byCard = new Map<string, T>();
  for (const h of [...input.global, ...input.priority]) {
    const prev = byCard.get(h.cardId);
    if (!prev || h.score > prev.score) byCard.set(h.cardId, h);
  }
  const candidates = [...byCard.values()];
  const bestRelevance = candidates.reduce((m, h) => Math.max(m, h.score), 0);
  const floor = Math.max(o.minRelevance, bestRelevance - o.relativeWindow);

  const relevant = candidates
    .filter((h) => h.score >= (central.has(h.cardId) ? o.minRelevance : floor))
    .map((h) => {
      const isCentral = central.has(h.cardId);
      return {
        ...h,
        role: isCentral ? ("central" as const) : ("complementario" as const),
        finalScore: h.score + (isCentral ? o.priorityBoost : 0),
        internalUse: h.usageClassification === "internal_operational",
      };
    })
    .sort((a, b) => b.finalScore - a.finalScore);

  // Reserved slots: relevant linked cards are always present for the objective, and linked cards
  // never crowd out every other relevant (complementary) card. The rest compete on finalScore.
  const reserved = [
    ...relevant.filter((h) => h.role === "central").slice(0, o.minCentralSlots),
    ...relevant.filter((h) => h.role === "complementario").slice(0, o.minComplementarySlots),
  ];
  const rest = relevant.filter((h) => !reserved.includes(h));
  const hits = [...reserved, ...rest]
    .slice(0, Math.max(o.limit, reserved.length))
    .sort((a, b) => b.finalScore - a.finalScore);

  return {
    hits,
    sufficient: hits.length > 0 && bestRelevance >= o.sufficientRelevance,
    bestRelevance,
    consideredCards: candidates.length,
  };
}
