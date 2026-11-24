import { randomBytes } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { markets, userMarketAssignments, userPermissionGrants, users, userRole } from "@/db/schema";
import { DomainError, errorMessage } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import {
  type Actor,
  type GrantablePermission,
  GRANTABLE_PERMISSIONS,
  can,
  requirePermission,
} from "@/modules/auth/permissions";
import { type AuthAccountStatus, getAuthAdmin } from "./auth-admin";

type Meta = { ipAddress?: string | null };
export const ROLES = userRole.enumValues;

/**
 * User administration. Scope rules (an admin cannot act beyond their own authority):
 *  - same organization only;
 *  - can only assign markets they are assigned to themselves;
 *  - can only manage users whose current markets are all within their own scope;
 *  - can only grant permissions they hold themselves;
 *  - cannot change their own role, markets, grants or active state (no self-escalation or lock-out).
 */

/** Generated temporary password, shown once to the admin. The user must change it at first login. */
export function generateTemporaryPassword(): string {
  return `${randomBytes(12).toString("base64url")}!a1`;
}

async function loadAssignments(userIds: string[]) {
  if (userIds.length === 0) return { assignments: [], grants: [] };
  const db = getDb();
  const [assignments, grants] = await Promise.all([
    db
      .select({ userId: userMarketAssignments.userId, marketId: markets.id, marketName: markets.name, marketCode: markets.code })
      .from(userMarketAssignments)
      .innerJoin(markets, eq(markets.id, userMarketAssignments.marketId))
      .where(inArray(userMarketAssignments.userId, userIds)),
    db
      .select({ userId: userPermissionGrants.userId, permission: userPermissionGrants.permission })
      .from(userPermissionGrants)
      .where(inArray(userPermissionGrants.userId, userIds)),
  ]);
  return { assignments, grants };
}

const isManageable = (actor: Actor, targetId: string, targetMarketIds: string[]) =>
  targetId !== actor.userId && targetMarketIds.every((m) => actor.marketIds.includes(m));

export async function listUsers(actor: Actor) {
  requirePermission(actor, "users:manage");
  const rows = await getDb()
    .select()
    .from(users)
    .where(eq(users.organizationId, actor.organizationId))
    .orderBy(asc(users.name), asc(users.id));
  const { assignments, grants } = await loadAssignments(rows.map((r) => r.id));
  return rows.map((u) => {
    const userMarkets = assignments.filter((a) => a.userId === u.id);
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      isActive: u.isActive,
      mustChangePassword: u.mustChangePassword,
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
      markets: userMarkets.map(({ marketId, marketName, marketCode }) => ({ id: marketId, name: marketName, code: marketCode })),
      grants: grants.filter((g) => g.userId === u.id).map((g) => g.permission),
      manageable: isManageable(actor, u.id, userMarkets.map((m) => m.marketId)),
    };
  });
}

