import "server-only";

import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  cardConsolidationProposals,
  documentVersions,
  documents,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
} from "@/db/schema";
import { requireAudienceWrite, visibleIn } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, can, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { approveVersion, getValidityPolicy } from "./service";

type Meta = { ipAddress?: string | null };

/** Only critical / technically impossible cases are excluded from bulk approval. */
export type BulkExclusionReason =
  | "open_conflict"
  | "open_consolidation_proposal"
  | "missing_content_type"
  | "requires_explicit_expiry"
  | "audience_not_writable";

export const BULK_EXCLUSION_LABEL: Record<BulkExclusionReason, string> = {
  open_conflict: "Conflicto de contenido abierto",
  open_consolidation_proposal: "Incluida en una propuesta de consolidación pendiente",
  missing_content_type: "Sin tipo de contenido (define su vigencia)",
  requires_explicit_expiry: "Su tipo exige fecha de vencimiento explícita",
  audience_not_writable: "Es contenido base o de otros países: la aprueba un administrador o un gerente con todos esos países",
};

export type BulkApprovalItem = {
  cardId: string;
  versionId: string;
  title: string;
  contentType: string | null;
  usageClassification: "scientific_educational" | "internal_operational";
  /** Approved by its own author under the bulk policy (audited). */
  selfApproval: boolean;
  commercialMaterial: boolean;
};

/**
 * Cards of the "requieren decisión" queue (pending_review, current version, not archived,
 * not incorporated into a consolidation) split into eligible for bulk scientific approval
 * and excluded with an explicit reason. Read-only.
 */
export async function previewBulkApproval(actor: Actor, scope: { productId: string; marketId: string }) {
  requirePermission(actor, "cards:review");
  requireMarketAccess(actor, scope.marketId);
  const db = getDb();

  const rows = await db
    .select({
      cardId: knowledgeCards.id,
      versionId: knowledgeCardVersions.id,
      title: knowledgeCardVersions.title,
      contentType: knowledgeCardVersions.contentType,
      authorId: knowledgeCardVersions.authorId,
      documentType: documents.documentType,
      productId: knowledgeCards.productId,
      marketId: knowledgeCards.marketId,
      scope: knowledgeCards.scope,
      audienceMarketIds: knowledgeCards.audienceMarketIds,
    })
    .from(knowledgeCards)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
    .leftJoin(documentVersions, eq(documentVersions.id, knowledgeCards.originDocumentVersionId))
    .leftJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(
      and(
        eq(knowledgeCards.organizationId, actor.organizationId),
        eq(knowledgeCards.productId, scope.productId),
        visibleIn(knowledgeCards, scope.marketId),
        isNull(knowledgeCards.archivedAt),
        isNull(knowledgeCards.supersededByCardId),
        eq(knowledgeCardVersions.status, "pending_review"),
      ),
    );

  const cardIds = rows.map((r) => r.cardId);
  // Open conflicts: any version of the card referenced by an open conflict.
  const conflicted = new Set<string>();
  if (cardIds.length) {
    const open = await db
      .select({ v: knowledgeConflicts.sourceCardVersionIds })
      .from(knowledgeConflicts)
      .where(and(eq(knowledgeConflicts.status, "open"), eq(knowledgeConflicts.marketId, scope.marketId)));
    const versionIds = [...new Set(open.flatMap((c) => c.v ?? []))];
    if (versionIds.length) {
      for (const r of await db
        .select({ cardId: knowledgeCardVersions.cardId })
        .from(knowledgeCardVersions)
        .where(inArray(knowledgeCardVersions.id, versionIds))) {
        conflicted.add(r.cardId);
      }
    }
  }
  // Cards inside a consolidation proposal still awaiting decision.
  const inOpenProposal = new Set(
    (
      await db
        .select({ ids: cardConsolidationProposals.sourceCardIds })
        .from(cardConsolidationProposals)
        .where(
          and(
            eq(cardConsolidationProposals.marketId, scope.marketId),
            eq(cardConsolidationProposals.productId, scope.productId),
            inArray(cardConsolidationProposals.status, ["proposed", "edited"]),
          ),
        )
    ).flatMap((p) => p.ids ?? []),
  );

  const policyCache = new Map<string, boolean>();
  const requiresExpiry = async (ct: string) => {
    if (!policyCache.has(ct)) {
      policyCache.set(ct, (await getValidityPolicy(actor.organizationId, ct as never)).requiresExplicitExpiry);
    }
    return policyCache.get(ct)!;
  };

  const eligible: BulkApprovalItem[] = [];
  const excluded: { cardId: string; title: string; reason: BulkExclusionReason }[] = [];
  // Cards the actor may not approve (base without every country of the product, or another
  // country's): excluded with their reason instead of failing one by one during the bulk run.
  // «markets» rows need no query; «base» is resolved once per product (same rule as requireAudienceWrite).
  const baseByProduct = new Map<string, Promise<boolean>>();
  const writable = async (r: (typeof rows)[number]) => {
    if (r.scope === "markets") return r.audienceMarketIds.every((m) => actor.marketIds.includes(m));
    if (!baseByProduct.has(r.productId)) {
      baseByProduct.set(
        r.productId,
        requireAudienceWrite(actor, r).then(
          () => true,
          () => false,
        ),
      );
    }
    return baseByProduct.get(r.productId)!;
  };
  for (const r of rows) {
    let reason: BulkExclusionReason | null = null;
    if (!(await writable(r))) reason = "audience_not_writable";
    else if (conflicted.has(r.cardId)) reason = "open_conflict";
    else if (inOpenProposal.has(r.cardId)) reason = "open_consolidation_proposal";
    else if (!r.contentType) reason = "missing_content_type";
    else if (await requiresExpiry(r.contentType)) reason = "requires_explicit_expiry";
    if (reason) {
      excluded.push({ cardId: r.cardId, title: r.title, reason });
      continue;
    }
    const commercialMaterial =
      r.contentType === "commercial_message" ||
      r.documentType === "commercial_guide" ||
      r.documentType === "partner_material";
    eligible.push({
      cardId: r.cardId,
      versionId: r.versionId,
      title: r.title,
      contentType: r.contentType,
      // Commercial/sales material is approved as INTERNAL training material, never as scientific
      // evidence and never with commercial authorization.
      usageClassification:
        commercialMaterial || r.contentType === "sop" || r.contentType === "pricing"
          ? "internal_operational"
          : "scientific_educational",
      selfApproval: !!r.authorId && r.authorId === actor.userId,
      commercialMaterial,
    });
  }
  const byReason = excluded.reduce<Partial<Record<BulkExclusionReason, number>>>(
    (a, e) => ((a[e.reason] = (a[e.reason] ?? 0) + 1), a),
    {},
  );
  return {
    total: rows.length,
    eligible,
    excluded,
    byReason,
    selfApprovals: eligible.filter((e) => e.selfApproval).length,
    commercialAsInternal: eligible.filter((e) => e.commercialMaterial).length,
    canReview: can(actor, "cards:review"),
  };
}

