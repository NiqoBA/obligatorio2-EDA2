import { boolean, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, tsz, updatedAt } from "./_shared";
import { userRole } from "./enums";

export const organizations = pgTable("organizations", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  /** Public URL of the organization's logo (org-logos bucket). Null = default branding. Set by script only. */
  logoUrl: text("logo_url"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const markets = pgTable(
  "markets",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    /** ISO 3166-1 alpha-2 country code, e.g. MX. */
    code: text("code").notNull(),
    name: text("name").notNull(),
    /** BCP 47 locale, e.g. es-MX. */
    locale: text("locale").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("markets_org_code_uq").on(t.organizationId, t.code)],
);

/**
 * Application profile of a Supabase Auth user (auth.users). Authentication is
 * handled by Supabase; role and market scope live here and are enforced by the
 * server. No FK to auth.users so the schema also runs on plain PostgreSQL (tests).
 */
export const users = pgTable(
  "users",
  {
    id: id(),
    authUserId: uuid("auth_user_id").notNull(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    email: text("email").notNull(),
    name: text("name").notNull(),
    role: userRole("role").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    /** Set when an admin creates the account with a temporary password. */
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    /** White-label brand of this account's authenticated UI (null = default). Set by the server only. */
    uiBrand: text("ui_brand").$type<"vacademy" | null>(),
    createdById: uuid("created_by_id"),
    lastLoginAt: tsz("last_login_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_uq").on(t.email), uniqueIndex("users_auth_user_uq").on(t.authUserId)],
);

/**
 * Market scope of a user. Every knowledge read/write is restricted to the
 * markets a user is assigned to (admins included — scope is always explicit).
 */
export const userMarketAssignments = pgTable(
  "user_market_assignments",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("uma_user_market_uq").on(t.userId, t.marketId),
    index("uma_market_idx").on(t.marketId),
  ],
);

/**
 * Individually granted permissions on top of the role (e.g. `commercial_approve`
 * for a compliance officer). Only permissions listed as grantable can be stored.
 */
export const userPermissionGrants = pgTable(
  "user_permission_grants",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    permission: text("permission").notNull(),
    grantedById: uuid("granted_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("upg_user_permission_uq").on(t.userId, t.permission)],
);