async function loadTarget(actor: Actor, userId: string) {
  const [target] = await getDb().select().from(users).where(eq(users.id, userId)).limit(1);
  if (!target || target.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Usuario no encontrado");
  const { assignments, grants } = await loadAssignments([userId]);
  return { target, marketIds: assignments.map((a) => a.marketId), grants: grants.map((g) => g.permission) };
}

export async function getUserDetail(actor: Actor, userId: string) {
  requirePermission(actor, "users:manage");
  const { target, marketIds, grants } = await loadTarget(actor, userId);
  let account: AuthAccountStatus | null = null;
  let accountError: string | null = null;
  try {
    account = await getAuthAdmin().getUser(target.authUserId);
  } catch (e) {
    accountError = errorMessage(e);
  }
  return { user: target, marketIds, grants, account, accountError, manageable: isManageable(actor, target.id, marketIds) };
}

/** Markets of the actor's organization that the actor may assign. */
export async function assignableMarkets(actor: Actor) {
  requirePermission(actor, "users:manage");
  if (actor.marketIds.length === 0) return [];
  return getDb()
    .select({ id: markets.id, name: markets.name, code: markets.code })
    .from(markets)
    .where(and(eq(markets.organizationId, actor.organizationId), inArray(markets.id, actor.marketIds)))
    .orderBy(asc(markets.name), asc(markets.id));
}

export const grantablePermissionsFor = (actor: Actor): GrantablePermission[] =>
  GRANTABLE_PERMISSIONS.filter((p) => can(actor, p));

const accessSchema = z.object({
  role: z.enum(ROLES),
  marketIds: z.array(z.uuid()).min(1, "Asigna al menos un mercado").max(50),
  grants: z.array(z.enum(GRANTABLE_PERMISSIONS)).max(10).default([]),
});

async function assertAccessWithinScope(actor: Actor, access: z.output<typeof accessSchema>) {
  const outOfScope = access.marketIds.filter((m) => !actor.marketIds.includes(m));
  if (outOfScope.length > 0) throw new DomainError("FORBIDDEN", "No puedes asignar mercados fuera de tu alcance");
  const valid = await getDb()
    .select({ id: markets.id })
    .from(markets)
    .where(and(eq(markets.organizationId, actor.organizationId), inArray(markets.id, access.marketIds)));
  if (valid.length !== new Set(access.marketIds).size) throw new DomainError("VALIDATION", "Mercado inválido");
  for (const g of access.grants) {
    if (!can(actor, g)) throw new DomainError("FORBIDDEN", `No puedes otorgar el permiso «${g}» porque no lo tienes`);
  }
}

export const createUserSchema = accessSchema.extend({
  email: z.email("Email inválido").max(320).transform((e) => e.trim().toLowerCase()),
  name: z.string().trim().min(2, "Nombre demasiado corto").max(200),
});

/**
 * Create an account (Supabase Auth + application profile). Public sign-up is
 * not offered: accounts exist only when an admin creates them. If an Auth
 * account with that email already exists and is confirmed, it is linked.
 */
export async function createUser(actor: Actor, raw: z.input<typeof createUserSchema>, meta: Meta = {}) {
  requirePermission(actor, "users:manage");
  const input = createUserSchema.parse(raw);
  await assertAccessWithinScope(actor, input);
  const db = getDb();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email)).limit(1);
  if (existing) throw new DomainError("CONFLICT", "Ya existe un usuario con ese email");

  const authAdmin = getAuthAdmin();
  const found = await authAdmin.findUserByEmail(input.email);
  let authUserId: string;
  let temporaryPassword: string | null = null;
  let createdInAuth = false;
  if (found) {
    if (!found.emailConfirmedAt) {
      throw new DomainError("CONFLICT", "Existe una cuenta de Auth con ese email sin confirmar; elimínala o confírmala antes de vincularla");
    }
    authUserId = found.id;
  } else {
    temporaryPassword = generateTemporaryPassword();
    authUserId = (await authAdmin.createUser(input.email, temporaryPassword)).id;
    createdInAuth = true;
  }

  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({
          authUserId,
          organizationId: actor.organizationId,
          email: input.email,
          name: input.name,
          role: input.role,
          mustChangePassword: createdInAuth,
          createdById: actor.userId,
        })
        .returning();
      await tx.insert(userMarketAssignments).values(input.marketIds.map((marketId) => ({ userId: user!.id, marketId })));
      if (input.grants.length > 0) {
        await tx
          .insert(userPermissionGrants)
          .values(input.grants.map((permission) => ({ userId: user!.id, permission, grantedById: actor.userId })));
      }
      await recordAudit(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: "user.created",
        entityType: "user",
        entityId: user!.id,
        metadata: { role: input.role, marketIds: input.marketIds, grants: input.grants, linkedExistingAuth: !createdInAuth },
        ipAddress: meta.ipAddress ?? null,
      });
      return { userId: user!.id, temporaryPassword };
    });
  } catch (e) {
    if (createdInAuth) await authAdmin.deleteUser(authUserId).catch(() => undefined);
    throw e;
  }
}

