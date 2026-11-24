import { eq } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { knowledgeCardVersions, knowledgeCards } from "@/db/schema";

/** An approved, published card of a product (what the library holds after a real review). */
export async function insertApprovedCard(
  db: ReturnType<typeof getDb>,
  o: { organizationId: string; productId: string; marketId: string; reviewerId: string; title: string; mainConcept: string; keyPoints?: string[] },
) {
  const [c] = await db.insert(knowledgeCards).values({ organizationId: o.organizationId, productId: o.productId, marketId: o.marketId }).returning();
  const [v] = await db
    .insert(knowledgeCardVersions)
    .values({
      cardId: c!.id,
      versionNumber: 1,
      status: "approved",
      origin: "manual",
      title: o.title,
      mainConcept: o.mainConcept,
      introExplanation: o.mainConcept,
      advancedExplanation: "",
      keyPoints: o.keyPoints ?? [],
      difficulty: "basic",
      contentType: "product_information",
      usageClassification: "scientific_educational",
      reviewerId: o.reviewerId,
      reviewedAt: new Date(),
      expiresAt: new Date(Date.now() + 365 * 86_400_000),
    })
    .returning();
  await db.update(knowledgeCards).set({ currentVersionId: v!.id, publishedVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
  return { cardId: c!.id, versionId: v!.id };
}
