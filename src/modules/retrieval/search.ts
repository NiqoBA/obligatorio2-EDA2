import { visibleIn } from "@/modules/catalog/audience";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  cardEmbeddings,
  cardEvidence,
  documentChunks,
  documentVersions,
  documents,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeCategories,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { embedTexts, getEmbeddingProvider } from "@/modules/ai/registry";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";

/** Classifications that official retrieval may ever return. `pending_review` never qualifies. */
export const OFFICIAL_USAGE = ["scientific_educational", "internal_operational", "commercial_authorized"] as const;
export type OfficialUsage = (typeof OFFICIAL_USAGE)[number];

export const searchInputSchema = z.object({
  query: z.string().trim().min(3, "La consulta debe tener al menos 3 caracteres").max(1000),
  productId: z.uuid(),
  marketId: z.uuid(),
  usageClassifications: z.array(z.enum(OFFICIAL_USAGE)).min(1).default([...OFFICIAL_USAGE]),
  limit: z.number().int().min(1).max(20).default(8),
});
export type SearchInput = z.input<typeof searchInputSchema>;

export interface Citation {
  quote: string | null;
  locator: string | null;
  documentId: string;
  documentTitle: string;
  documentVersionId: string;
  documentVersionNumber: number;
  originalFilename: string;
  chunkId: string;
}

export interface SearchResult {
  cardId: string;
  cardVersionId: string;
  versionNumber: number;
  title: string;
  mainConcept: string;
  introExplanation: string;
  keyPoints: string[];
  limitations: string[];
  category: string | null;
  usageClassification: OfficialUsage;
  reviewedAt: Date | null;
  expiresAt: Date | null;
  score: number;
  matchedSegment: string;
  citations: Citation[];
}

/**
 * Semantic search over OFFICIAL knowledge only. Mandatory filters are applied
 * inside the SQL query (not post-filtered):
 *  - organization, product and market (market must be in the actor's scope)
 *  - only the card's published version, card not archived, status approved
 *  - only versions IN FORCE: not expired (expires_at > now) and not invalidated
 *  - usage classification in the requested official set
 *  - embeddings produced by the currently configured model
 */
export async function searchKnowledge(actor: Actor, input: SearchInput): Promise<SearchResult[]> {
  requirePermission(actor, "knowledge:search");
  const params = searchInputSchema.parse(input);
  requireMarketAccess(actor, params.marketId);

  const provider = getEmbeddingProvider();
  if (!provider) {
    throw new DomainError("AI_UNAVAILABLE", "La búsqueda semántica no está disponible: falta configurar OPENAI_API_KEY.");
  }
  const { vectors } = await embedTexts([params.query], {
    purpose: "knowledge_search",
    organizationId: actor.organizationId,
  });
  const queryVector = vectors[0]!;
  return searchByVector(actor, params, queryVector, provider.model);
}

