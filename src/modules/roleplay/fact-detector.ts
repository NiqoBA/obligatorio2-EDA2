import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { knowledgeCardVersions, knowledgeCards, products } from "@/db/schema";
import { createFactDetector, type FactDetector, productGlossary } from "./statements-generic";
import { productAcronyms } from "./voice/terms";
import { companyName } from "@/modules/branding/company";

const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; detector: FactDetector; acronyms: string[]; names: string[] }>();

/**
 * Fact detector of a product (any industry): its name plus the distinctive vocabulary of its approved
 * cards. Cached a few minutes per product (two queries on a miss). Never throws: on error, the
 * generic detector (figures and support words) is used.
 */
export async function productFactDetector(organizationId: string, productId: string): Promise<FactDetector> {
  const key = `${organizationId}:${productId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.detector;
  try {
    const db = getDb();
    const [product, cards] = await Promise.all([
      db
        .select({ name: products.name, slug: products.slug })
        .from(products)
        .where(and(eq(products.id, productId), eq(products.organizationId, organizationId)))
        .limit(1)
        .then((r) => r[0]),
      db
        .select({ title: knowledgeCardVersions.title, concept: knowledgeCardVersions.mainConcept, keyPoints: knowledgeCardVersions.keyPoints })
        .from(knowledgeCards)
        .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.publishedVersionId))
        .where(
          and(
            eq(knowledgeCards.organizationId, organizationId),
            eq(knowledgeCards.productId, productId),
            isNull(knowledgeCards.archivedAt),
            eq(knowledgeCardVersions.status, "approved"),
          ),
        ),
    ]);
    const texts = cards.flatMap((c) => [c.title, c.concept, ...(c.keyPoints ?? [])]);
    const detector = createFactDetector({ productNames: [product?.name ?? "", product?.slug ?? ""], glossary: productGlossary(texts) });
    cache.set(key, { at: Date.now(), detector, acronyms: productAcronyms(texts), names: [product?.name ?? "", product?.slug ?? ""].filter(Boolean) });
    return detector;
  } catch (e) {
    console.error("[roleplay] fact detector unavailable:", e instanceof Error ? e.message : e);
    return createFactDetector({ productNames: [], glossary: new Set() });
  }
}

/** Acronyms of a product's approved cards (voice transcription priming and dubious-term checks). */
export async function productVoiceAcronyms(organizationId: string, productId: string): Promise<string[]> {
  await productFactDetector(organizationId, productId);
  return cache.get(`${organizationId}:${productId}`)?.acronyms ?? [];
}

/** Number of most frequent acronyms of a product treated as ubiquitous (never a specific source). */
const UBIQUITOUS_ACRONYMS = 5;

/** Terms that never identify a specific source: product and company names, ubiquitous acronyms. */
export async function productEntityIgnore(organizationId: string, productId: string): Promise<string[]> {
  const [company] = await Promise.all([companyName(organizationId), productFactDetector(organizationId, productId)]);
  const hit = cache.get(`${organizationId}:${productId}`);
  return [...(hit?.names ?? []), company, ...(hit?.acronyms ?? []).slice(0, UBIQUITOUS_ACRONYMS)];
}
