import { DomainError } from "@/lib/errors";
import { embedTexts, getEmbeddingProvider } from "@/modules/ai/registry";
import type { Actor } from "@/modules/auth/permissions";
import { type CoachRankingOptions, type RankedHit, rankCoachKnowledge } from "./coach-ranking";
import { type SearchResult, searchByVector, searchInputSchema } from "./search";

export type CoachKnowledgeHit = RankedHit<SearchResult>;

export type CoachRetrieval = {
  hits: CoachKnowledgeHit[];
  /** False → the coach must say there is no sufficient approved evidence. */
  sufficient: boolean;
  bestRelevance: number;
  /** Distinct cards evaluated across both searches (for diagnostics). */
  consideredCards: number;
};

type Input = {
  query: string;
  productId: string;
  marketId: string;
  /** Cards linked to the active objective: pedagogical priority, NOT a filter. */
  priorityCardIds: string[];
  options?: CoachRankingOptions;
  /** false → hits come without citations (load them later with `loadCardEvidence`). */
  withEvidence?: boolean;
  /** true → hits without their full texts (title + matched segment); load them with `loadCardTexts`. */
  lean?: boolean;
};

/** Global candidates per turn (all official cards of the scope). */
const GLOBAL_CANDIDATES = 12;
/** Max linked cards scored per turn (search restricted to the objective's cards). */
const PRIORITY_CANDIDATES = 20;

/**
 * Coach retrieval over ALL approved, published, in-force, authorized cards of the user's
 * product × market (same official filters as `searchKnowledge`), with the objective's linked
 * cards searched separately so they are always considered, then a single relevance ranking.
 */
export async function retrieveCoachKnowledge(actor: Actor, input: Input): Promise<CoachRetrieval> {
  const provider = getEmbeddingProvider();
  if (!provider) throw new DomainError("AI_UNAVAILABLE", "La búsqueda semántica no está disponible.");
  const { vectors } = await embedTexts([input.query], { purpose: "knowledge_search", organizationId: actor.organizationId });
  return retrieveCoachKnowledgeByVector(actor, input, vectors[0]!, provider.model);
}

/** Same as `retrieveCoachKnowledge` with a precomputed query vector. Exported for testing. */
export async function retrieveCoachKnowledgeByVector(
  actor: Actor,
  input: Input,
  queryVector: number[],
  embeddingModel: string,
): Promise<CoachRetrieval> {
  const query = input.query.trim().length >= 3 ? input.query.slice(0, 1000) : "consulta del objetivo";
  const base = searchInputSchema.parse({
    query,
    productId: input.productId,
    marketId: input.marketId,
    limit: GLOBAL_CANDIDATES,
  });
  const priorityIds = [...new Set(input.priorityCardIds)];
  const [global, priority] = await Promise.all([
    searchByVector(actor, base, queryVector, embeddingModel, { withEvidence: input.withEvidence, lean: input.lean }),
    priorityIds.length === 0
      ? Promise.resolve([] as SearchResult[])
      : searchByVector(
          actor,
          { ...base, limit: Math.min(PRIORITY_CANDIDATES, priorityIds.length) },
          queryVector,
          embeddingModel,
          { cardIds: priorityIds, withEvidence: input.withEvidence, lean: input.lean },
        ),
  ]);
  return rankCoachKnowledge({ global, priority, priorityCardIds: priorityIds, options: input.options });
}
