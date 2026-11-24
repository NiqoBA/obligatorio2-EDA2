import { getEnv } from "@/lib/env";

/** Configurable bounds for incremental consolidation (avoid giant LLM responses). */
export type ConsolidationLimits = {
  maxCardsPerGroup: number;
  maxInputTokensPerCall: number;
  maxOutputTokensPerCall: number;
  estOutputTokensPerCard: number;
  overheadInputTokens: number;
  maxGroupAttempts: number;
  charsPerToken: number;
};

export function getConsolidationLimits(
  overrides: Partial<ConsolidationLimits> = {},
): ConsolidationLimits {
  return {
    maxCardsPerGroup: Number(process.env.CONSOLIDATION_MAX_CARDS_PER_GROUP ?? 8),
    maxInputTokensPerCall: Number(process.env.CONSOLIDATION_MAX_INPUT_TOKENS ?? 6_000),
    maxOutputTokensPerCall: Number(process.env.CONSOLIDATION_MAX_OUTPUT_TOKENS ?? 3_500),
    estOutputTokensPerCard: Number(process.env.CONSOLIDATION_EST_OUTPUT_PER_CARD ?? 280),
    overheadInputTokens: 1_200,
    maxGroupAttempts: 2,
    charsPerToken: 4,
    ...overrides,
  };
}

export function estimateTokensFromChars(chars: number, charsPerToken = 4): number {
  if (chars <= 0) return 0;
  return Math.max(1, Math.ceil(chars / charsPerToken));
}

export function estimateCostUsd(inputTokens: number, outputTokens: number): number {
  const env = getEnv();
  return (
    (inputTokens * env.AI_COST_USD_PER_1M_INPUT) / 1_000_000 +
    (outputTokens * env.AI_COST_USD_PER_1M_OUTPUT) / 1_000_000
  );
}

/** Embeddings are billed per input token at their own (much lower) rate. */
export function estimateEmbeddingCostUsd(tokens: number): number {
  return (tokens * getEnv().AI_EMBEDDING_COST_USD_PER_1M) / 1_000_000;
}
