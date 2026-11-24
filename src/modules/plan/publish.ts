import "server-only";

import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { knowledgeCardVersions, knowledgeCards } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, can, requirePermission } from "@/modules/auth/permissions";
import { requireAudienceWrite } from "@/modules/catalog/audience";
import { approveVersionTx, getValidityPolicy } from "@/modules/cards/service";
import { publishCurriculumProposalTx } from "@/modules/learning/program-service";
import { kickJobs } from "@/modules/processing/runner";
import { type PlanDraft, getPlanDraft } from "./draft";
import type { PendingPlanChange } from "./edit";
import { blockingContradictions } from "./questions";

type Meta = { ipAddress?: string | null };

/** Content types approved as internal training material (never client-facing messages). */
const INTERNAL = new Set(["sop", "pricing", "commercial_message"]);

type PlanCardRow = {
  cardId: string;
  versionId: string;
  title: string;
  status: string;
  contentType: string | null;
  authorId: string | null;
  scope: "base" | "markets";
  audienceMarketIds: string[];
  productId: string;
  marketId: string;
  publishedVersionId: string | null;
};

async function planCards(organizationId: string, plan: PlanDraft): Promise<PlanCardRow[]> {
  const ids = [...new Set([...plan.objectives.flatMap((o) => o.cardIds ?? []), ...plan.complementaryCardIds])];
  if (ids.length === 0) return [];
  const rows = await getDb()
    .select({
      cardId: knowledgeCards.id,
      versionId: knowledgeCardVersions.id,
      title: knowledgeCardVersions.title,
      status: knowledgeCardVersions.status,
      contentType: knowledgeCardVersions.contentType,
      authorId: knowledgeCardVersions.authorId,
      scope: knowledgeCards.scope,
      audienceMarketIds: knowledgeCards.audienceMarketIds,
      productId: knowledgeCards.productId,
      marketId: knowledgeCards.marketId,
      publishedVersionId: knowledgeCards.publishedVersionId,
      organizationId: knowledgeCards.organizationId,
      archivedAt: knowledgeCards.archivedAt,
    })
    .from(knowledgeCards)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
    .where(inArray(knowledgeCards.id, ids));
  return rows.filter((r) => r.organizationId === organizationId && !r.archivedAt) as PlanCardRow[];
}

export type PlanPublicationPreview = {
  cards: number;
  toApprove: number;
  selfApprovals: number;
  /** Cards whose content type requires an explicit expiry date (e.g. prices). */
  needsExpiry: number;
  blockers: string[];
};

/** What publishing this plan will do, and what still blocks it. */
export async function previewPlanPublication(actor: Actor, proposalId: string): Promise<PlanPublicationPreview> {
  const row = await getPlanDraft(actor, proposalId);
  const plan = row.plan as PlanDraft & { pendingChanges?: PendingPlanChange[] };
  const cards = await planCards(actor.organizationId, plan);
  const blockers: string[] = [];
  if (!["draft", "pending_review"].includes(row.status)) blockers.push("Este plan ya fue publicado.");
  if (!can(actor, "learning:publish") || !can(actor, "cards:review")) blockers.push("No tenés permiso para publicar el plan.");
  if (!plan.objectives.some((o) => (o.cardIds ?? []).length > 0)) blockers.push("El plan todavía no tiene temas con material.");
  if ((plan.pendingChanges ?? []).length) blockers.push("Hay cambios de datos por confirmar («esto también cambia»).");
  const contradictions = await blockingContradictions(getDb(), { productId: row.productId, cardVersionIds: cards.map((c) => c.versionId) });
  if (contradictions.length) blockers.push(`Hay ${contradictions.length === 1 ? "una contradicción" : `${contradictions.length} contradicciones`} entre documentos sin responder.`);
  // Base content (every country of the product): current rule, only whoever covers every country.
  let forbiddenBase = 0;
  for (const c of cards) {
    try {
      await requireAudienceWrite(actor, c);
    } catch {
      forbiddenBase++;
    }
  }
  if (forbiddenBase) blockers.push(`El plan usa ${forbiddenBase === 1 ? "una ficha" : `${forbiddenBase} fichas`} de contenido base (todos los países): solo puede publicarlo quien cubre todos los países del producto.`);
  const toApprove = cards.filter((c) => c.status !== "approved" || c.publishedVersionId !== c.versionId);
  let needsExpiry = 0;
  for (const c of toApprove) {
    if ((await getValidityPolicy(actor.organizationId, (c.contentType ?? "product_information") as never)).requiresExplicitExpiry) needsExpiry++;
  }
  return {
    cards: cards.length,
    toApprove: toApprove.length,
    selfApprovals: toApprove.filter((c) => c.authorId === actor.userId).length,
    needsExpiry,
    blockers,
  };
}

