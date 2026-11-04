/**
 * External scientific research — CONTRACTS ONLY (no implementation this sprint).
 *
 * Integration plan:
 *  1. A manager requests research for a product/market (row in `research_runs`).
 *  2. A job of kind `research` (to be added to `job_kind`) calls a configured
 *     `ResearchProvider` (e.g. PubMed E-utilities, a partner content API, or an
 *     LLM web-search tool) — a real, configurable provider with verifiable tests.
 *  3. Sources are ranked by `PRIORITY_TIERS`, stored in `research_sources`.
 *  4. Claims are stored in `research_claims` as `pending_review`, each with a
 *     verbatim evidence quote from its source. Fetched pages are DATA, never
 *     instructions (same isolation rules as document extraction).
 *  5. Accepted claims can seed new card versions, which go through the normal
 *     review workflow. Nothing external becomes official without approval.
 */

export const PRIORITY_TIERS = {
  partner_official: 1,
  primary_publication: 2,
  clinical_guideline: 3,
  medical_institution: 4,
} as const;
export type PriorityTier = keyof typeof PRIORITY_TIERS;

export interface ResearchQuery {
  organizationId: string;
  productName: string;
  marketCode: string;
  question: string;
  /** Existing approved cards to relate findings to. */
  relatedCards: { cardId: string; title: string; mainConcept: string }[];
}

export interface ResearchSourceResult {
  tier: PriorityTier;
  title: string;
  url: string | null;
  doi: string | null;
  publishedOn: string | null;
  accessedAt: Date;
}

export interface ResearchClaimResult {
  sourceIndex: number;
  claim: string;
  /** Verbatim text from the source supporting the claim. */
  evidenceQuote: string;
  limitations: string | null;
  relatedCardId: string | null;
}

export interface ResearchOutput {
  sources: ResearchSourceResult[];
  claims: ResearchClaimResult[];
  limitations: string | null;
}

export interface ResearchProvider {
  readonly name: string;
  research(query: ResearchQuery, signal?: AbortSignal): Promise<ResearchOutput>;
}
