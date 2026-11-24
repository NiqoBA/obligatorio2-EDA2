import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { organizations, userMarketAssignments, userPermissionGrants, users } from "@/db/schema";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, isGrantable } from "./permissions";

/**
 * Map an authenticated Supabase user (JWT `sub`) to the application Actor:
 * role and market scope come from our own tables, never from the token.
 * Returns null if the user has no active application profile.
 */
export async function loadActorByAuthUserId(authUserId: string): Promise<Actor | null> {
  // One round-trip: profile + organization + market assignments + grants (runs on every authenticated request).
  const [row] = await getDb()
    .select({
      user: users,
      orgName: organizations.name,
      orgLogoUrl: organizations.logoUrl,
      marketIds: sql<string[]>`coalesce((select array_agg(${userMarketAssignments.marketId}::text) from ${userMarketAssignments} where ${userMarketAssignments.userId} = "users"."id"), '{}'::text[])`,
      permissions: sql<string[]>`coalesce((select array_agg(${userPermissionGrants.permission}::text) from ${userPermissionGrants} where ${userPermissionGrants.userId} = "users"."id"), '{}'::text[])`,
    })
    .from(users)
    .innerJoin(organizations, eq(organizations.id, users.organizationId))
    .where(and(eq(users.authUserId, authUserId), eq(users.isActive, true)))
    .limit(1);
  if (!row) return null;
  const user = row.user;
  return {
    userId: user.id,
    organizationId: user.organizationId,
    email: user.email,
    name: user.name,
    role: user.role,
    marketIds: row.marketIds,
    grants: row.permissions.filter(isGrantable),
    mustChangePassword: user.mustChangePassword,
    brand: user.uiBrand ?? null,
    organization: { name: row.orgName, logoUrl: row.orgLogoUrl ?? null },
  };
}

export async function recordLogin(actor: Actor, ipAddress: string | null): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, actor.userId));
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "auth.login",
      entityType: "user",
      entityId: actor.userId,
      ipAddress,
    });
  });
}

export async function recordAuthEvent(
  action: "auth.login_failed" | "auth.login_denied_no_profile" | "auth.logout",
  data: { actor?: Actor | null; email?: string; ipAddress?: string | null },
): Promise<void> {
  await recordAudit(getDb(), {
    organizationId: data.actor?.organizationId ?? null,
    actorId: data.actor?.userId ?? null,
    action,
    entityType: "user",
    entityId: data.actor?.userId ?? null,
    // Store only the email domain for failed attempts (no credential data).
    metadata: data.email ? { emailDomain: data.email.split("@")[1] ?? null } : undefined,
    ipAddress: data.ipAddress ?? null,
  });
}
