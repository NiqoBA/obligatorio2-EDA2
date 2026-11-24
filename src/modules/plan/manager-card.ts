import "server-only";

import { eq } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { cardEvidence, knowledgeCardVersions, knowledgeCards } from "@/db/schema";
import { cleanTopicName } from "@/lib/topics";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { type AudienceInput, requireAudienceWrite, resolveAudience } from "@/modules/catalog/audience";
import { productTopics, resolveTopicId } from "@/modules/catalog/topics";

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Meta = { ipAddress?: string | null };

/**
 * Knowledge given by the manager in the Asistente («el reembolso es en 5 días»): a card with source
 * «gerente». Its citation is the manager's own words (who and when), so the Coach and the evaluator
 * can trace it like a document quote. Pending until the plan that uses it is published.
 */
export async function createManagerCard(
  tx: Tx,
  actor: Actor,
  input: {
    productId: string;
    marketId: string;
    audience?: AudienceInput | null;
    title: string;
    /** What the card teaches (clean wording). */
    mainConcept: string;
    /** The manager's literal words (citation). */
    statement: string;
    topic?: string | null;
    contentType?: "product_information" | "commercial_message" | "sop" | "pricing" | "scientific_evidence";
  },
  meta: Meta = {},
) {
  requirePermission(actor, "cards:edit");
  requireMarketAccess(actor, input.marketId);
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 200);
  const concept = input.mainConcept.replace(/\s+/g, " ").trim().slice(0, 2000);
  const statement = input.statement.trim().slice(0, 2000);
  if (!title || !concept || !statement) throw new DomainError("VALIDATION", "Falta el contenido de la información nueva.");
  const audience = await resolveAudience(actor, input.productId, input.marketId, input.audience);
  await requireAudienceWrite(actor, { productId: input.productId, marketId: input.marketId, ...audience });

  const topics = await productTopics(tx, actor.organizationId, input.productId);
  const categoryId = await resolveTopicId(tx, { organizationId: actor.organizationId, productId: input.productId, topic: cleanTopicName(input.topic) }, topics);
  const [card] = await tx
    .insert(knowledgeCards)
    .values({ organizationId: actor.organizationId, productId: input.productId, marketId: input.marketId, ...audience })
    .returning();
  const [version] = await tx
    .insert(knowledgeCardVersions)
    .values({
      cardId: card!.id,
      versionNumber: 1,
      status: "pending_review",
      origin: "manager",
      authorId: actor.userId,
      title,
      categoryId,
      mainConcept: concept,
      introExplanation: concept,
      advancedExplanation: "",
      keyPoints: [],
      learningObjectives: [],
      prerequisites: [],
      limitations: [],
      difficulty: "basic",
      contentType: input.contentType ?? "product_information",
      usageClassification: "pending_review",
      changeSummary: "Información aportada por el gerente en el Asistente.",
    })
    .returning();
  await tx.update(knowledgeCards).set({ currentVersionId: version!.id }).where(eq(knowledgeCards.id, card!.id));
  await tx.insert(cardEvidence).values({
    cardVersionId: version!.id,
    kind: "manager_statement",
    quote: statement,
    statedById: actor.userId,
    locator: `Asistente · ${new Date().toISOString().slice(0, 10)}`,
    note: "Fuente: gerente",
  });
  await recordAudit(tx, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "plan.manager_card_created",
    entityType: "knowledge_card",
    entityId: card!.id,
    marketId: input.marketId,
    metadata: { productId: input.productId, versionId: version!.id, scope: audience.scope },
    ipAddress: meta.ipAddress ?? null,
  });
  return { cardId: card!.id, versionId: version!.id };
}
