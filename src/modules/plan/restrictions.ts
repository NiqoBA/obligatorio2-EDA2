import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { productRestrictions } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { type AudienceInput, requireAudienceWrite, resolveAudience, visibleIn } from "@/modules/catalog/audience";

type Meta = { ipAddress?: string | null };

/**
 * Something sellers must never promise a client («no prometer reintegro en menos de 5 días»).
 * Same scope model as content: base (every country of the product) or specific countries; base
 * only for whoever covers every country of the product.
 */
export async function addRestriction(
  actor: Actor,
  input: { productId: string; marketId: string; text: string; audience?: AudienceInput | null; questionId?: string | null },
  meta: Meta = {},
) {
  requirePermission(actor, "cards:edit");
  requireMarketAccess(actor, input.marketId);
  const text = input.text.replace(/\s+/g, " ").trim().slice(0, 500);
  if (text.length < 5) throw new DomainError("VALIDATION", "Escribí la restricción en una frase.");
  const audience = await resolveAudience(actor, input.productId, input.marketId, input.audience);
  await requireAudienceWrite(actor, { productId: input.productId, marketId: input.marketId, ...audience });
  const db = getDb();
  const [row] = await db
    .insert(productRestrictions)
    .values({
      organizationId: actor.organizationId,
      productId: input.productId,
      marketId: input.marketId,
      ...audience,
      text,
      source: "manager",
      questionId: input.questionId ?? null,
      createdById: actor.userId,
    })
    .returning();
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "plan.restriction_added",
    entityType: "product_restriction",
    entityId: row!.id,
    marketId: input.marketId,
    metadata: { productId: input.productId, scope: audience.scope, text },
    ipAddress: meta.ipAddress ?? null,
  });
  return row!;
}

/** Active restrictions visible in a market (for the Coach, the simulated client and the evaluator). */
export async function activeRestrictions(scope: { organizationId: string; productId: string; marketId: string }) {
  return getDb()
    .select({ id: productRestrictions.id, text: productRestrictions.text, scope: productRestrictions.scope })
    .from(productRestrictions)
    .where(
      and(
        eq(productRestrictions.organizationId, scope.organizationId),
        eq(productRestrictions.productId, scope.productId),
        eq(productRestrictions.status, "active"),
        visibleIn(productRestrictions, scope.marketId),
      ),
    )
    .orderBy(asc(productRestrictions.createdAt), asc(productRestrictions.id));
}