/** Vector search with all official-content filters. Exported for testing. */
export async function searchByVector(
  actor: Actor,
  params: z.output<typeof searchInputSchema>,
  queryVector: number[],
  embeddingModel: string,
  opts: {
    /** Restrict the search to these cards (e.g. the active objective's linked cards). */
    cardIds?: string[];
    /**
     * false → skip the evidence query (citations: []); the caller loads it later with
     * `loadCardEvidence`, off the critical path (e.g. while the model is generating).
     */
    withEvidence?: boolean;
    /**
     * true → mainConcept, introExplanation, keyPoints and limitations come empty (title and
     * matched segment only), so the result stays small; load them later with `loadCardTexts`.
     */
    lean?: boolean;
  } = {},
): Promise<SearchResult[]> {
  if (opts.cardIds && opts.cardIds.length === 0) return [];
  requirePermission(actor, "knowledge:search");
  requireMarketAccess(actor, params.marketId);
  const db = getDb();
  const vectorLiteral = `[${queryVector.join(",")}]`;
  const distance = sql<number>`(${cardEmbeddings.embedding} <=> ${vectorLiteral}::vector)`;

  // Best segment per card version (DISTINCT ON), then the top-k versions — all inside the
  // database, returning only the k rows and the columns used. The remote database is ~140 ms
  // away and TCP restarts slow-start after a few idle seconds, so shipping 4×k full version
  // rows (~0.3 MB) cost 3–4 extra round trips (~0.6 s) on every first query after a pause.
  const best = db
    .selectDistinctOn([cardEmbeddings.cardVersionId], {
      versionId: sql<string>`${cardEmbeddings.cardVersionId}`.as("best_version_id"),
      cardId: sql<string>`${knowledgeCards.id}`.as("best_card_id"),
      segment: sql<string>`${cardEmbeddings.content}`.as("best_segment"),
      distance: distance.as("best_distance"),
    })
    .from(cardEmbeddings)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, cardEmbeddings.cardVersionId))
    .innerJoin(knowledgeCards, eq(knowledgeCards.publishedVersionId, knowledgeCardVersions.id))
    .where(
      and(
        eq(knowledgeCards.organizationId, actor.organizationId),
        eq(knowledgeCards.productId, params.productId),
        visibleIn(knowledgeCards, params.marketId),
        isNull(knowledgeCards.archivedAt),
        eq(knowledgeCardVersions.status, "approved"),
        isNull(knowledgeCardVersions.invalidatedAt),
        gt(knowledgeCardVersions.expiresAt, sql`now()`),
        inArray(knowledgeCardVersions.usageClassification, params.usageClassifications),
        eq(cardEmbeddings.model, embeddingModel),
        // Cards folded into a consolidated card are never served on their own.
        isNull(knowledgeCards.supersededByCardId),
        // Content with an open scientific conflict (on any of its versions) is not official.
        sql`not exists (
          select 1 from knowledge_conflicts kc
          join knowledge_card_versions kcv on jsonb_exists(kc.source_card_version_ids, kcv.id::text)
          where kc.status = 'open' and kcv.card_id = ${knowledgeCards.id}
        )`,
        ...(opts.cardIds ? [inArray(knowledgeCards.id, opts.cardIds)] : []),
      ),
    )
    // Bare output alias: reuses the computed distance instead of sending the vector twice.
    .orderBy(cardEmbeddings.cardVersionId, sql`best_distance`)
    .as("best");

  const top = await db
    .select({
      cardId: best.cardId,
      segment: best.segment,
      distance: best.distance,
      version: {
        id: knowledgeCardVersions.id,
        versionNumber: knowledgeCardVersions.versionNumber,
        title: knowledgeCardVersions.title,
        mainConcept: opts.lean ? sql<string>`''` : knowledgeCardVersions.mainConcept,
        introExplanation: opts.lean ? sql<string>`''` : knowledgeCardVersions.introExplanation,
        keyPoints: opts.lean ? sql<string[]>`'{}'::text[]` : knowledgeCardVersions.keyPoints,
        limitations: opts.lean ? sql<string[]>`'{}'::text[]` : knowledgeCardVersions.limitations,
        usageClassification: knowledgeCardVersions.usageClassification,
        reviewedAt: knowledgeCardVersions.reviewedAt,
        expiresAt: knowledgeCardVersions.expiresAt,
      },
      category: knowledgeCategories.name,
    })
    .from(best)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, best.versionId))
    .leftJoin(knowledgeCategories, eq(knowledgeCategories.id, knowledgeCardVersions.categoryId))
    .orderBy(best.distance)
    .limit(params.limit);
  if (top.length === 0) return [];

  const evidence = opts.withEvidence === false ? new Map<string, SearchResult["citations"]>() : await loadCardEvidence(top.map((t) => t.version.id));

  return top.map((r) => ({
    cardId: r.cardId,
    cardVersionId: r.version.id,
    versionNumber: r.version.versionNumber,
    title: r.version.title,
    mainConcept: r.version.mainConcept,
    introExplanation: r.version.introExplanation,
    keyPoints: r.version.keyPoints,
    limitations: r.version.limitations,
    category: r.category,
    usageClassification: r.version.usageClassification as OfficialUsage,
    reviewedAt: r.version.reviewedAt,
    expiresAt: r.version.expiresAt,
    score: Math.round((1 - Number(r.distance)) * 1000) / 1000,
    matchedSegment: r.segment,
    citations: evidence.get(r.version.id) ?? [],
  }));
}

/** Full approved texts of the given card versions (complements a `lean` search), by version id. */
export async function loadCardTexts(
  cardVersionIds: string[],
): Promise<Map<string, Pick<SearchResult, "mainConcept" | "introExplanation" | "keyPoints" | "limitations">>> {
  if (cardVersionIds.length === 0) return new Map();
  const rows = await getDb()
    .select({
      id: knowledgeCardVersions.id,
      mainConcept: knowledgeCardVersions.mainConcept,
      introExplanation: knowledgeCardVersions.introExplanation,
      keyPoints: knowledgeCardVersions.keyPoints,
      limitations: knowledgeCardVersions.limitations,
    })
    .from(knowledgeCardVersions)
    .where(inArray(knowledgeCardVersions.id, cardVersionIds));
  return new Map(rows.map(({ id, ...t }) => [id, t]));
}

/** Source evidence (document, version, quote) of the given card versions, by version id. */
export async function loadCardEvidence(cardVersionIds: string[]): Promise<Map<string, SearchResult["citations"]>> {
  const out = new Map<string, SearchResult["citations"]>();
  if (cardVersionIds.length === 0) return out;
  const rows = await getDb()
    .select({
      cardVersionId: cardEvidence.cardVersionId,
      quote: cardEvidence.quote,
      locator: cardEvidence.locator,
      chunkId: documentChunks.id,
      documentId: documents.id,
      documentTitle: documents.title,
      documentVersionId: documentVersions.id,
      documentVersionNumber: documentVersions.versionNumber,
      originalFilename: documentVersions.originalFilename,
    })
    .from(cardEvidence)
    .innerJoin(documentChunks, eq(documentChunks.id, cardEvidence.chunkId))
    .innerJoin(documentVersions, eq(documentVersions.id, documentChunks.documentVersionId))
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(inArray(cardEvidence.cardVersionId, cardVersionIds));
  for (const { cardVersionId, ...c } of rows) out.set(cardVersionId, [...(out.get(cardVersionId) ?? []), c]);
  return out;
}