/**
 * Bulk scientific approval of every eligible card. Each card goes through the regular
 * `approveVersion` (validity window, approval record, audit, indexing job), one transaction
 * per card. The manager must type the exact eligible count shown (guards stale screens).
 */
export async function bulkApprovePendingCards(
  actor: Actor,
  scope: { productId: string; marketId: string },
  input: { confirmCount: number; notes?: string },
  meta: Meta = {},
) {
  const preview = await previewBulkApproval(actor, scope);
  if (preview.eligible.length === 0) throw new DomainError("INVALID_STATE", "No hay fichas elegibles para aprobar en bloque.");
  if (input.confirmCount !== preview.eligible.length) {
    throw new DomainError(
      "CONFLICT",
      `Confirmaste ${input.confirmCount} fichas pero hay ${preview.eligible.length} elegibles. Recargá la página y volvé a confirmar.`,
    );
  }
  const notes = input.notes?.trim() || "Aprobación de contenido en bloque desde la revisión de fichas.";
  const approved: string[] = [];
  const failed: { cardId: string; title: string; error: string }[] = [];
  for (const item of preview.eligible) {
    try {
      await approveVersion(
        actor,
        item.versionId,
        {
          usageClassification: item.usageClassification,
          contentType: item.contentType as never,
          notes: [
            notes,
            item.selfApproval ? "Autoaprobación permitida por la política de aprobación en bloque (excepción a la separación de funciones)." : null,
            item.commercialMaterial ? "Material comercial aprobado solo como uso interno; sin autorización comercial." : null,
          ]
            .filter(Boolean)
            .join(" "),
        },
        meta,
        { allowSelfApproval: item.selfApproval },
      );
      approved.push(item.cardId);
    } catch (e) {
      failed.push({ cardId: item.cardId, title: item.title, error: e instanceof Error ? e.message : String(e) });
    }
  }
  await recordAudit(getDb(), {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "cards.bulk_approved",
    entityType: "market",
    entityId: scope.marketId,
    marketId: scope.marketId,
    metadata: {
      productId: scope.productId,
      approved: approved.length,
      failed,
      excluded: preview.byReason,
      selfApprovals: preview.eligible.filter((e) => e.selfApproval).map((e) => e.cardId),
      commercialAsInternal: preview.eligible.filter((e) => e.commercialMaterial).map((e) => e.cardId),
      separationOfDutiesWaived: preview.selfApprovals > 0,
      notes,
      commercialAuthorized: false,
    },
    ipAddress: meta.ipAddress ?? null,
  });
  return { approved: approved.length, failed, excluded: preview.excluded.length, byReason: preview.byReason };
}

