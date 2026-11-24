import "server-only";

import { and, eq, isNull, or } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { knowledgeCategories } from "@/db/schema";
import { findSameTopic, topicSlug } from "@/lib/topics";

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Conn = Db | Tx;

export type Topic = { id: string; slug: string; name: string };

/** Topics offered for a product: organization-wide ones plus the ones found in that product. */
export async function productTopics(db: Conn, organizationId: string, productId: string): Promise<Topic[]> {
  return db
    .select({ id: knowledgeCategories.id, slug: knowledgeCategories.slug, name: knowledgeCategories.name })
    .from(knowledgeCategories)
    .where(
      and(
        eq(knowledgeCategories.organizationId, organizationId),
        or(isNull(knowledgeCategories.productId), eq(knowledgeCategories.productId, productId)),
      ),
    )
    .orderBy(knowledgeCategories.name, knowledgeCategories.id);
}

/**
 * Id of the topic a card belongs to: an existing one when it is the same topic (case, accents and
 * plural ignored), otherwise a new topic of the product. `known` is updated in place so the cards of
 * one document share topics. Null topic → null (the card stays without a topic, never discarded).
 */
export async function resolveTopicId(
  db: Conn,
  input: { organizationId: string; productId: string; topic: string | null },
  known: Topic[],
): Promise<string | null> {
  if (!input.topic) return null;
  const same = findSameTopic(input.topic, known);
  if (same) return same.id;

  // Slugs are unique per organization: a slug taken by a DIFFERENT topic gets a numeric suffix.
  const base = topicSlug(input.topic);
  for (let n = 1; n <= 50; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const [created] = await db
      .insert(knowledgeCategories)
      .values({ organizationId: input.organizationId, productId: input.productId, slug, name: input.topic })
      .onConflictDoNothing()
      .returning({ id: knowledgeCategories.id, slug: knowledgeCategories.slug, name: knowledgeCategories.name });
    if (created) {
      known.push(created);
      return created.id;
    }
    const [taken] = await db
      .select({ id: knowledgeCategories.id, slug: knowledgeCategories.slug, name: knowledgeCategories.name, productId: knowledgeCategories.productId })
      .from(knowledgeCategories)
      .where(and(eq(knowledgeCategories.organizationId, input.organizationId), eq(knowledgeCategories.slug, slug)))
      .limit(1);
    // Same topic created meanwhile (or one of another product): reuse it when it is the same topic
    // and visible for this product; otherwise try the next suffix.
    if (taken && (taken.productId === null || taken.productId === input.productId) && findSameTopic(input.topic, [taken])) {
      known.push(taken);
      return taken.id;
    }
  }
  return null;
}
