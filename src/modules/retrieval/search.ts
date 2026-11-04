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
): Promise<SearchResult[]> {
  requirePermission(actor, "knowledge:search");
  requireMarketAccess(actor, params.marketId);
  const db = getDb();
  const vectorLiteral = `[${queryVector.join(",")}]`;
  const distance = sql<number>`(${cardEmbeddings.embedding} <=> ${vectorLiteral}::vector)`;

  // Best segment per card version, then top-k cards.
  const rows = await db
    .select({
      cardId: knowledgeCards.id,
      version: knowledgeCardVersions,
      category: knowledgeCategories.name,
      segment: cardEmbeddings.content,
      distance,
    })
    .from(cardEmbeddings)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, cardEmbeddings.cardVersionId))
    .innerJoin(knowledgeCards, eq(knowledgeCards.publishedVersionId, knowledgeCardVersions.id))
    .leftJoin(knowledgeCategories, eq(knowledgeCategories.id, knowledgeCardVersions.categoryId))
    .where(
      and(
        eq(knowledgeCards.organizationId, actor.organizationId),
        eq(knowledgeCards.productId, params.productId),
        eq(knowledgeCards.marketId, params.marketId),
        isNull(knowledgeCards.archivedAt),
        eq(knowledgeCardVersions.status, "approved"),
        isNull(knowledgeCardVersions.invalidatedAt),
        gt(knowledgeCardVersions.expiresAt, sql`now()`),
        inArray(knowledgeCardVersions.usageClassification, params.usageClassifications),
        eq(cardEmbeddings.model, embeddingModel),
      ),
    )
    .orderBy(distance)
    .limit(params.limit * 4);

  const best = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!best.has(r.version.id)) best.set(r.version.id, r);
  const top = [...best.values()].slice(0, params.limit);
  if (top.length === 0) return [];

  const evidence = await db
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
    .where(
      inArray(
        cardEvidence.cardVersionId,
        top.map((t) => t.version.id),
      ),
    );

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
    citations: evidence
      .filter((e) => e.cardVersionId === r.version.id)
      .map(({ cardVersionId: _omit, ...c }) => c),
  }));
}
