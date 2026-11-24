import "server-only";

import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { productTopics, resolveTopicId } from "@/modules/catalog/topics";
import { cleanTopicName } from "@/lib/topics";
import { getDb } from "@/db/client";
import {
  cardEvidence,
  documentChunks,
  documentVersions,
  documents,
  knowledgeCardVersions,
  knowledgeCards,
} from "@/db/schema";
import { visibleIn } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { submitForReview } from "./service";

type Meta = { ipAddress?: string | null };

const list = z.array(z.string().trim().min(3).max(600)).max(12);

export const sourcedCardSchema = z.object({
  productId: z.uuid(),
  marketId: z.uuid(),
  /** Slug of an existing topic, or the name of a new one (free topics). */
  categorySlug: z.string().min(2).max(80),
  title: z.string().trim().min(3).max(200),
  mainConcept: z.string().trim().min(10).max(4000),
  introExplanation: z.string().trim().min(10).max(8000),
  advancedExplanation: z.string().trim().min(10).max(12000),
  keyPoints: list,
  learningObjectives: list,
  prerequisites: list,
  limitations: list.min(1, "Una ficha con fuentes necesita al menos una limitación"),
  difficulty: z.enum(["basic", "intermediate", "advanced"]),
  contentType: z.enum(["scientific_evidence", "product_information"]),
  changeSummary: z.string().trim().min(10).max(1000),
  evidence: z
    .array(z.object({ chunkId: z.uuid(), quote: z.string().trim().min(10).max(2000), locator: z.string().max(80).optional() }))
    .min(1, "Toda afirmación necesita una fuente")
    .max(20),
});

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * New card proposal written from the organization's own documents (no AI): version 1 enters the
 * EXISTING review flow (draft → submitForReview → pending_review), never approved or published here.
 * Every evidence quote must be a literal fragment of a chunk of a current document of the same
 * organization × product × market, so a reviewer can verify each statement against its source.
 */
export async function proposeCardFromSources(actor: Actor, raw: z.input<typeof sourcedCardSchema>, meta: Meta = {}) {
  requirePermission(actor, "cards:edit");
  const input = sourcedCardSchema.parse(raw);
  requireMarketAccess(actor, input.marketId);
  const db = getDb();

  // Free topic: an existing one (by slug or the same name) is reused, otherwise it is created for the
  // product. A card is never rejected for lack of a predefined category.
  const topics = await productTopics(db, actor.organizationId, input.productId);
  const bySlug = topics.find((t) => t.slug === input.categorySlug);
  const category = { id: bySlug?.id ?? (await resolveTopicId(db, { organizationId: actor.organizationId, productId: input.productId, topic: cleanTopicName(input.categorySlug) }, topics)) };

  const chunkIds = [...new Set(input.evidence.map((e) => e.chunkId))];
  const chunks = await db
    .select({ id: documentChunks.id, content: documentChunks.content, page: documentChunks.pageStart })
    .from(documentChunks)
    .innerJoin(documentVersions, eq(documentVersions.id, documentChunks.documentVersionId))
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(
      and(
        inArray(documentChunks.id, chunkIds),
        eq(documents.organizationId, actor.organizationId),
        eq(documents.productId, input.productId),
        visibleIn(documents, input.marketId),
        isNull(documents.archivedAt),
        eq(documents.currentVersionId, documentVersions.id),
      ),
    );
  const byId = new Map(chunks.map((c) => [c.id, c]));
  for (const e of input.evidence) {
    const chunk = byId.get(e.chunkId);
    if (!chunk) throw new DomainError("VALIDATION", "Una fuente no pertenece a los documentos vigentes de este producto y mercado.");
    if (!norm(chunk.content).includes(norm(e.quote))) {
      throw new DomainError("VALIDATION", `La cita no aparece literalmente en su fuente: «${e.quote.slice(0, 80)}…»`);
    }
  }

  const created = await db.transaction(async (tx) => {
    const [card] = await tx
      .insert(knowledgeCards)
      .values({ organizationId: actor.organizationId, productId: input.productId, marketId: input.marketId })
      .returning();
    const [version] = await tx
      .insert(knowledgeCardVersions)
      .values({
        cardId: card!.id,
        versionNumber: 1,
        status: "draft",
        origin: "manual",
        title: input.title,
        categoryId: category.id,
        mainConcept: input.mainConcept,
        introExplanation: input.introExplanation,
        advancedExplanation: input.advancedExplanation,
        keyPoints: input.keyPoints,
        learningObjectives: input.learningObjectives,
        prerequisites: input.prerequisites,
        limitations: input.limitations,
        difficulty: input.difficulty,
        contentType: input.contentType,
        usageClassification: "pending_review",
        authorId: actor.userId,
        changeSummary: input.changeSummary,
      })
      .returning();
    await tx.update(knowledgeCards).set({ currentVersionId: version!.id }).where(eq(knowledgeCards.id, card!.id));
    await tx.insert(cardEvidence).values(
      input.evidence.map((e) => ({
        cardVersionId: version!.id,
        kind: "document_chunk" as const,
        chunkId: e.chunkId,
        quote: e.quote,
        locator: e.locator ?? (byId.get(e.chunkId)?.page ? `p. ${byId.get(e.chunkId)!.page}` : null),
      })),
    );
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "card.proposed_from_sources",
      entityType: "knowledge_card",
      entityId: card!.id,
      marketId: input.marketId,
      metadata: { versionId: version!.id, evidence: input.evidence.length, changeSummary: input.changeSummary },
      ipAddress: meta.ipAddress ?? null,
    });
    return { cardId: card!.id, versionId: version!.id };
  });
  // Same transition as any card: draft → pending_review (approval record + audit).
  await submitForReview(actor, created.versionId, meta);
  return created;
}
