import { DomainError } from "@/lib/errors";

export type Role = "admin" | "manager" | "representative";

/** Authenticated principal. `marketIds` is the user's explicit market scope. */
export interface Actor {
  userId: string;
  organizationId: string;
  email: string;
  name: string;
  role: Role;
  marketIds: string[];
  /** Permissions granted individually on top of the role (see GRANTABLE_PERMISSIONS). */
  grants: GrantablePermission[];
  mustChangePassword: boolean;
}

/** Permissions obtained through the user's role. */
export const ROLE_PERMISSIONS = {
  "catalog:read": ["admin", "manager", "representative"],
  "documents:read": ["admin", "manager"],
  "documents:upload": ["admin", "manager"],
  "documents:reprocess": ["admin", "manager"],
  /** Read cards in any state (drafts, pending, rejected, history). */
  "cards:read_all": ["admin", "manager"],
  /** Read only approved, in-force versions. */
  "cards:read_published": ["admin", "manager", "representative"],
  "cards:edit": ["admin", "manager"],
  /** Scientific/content review: approve, reject, revalidate, invalidate. */
  "cards:review": ["admin", "manager"],
  "cards:archive": ["admin", "manager"],
  /**
   * Commercial authorization: separate from scientific approval. Initially held
   * by the admin role; can be granted individually (e.g. compliance officers).
   */
  commercial_approve: ["admin"],
  "references:read": ["admin", "manager"],
  "knowledge:search": ["admin", "manager", "representative"],
  "users:manage": ["admin"],
  "policies:manage": ["admin"],
  "audit:read": ["admin"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof ROLE_PERMISSIONS;

/** Permissions that may be granted to an individual user regardless of role. */
export const GRANTABLE_PERMISSIONS = ["commercial_approve"] as const satisfies readonly Permission[];
export type GrantablePermission = (typeof GRANTABLE_PERMISSIONS)[number];

export const isGrantable = (p: string): p is GrantablePermission =>
  (GRANTABLE_PERMISSIONS as readonly string[]).includes(p);

export function can(actor: Actor, permission: Permission): boolean {
  if ((ROLE_PERMISSIONS[permission] as readonly Role[]).includes(actor.role)) return true;
  return isGrantable(permission) && actor.grants.includes(permission);
}

export function requirePermission(actor: Actor, permission: Permission): void {
  if (!can(actor, permission)) {
    throw new DomainError("FORBIDDEN", "No tienes permiso para realizar esta acción", { permission });
  }
}

/** Every market-scoped read or write must pass through this check. */
export function requireMarketAccess(actor: Actor, marketId: string): void {
  if (!actor.marketIds.includes(marketId)) {
    throw new DomainError("FORBIDDEN", "No tienes acceso a este mercado", { marketId });
  }
}

export function requireOrganization(actor: Actor, organizationId: string): void {
  if (actor.organizationId !== organizationId) {
    // Report as not found to avoid leaking existence across organizations.
    throw new DomainError("NOT_FOUND", "Recurso no encontrado");
  }
}