function assertCanModify(actor: Actor, targetId: string, targetMarketIds: string[]) {
  if (targetId === actor.userId) {
    throw new DomainError("FORBIDDEN", "No puedes modificar tu propio rol, mercados, permisos ni estado");
  }
  if (!targetMarketIds.every((m) => actor.marketIds.includes(m))) {
    throw new DomainError("FORBIDDEN", "Este usuario tiene mercados fuera de tu alcance");
  }
}

export async function updateUserAccess(actor: Actor, userId: string, raw: z.input<typeof accessSchema>, meta: Meta = {}) {
  requirePermission(actor, "users:manage");
  const access = accessSchema.parse(raw);
  const { target, marketIds: before, grants: grantsBefore } = await loadTarget(actor, userId);
  assertCanModify(actor, target.id, before);
  await assertAccessWithinScope(actor, access);
  // Grants the actor does not hold cannot be removed by them either.
  const untouchable = grantsBefore.filter((g) => !can(actor, g as GrantablePermission));
  const finalGrants = [...new Set([...access.grants, ...untouchable])];

  await getDb().transaction(async (tx) => {
    await tx.update(users).set({ role: access.role }).where(eq(users.id, userId));
    await tx.delete(userMarketAssignments).where(eq(userMarketAssignments.userId, userId));
    await tx.insert(userMarketAssignments).values(access.marketIds.map((marketId) => ({ userId, marketId })));
    await tx.delete(userPermissionGrants).where(eq(userPermissionGrants.userId, userId));
    if (finalGrants.length > 0) {
      await tx
        .insert(userPermissionGrants)
        .values(finalGrants.map((permission) => ({ userId, permission, grantedById: actor.userId })));
    }
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "user.access_updated",
      entityType: "user",
      entityId: userId,
      metadata: {
        before: { role: target.role, marketIds: before, grants: grantsBefore },
        after: { role: access.role, marketIds: access.marketIds, grants: finalGrants },
      },
      ipAddress: meta.ipAddress ?? null,
    });
  });
}

/** Activate/deactivate access. Deactivation also bans the Auth account so sessions cannot be refreshed. */
export async function setUserActive(actor: Actor, userId: string, active: boolean, meta: Meta = {}) {
  requirePermission(actor, "users:manage");
  const { target, marketIds } = await loadTarget(actor, userId);
  assertCanModify(actor, target.id, marketIds);
  await getAuthAdmin().setBanned(target.authUserId, !active);
  await getDb().transaction(async (tx) => {
    await tx.update(users).set({ isActive: active }).where(eq(users.id, userId));
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: active ? "user.activated" : "user.deactivated",
      entityType: "user",
      entityId: userId,
      ipAddress: meta.ipAddress ?? null,
    });
  });
}

/** Issue a new temporary password (no email delivery configured yet). */
export async function resetTemporaryPassword(actor: Actor, userId: string, meta: Meta = {}) {
  requirePermission(actor, "users:manage");
  const { target, marketIds } = await loadTarget(actor, userId);
  assertCanModify(actor, target.id, marketIds);
  const temporaryPassword = generateTemporaryPassword();
  await getAuthAdmin().setPassword(target.authUserId, temporaryPassword);
  await getDb().transaction(async (tx) => {
    await tx.update(users).set({ mustChangePassword: true }).where(eq(users.id, userId));
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "user.password_reset",
      entityType: "user",
      entityId: userId,
      ipAddress: meta.ipAddress ?? null,
    });
  });
  return { temporaryPassword };
}

export async function markPasswordChanged(actor: Actor, meta: Meta = {}) {
  await getDb().transaction(async (tx) => {
    await tx.update(users).set({ mustChangePassword: false }).where(eq(users.id, actor.userId));
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "user.password_changed",
      entityType: "user",
      entityId: actor.userId,
      ipAddress: meta.ipAddress ?? null,
    });
  });
}
