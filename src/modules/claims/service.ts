import "server-only";

import { and, asc, eq, gt, isNull, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { commercialClaims, markets } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { requireAudienceWrite, visibleIn } from "@/modules/catalog/audience";
import { requireScope } from "@/modules/catalog/service";

type Meta = { ipAddress?: string | null };

export const createClaimSchema = z.object({
  productId: z.string().uuid(),
  marketId: z.string().uuid(),
  /** Defaults to the market's locale. */
  locale: z.string().min(2).max(16).optional(),
  claimCode: z.string().min(1).max(80),
  exactText: z.string().min(1).max(4000),
  allowedContext: z.string().max(2000).optional(),
  mandatoryLimitations: z.string().max(2000).optional(),
  sourceCardId: z.string().uuid().optional(),
  sourceCardVersionId: z.string().uuid().optional(),
  sourceSection: z.string().max(200).optional(),
  expiresAt: z.string().datetime().optional(),
});

/** Phrase-level commercial authorization — distinct from card-level commercial_approve. */
export async function createClaimDraft(actor: Actor, raw: z.input<typeof createClaimSchema>, meta: Meta = {}) {
  requirePermission(actor, "claims:manage");
  const input = createClaimSchema.parse(raw);
  const scope = await requireScope(actor, input);
  const db = getDb();
  const [row] = await db
    .insert(commercialClaims)
    .values({
      organizationId: actor.organizationId,
      productId: input.productId,
      marketId: input.marketId,
      locale: input.locale ?? scope.marketLocale,
      claimCode: input.claimCode,
      exactText: input.exactText,
      allowedContext: input.allowedContext ?? null,
      mandatoryLimitations: input.mandatoryLimitations ?? null,
      sourceCardId: input.sourceCardId ?? null,
      sourceCardVersionId: input.sourceCardVersionId ?? null,
      sourceSection: input.sourceSection ?? null,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      createdById: actor.userId,
      status: "draft",
      versionNumber: 1,
    })
    .returning();
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "commercial_claim.created",
    entityType: "commercial_claim",
    entityId: row!.id,
    metadata: { claimCode: input.claimCode },
    ipAddress: meta.ipAddress ?? null,
  });
  return row!;
}

export async function approveClaim(actor: Actor, claimId: string, meta: Meta = {}) {
  requirePermission(actor, "claims:manage");
  const db = getDb();
  const [claim] = await db.select().from(commercialClaims).where(eq(commercialClaims.id, claimId)).limit(1);
  if (!claim || claim.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Claim no encontrado");
  await requireAudienceWrite(actor, claim);
  const [updated] = await db
    .update(commercialClaims)
    .set({
      status: "approved",
      approvedById: actor.userId,
      approvedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(commercialClaims.id, claimId))
    .returning();
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "commercial_claim.approved",
    entityType: "commercial_claim",
    entityId: claimId,
    ipAddress: meta.ipAddress ?? null,
  });
  return updated!;
}

/**
 * Claims visible in a visit market: base claims (product's base language; no translations yet) or
 * claims of that market in the market's own locale (as before). Shared with the Coach (consult).
 */
export function claimsVisibleIn(marketId: string, locale?: string | SQL<string>) {
  const marketLocale = locale ?? sql<string>`(select ${markets.locale} from ${markets} where ${markets.id} = ${marketId})`;
  return and(
    visibleIn(commercialClaims, marketId),
    or(eq(commercialClaims.scope, "base"), eq(commercialClaims.locale, marketLocale)),
  )!;
}

/**
 * Claims usable in coaching for a product×market×locale.
 * Excludes other markets, other locales, expired, draft, rejected.
 */
export async function listApprovedClaims(
  actor: Actor,
  scope: { productId: string; marketId: string; locale?: string },
) {
  requirePermission(actor, "learning:participate");
  requireMarketAccess(actor, scope.marketId);
  // Default: the market's own locale (a claim is approved for the language of its market).
  const now = new Date();
  return getDb()
    .select()
    .from(commercialClaims)
    .where(
      and(
        eq(commercialClaims.organizationId, actor.organizationId),
        eq(commercialClaims.productId, scope.productId),
        claimsVisibleIn(scope.marketId, scope.locale),
        eq(commercialClaims.status, "approved"),
        or(isNull(commercialClaims.expiresAt), gt(commercialClaims.expiresAt, now)),
      ),
    );
}

/** Pure helper for tests: is a claim usable in a teaching context? */
export function isClaimUsable(
  claim: {
    status: string;
    productId: string;
    marketId: string;
    locale: string;
    expiresAt: Date | null;
  },
  scope: { productId: string; marketId: string; locale: string },
  now = new Date(),
): boolean {
  if (claim.status !== "approved") return false;
  if (claim.productId !== scope.productId) return false;
  if (claim.marketId !== scope.marketId) return false;
  if (claim.locale !== scope.locale) return false;
  if (claim.expiresAt && claim.expiresAt.getTime() <= now.getTime()) return false;
  return true;
}

/** «Mensajes para compartir» (management view): every claim of the product × market, any status. */
export async function listClaimsForManager(actor: Actor, scope: { productId: string; marketId: string }) {
  requirePermission(actor, "cards:read_all");
  requireMarketAccess(actor, scope.marketId);
  const rows = await getDb()
    .select({ claim: commercialClaims, inForce: sql<boolean>`(${commercialClaims.expiresAt} is null or ${commercialClaims.expiresAt} > now())` })
    .from(commercialClaims)
    .where(
      and(
        eq(commercialClaims.organizationId, actor.organizationId),
        eq(commercialClaims.productId, scope.productId),
        visibleIn(commercialClaims, scope.marketId),
      ),
    )
    .orderBy(asc(commercialClaims.claimCode), asc(commercialClaims.id));
  // `shareable`: approved and in force (what representatives and the Coach can use).
  return rows.map((r) => ({ ...r.claim, shareable: r.claim.status === "approved" && r.inForce, expired: r.claim.status === "approved" && !r.inForce }));
}
