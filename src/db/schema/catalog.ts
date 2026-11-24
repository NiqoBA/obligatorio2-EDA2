import { boolean, check, index, integer, pgTable, real, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { contentType } from "./enums";
import { createdAt, id, updatedAt } from "./_shared";
import { markets, organizations } from "./access";

export const AUTHORING_MODES = ["cards", "plan"] as const;
export type AuthoringMode = (typeof AUTHORING_MODES)[number];

export const productCategories = pgTable(
  "product_categories",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("product_categories_org_slug_uq").on(t.organizationId, t.slug)],
);

export const products = pgTable(
  "products",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    categoryId: uuid("category_id").references(() => productCategories.id, { onDelete: "set null" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    /** Neutral internal description. Not an authorized message. */
    internalDescription: text("internal_description"),
    /** Base language of the product's content (BCP 47). NULL = the market's locale (legacy). */
    baseLocale: text("base_locale"),
    /**
     * How the training is authored: 'cards' (cards approved one by one; every product created
     * before plan mode) or 'plan' (the manager publishes the plan, which approves its cards).
     */
    authoringMode: text("authoring_mode").$type<AuthoringMode>().notNull().default("cards"),
    /** Monthly AI budget (USD) for automatic integration and plan generation. NULL = no cap. */
    monthlyAiBudgetUsd: real("monthly_ai_budget_usd"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("products_org_slug_uq").on(t.organizationId, t.slug),
    check("products_authoring_mode_chk", sql`${t.authoringMode} IN ('cards', 'plan')`),
  ],
);

/**
 * Availability and per-market configuration of a product. Deliberately has no
 * price column: prices change and must never be used automatically.
 */
export const productMarkets = pgTable(
  "product_markets",
  {
    id: id(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    marketId: uuid("market_id")
      .notNull()
      .references(() => markets.id, { onDelete: "cascade" }),
    isAvailable: boolean("is_available").notNull().default(true),
    localName: text("local_name"),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("product_markets_uq").on(t.productId, t.marketId),
    index("product_markets_market_idx").on(t.marketId),
  ],
);

/** Topics that group knowledge cards (organization-wide or proposed by the AI per product). */
export const knowledgeCategories = pgTable(
  "knowledge_categories",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    /**
     * Product the topic was found in (free topics proposed by the AI). NULL = organization-wide
     * category (the ones that existed before free topics), offered for every product.
     */
    productId: uuid("product_id").references(() => products.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("knowledge_categories_org_slug_uq").on(t.organizationId, t.slug),
    index("knowledge_categories_product_idx").on(t.organizationId, t.productId),
  ],
);

/**
 * Configurable validity (review/expiry) policy per content type. A null
 * `validityMonths` with `requiresExplicitExpiry` (e.g. pricing) means the
 * reviewer must set an explicit expiry date at approval.
 */
export const contentValidityPolicies = pgTable(
  "content_validity_policies",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    contentType: contentType("content_type").notNull(),
    validityMonths: integer("validity_months"),
    requiresExplicitExpiry: boolean("requires_explicit_expiry").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("cvp_org_type_uq").on(t.organizationId, t.contentType),
    check(
      "cvp_months_or_explicit",
      sql`${t.requiresExplicitExpiry} OR (${t.validityMonths} IS NOT NULL AND ${t.validityMonths} BETWEEN 1 AND 60)`,
    ),
  ],
);