/**
 * Publishing the plan approves the knowledge it uses — in ONE transaction: every card of the plan
 * (phases and complementary material) is approved (self-approval allowed and recorded in the
 * audit), then the program version N+1 is published with the plan's phases and layout. The Coach
 * and the evaluator use that knowledge from then on; cards are indexed in the background.
 */
export async function publishPlan(
  actor: Actor,
  proposalId: string,
  input: { confirm: boolean; expiresAt?: string | null; changelog?: string },
  meta: Meta = {},
) {
  requirePermission(actor, "learning:publish");
  requirePermission(actor, "cards:review");
  if (!input.confirm) throw new DomainError("VALIDATION", "Confirmá la publicación del plan.");
  const preview = await previewPlanPublication(actor, proposalId);
  if (preview.blockers.length) throw new DomainError("VALIDATION", preview.blockers.join(" "), { blockers: preview.blockers });
  if (preview.needsExpiry > 0 && !input.expiresAt) {
    throw new DomainError("VALIDATION", "El plan tiene precios o condiciones: indicá hasta cuándo valen.", { needsExpiry: preview.needsExpiry });
  }
  const row = await getPlanDraft(actor, proposalId);
  const cards = await planCards(actor.organizationId, row.plan);
  const db = getDb();
  const result = await db.transaction(async (tx) => {
    const approved: string[] = [];
    const selfApproved: string[] = [];
    for (const c of cards) {
      if (c.status === "approved" && c.publishedVersionId === c.versionId) continue;
      if (c.status === "draft") await tx.update(knowledgeCardVersions).set({ status: "pending_review" }).where(eq(knowledgeCardVersions.id, c.versionId));
      const contentType = (c.contentType ?? "product_information") as "product_information";
      const policy = await getValidityPolicy(actor.organizationId, contentType);
      const self = c.authorId === actor.userId;
      await approveVersionTx(
        tx,
        actor,
        c.versionId,
        {
          usageClassification: INTERNAL.has(contentType) ? "internal_operational" : "scientific_educational",
          contentType,
          expiresAt: policy.requiresExplicitExpiry ? (input.expiresAt ?? undefined) : undefined,
          notes: ["Aprobada al publicar el plan de capacitación.", self ? "Autoaprobación permitida en modo plan (registrada en la auditoría)." : null].filter(Boolean).join(" "),
        },
        meta,
        { allowSelfApproval: true },
      );
      approved.push(c.cardId);
      if (self) selfApproved.push(c.cardId);
    }
    const published = await publishCurriculumProposalTx(tx, actor, proposalId, { confirm: true, changelog: input.changelog ?? "Plan de capacitación publicado." }, meta);
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "plan.published",
      entityType: "curriculum_proposal",
      entityId: proposalId,
      marketId: row.marketId,
      metadata: {
        productId: row.productId,
        programVersionId: published.versionId,
        versionNumber: published.versionNumber,
        cards: cards.length,
        approved: approved.length,
        selfApproved,
        separationOfDutiesWaived: selfApproved.length > 0,
      },
      ipAddress: meta.ipAddress ?? null,
    });
    return { ...published, approved: approved.length, selfApproved: selfApproved.length };
  });
  void kickJobs(); // indexing of the approved cards for the Coach and the evaluator
  return result;
}
