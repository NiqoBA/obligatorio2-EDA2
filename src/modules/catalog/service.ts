import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { markets, productCategories, productMarkets, products } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { productSlug } from "@/lib/product-slug";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";

export interface ProductMarketScope {
  productId: string;
  productName: string;
  productSlug: string;
  productDescription: string | null;
  categoryName: string | null;
  marketId: string;
  marketCode: string;
  marketName: string;
}

/** Product × market combinations the actor can work with (their assigned markets only). */
export async function listAccessibleScopes(actor: Actor): Promise<ProductMarketScope[]> {
  requirePermission(actor, "catalog:read");
  if (actor.marketIds.length === 0) return [];
  return getDb()
    .select({
      productId: products.id,
      productName: products.name,
      productSlug: products.slug,
      productDescription: products.internalDescription,
      categoryName: productCategories.name,
      marketId: markets.id,
      marketCode: markets.code,
      marketName: markets.name,
    })
    .from(productMarkets)
    .innerJoin(products, eq(products.id, productMarkets.productId))
    .innerJoin(markets, eq(markets.id, productMarkets.marketId))
    .leftJoin(productCategories, eq(productCategories.id, products.categoryId))
    .where(
      and(
        eq(products.organizationId, actor.organizationId),
        eq(products.isActive, true),
        eq(markets.isActive, true),
        eq(productMarkets.isAvailable, true),
        inArray(markets.id, actor.marketIds),
      ),
    )
    .orderBy(asc(products.name), asc(markets.name), asc(productMarkets.id));
}

export interface VerifiedScope {
  productId: string;
  marketId: string;
  productName: string;
  marketCode: string;
  marketName: string;
  /** BCP 47 locale of the market (claims and texts of the market use it). */
  marketLocale: string;
}

// Product availability changes rarely; market access is always re-checked from the actor (fresh per
// request), so a short cache only delays a catalog deactivation by a few seconds.
const SCOPE_TTL_MS = 30_000;
const scopeCache = new Map<string, { at: number; value: VerifiedScope | null }>();

/** Test helper / after catalog writes: forget cached product × market checks. */
export function clearScopeCache() {
  scopeCache.clear();
}

/**
 * Server-side check of a product × market sent by a page, form or link: the market must be one of
 * the actor's, and the product must belong to the actor's organization, be active and available in
 * that (active) market. Every write that receives a scope from the client goes through here.
 */
export async function requireScope(actor: Actor, scope: { productId?: string | null; marketId?: string | null }): Promise<VerifiedScope> {
  const productId = scope.productId ?? "";
  const marketId = scope.marketId ?? "";
  if (!UUID.test(productId) || !UUID.test(marketId)) throw new DomainError("NOT_FOUND", "Producto o mercado no encontrado");
  requireMarketAccess(actor, marketId);
  const key = `${actor.organizationId}:${productId}:${marketId}`;
  const hit = scopeCache.get(key);
  let value: VerifiedScope | null;
  if (hit && Date.now() - hit.at < SCOPE_TTL_MS) value = hit.value;
  else {
    const [row] = await getDb()
      .select({
        productId: products.id,
        marketId: markets.id,
        productName: products.name,
        marketCode: markets.code,
        marketName: markets.name,
        marketLocale: markets.locale,
      })
      .from(productMarkets)
      .innerJoin(products, eq(products.id, productMarkets.productId))
      .innerJoin(markets, eq(markets.id, productMarkets.marketId))
      .where(
        and(
          eq(productMarkets.productId, productId),
          eq(productMarkets.marketId, marketId),
          eq(productMarkets.isAvailable, true),
          eq(products.organizationId, actor.organizationId),
          eq(products.isActive, true),
          eq(markets.organizationId, actor.organizationId),
          eq(markets.isActive, true),
        ),
      )
      .limit(1);
    value = row ?? null;
    scopeCache.set(key, { at: Date.now(), value });
  }
  if (!value) throw new DomainError("NOT_FOUND", "Producto o mercado no encontrado");
  return value;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve the scope selected in the UI (?product=&market=), falling back to the
 * first accessible scope. Returns null if the actor has no scope at all.
 */
export async function resolveScope(
  actor: Actor,
  requested: { productId?: string; marketId?: string },
): Promise<{ current: ProductMarketScope; all: ProductMarketScope[]; stale: boolean } | null> {
  const all = await listAccessibleScopes(actor);
  if (all.length === 0) return null;
  const match = all.find((s) => s.productId === requested.productId && s.marketId === requested.marketId);
  // First visit (nothing requested): first combination in catalog order (product, then market).
  // A previous selection that is no longer authorized is reported as `stale` so the UI can offer
  // the current options instead of silently switching.
  return { current: match ?? all[0]!, all, stale: !match && !!(requested.productId || requested.marketId) };
}

// ── Adding products (Asistente) ─────────────────────────────────────────────────

export type CatalogMarket = { id: string; code: string; name: string };
export type CatalogCategory = { id: string; name: string };

/** Active markets the actor works in (the only ones a new product can be made available in). */
export async function listOwnMarkets(actor: Actor): Promise<CatalogMarket[]> {
  requirePermission(actor, "catalog:read");
  if (actor.marketIds.length === 0) return [];
  return getDb()
    .select({ id: markets.id, code: markets.code, name: markets.name })
    .from(markets)
    .where(and(eq(markets.organizationId, actor.organizationId), eq(markets.isActive, true), inArray(markets.id, actor.marketIds)))
    .orderBy(asc(markets.name), asc(markets.id));
}

export async function listProductCategories(actor: Actor): Promise<CatalogCategory[]> {
  requirePermission(actor, "catalog:read");
  return getDb()
    .select({ id: productCategories.id, name: productCategories.name })
    .from(productCategories)
    .where(eq(productCategories.organizationId, actor.organizationId))
    .orderBy(asc(productCategories.name), asc(productCategories.id));
}

export const newProductSchema = z.object({
  name: z.string().trim().min(2, "Indicá el nombre del producto").max(120),
  internalDescription: z.string().trim().max(2000).optional().default(""),
  categoryId: z.string().uuid().nullable().optional(),
  marketId: z.string().uuid("Elegí el mercado"),
});
export type NewProductInput = z.input<typeof newProductSchema>;

export { productSlug };

/** Organization products with the markets they are already available in (to offer association). */
export async function listCatalogProducts(actor: Actor): Promise<{ id: string; name: string; slug: string; isActive: boolean; marketIds: string[] }[]> {
  requirePermission(actor, "catalog:read");
  const db = getDb();
  const [rows, links] = await Promise.all([
    db
      .select({ id: products.id, name: products.name, slug: products.slug, isActive: products.isActive })
      .from(products)
      .where(eq(products.organizationId, actor.organizationId))
      .orderBy(asc(products.name), asc(products.id)),
    db
      .select({ productId: productMarkets.productId, marketId: productMarkets.marketId })
      .from(productMarkets)
      .innerJoin(products, eq(products.id, productMarkets.productId))
      .where(and(eq(products.organizationId, actor.organizationId), eq(productMarkets.isAvailable, true))),
  ]);
  return rows.map((r) => ({ ...r, marketIds: links.filter((l) => l.productId === r.id).map((l) => l.marketId) }));
}


/**
 * Adds a product to the organization's catalog and makes it available in ONE of the actor's
 * markets (product × market). Neutral internal description only: no prices, claims or content.
 * If the product already exists (same name/slug) it is NOT duplicated: it is made available in the
 * chosen market (association), unless it is already there (CONFLICT) or inactive (CONFLICT).
 */
export async function createProduct(actor: Actor, raw: NewProductInput, meta: { ipAddress?: string | null } = {}) {
  requirePermission(actor, "catalog:manage");
  const input = newProductSchema.parse(raw);
  requireMarketAccess(actor, input.marketId);
  const db = getDb();
  const [market] = await db
    .select({ id: markets.id, code: markets.code, name: markets.name })
    .from(markets)
    .where(and(eq(markets.id, input.marketId), eq(markets.organizationId, actor.organizationId), eq(markets.isActive, true)))
    .limit(1);
  if (!market) throw new DomainError("NOT_FOUND", "Mercado no encontrado");
  if (input.categoryId) {
    const [cat] = await db
      .select({ id: productCategories.id })
      .from(productCategories)
      .where(and(eq(productCategories.id, input.categoryId), eq(productCategories.organizationId, actor.organizationId)))
      .limit(1);
    if (!cat) throw new DomainError("VALIDATION", "Categoría inválida");
  }
  const slug = productSlug(input.name);
  const [taken] = await db
    .select({ id: products.id, name: products.name, slug: products.slug, isActive: products.isActive })
    .from(products)
    .where(and(eq(products.organizationId, actor.organizationId), sql`(${products.slug} = ${slug} or lower(${products.name}) = lower(${input.name}))`))
    .limit(1);
  if (taken) return associateProduct(actor, taken, market, meta);
  try {
    return await db.transaction(async (tx) => {
      const [product] = await tx
        .insert(products)
        .values({
          organizationId: actor.organizationId,
          categoryId: input.categoryId ?? null,
          slug,
          name: input.name,
          internalDescription: input.internalDescription || null,
          // New products author their training by approving the plan (not card by card).
          authoringMode: "plan",
        })
        .returning();
      await tx.insert(productMarkets).values({ productId: product!.id, marketId: market.id, isAvailable: true });
      await recordAudit(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: "catalog.product_created",
        entityType: "product",
        entityId: product!.id,
        marketId: market.id,
        metadata: { name: product!.name, slug, marketCode: market.code },
        ipAddress: meta.ipAddress ?? null,
      });
      return { product: { id: product!.id, name: product!.name, slug }, market, associated: false as boolean };
    });
  } catch (e) {
    const code = (e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
    if (code === "23505") throw new DomainError("CONFLICT", "Ya existe un producto con ese nombre en el catálogo.");
    throw e;
  } finally {
    clearScopeCache();
  }
}

/** Existing product → available in one more market (never a second product row). */
async function associateProduct(
  actor: Actor,
  product: { id: string; name: string; slug: string; isActive: boolean },
  market: { id: string; code: string; name: string },
  meta: { ipAddress?: string | null },
) {
  if (!product.isActive) {
    throw new DomainError("CONFLICT", `«${product.name}» existe en el catálogo pero está inactivo. Pedí a un administrador que lo reactive.`, { productId: product.id });
  }
  const db = getDb();
  try {
    return await db.transaction(async (tx) => {
      const [link] = await tx
        .select({ isAvailable: productMarkets.isAvailable })
        .from(productMarkets)
        .where(and(eq(productMarkets.productId, product.id), eq(productMarkets.marketId, market.id)))
        .limit(1);
      if (link?.isAvailable) {
        throw new DomainError("CONFLICT", `«${product.name}» ya está disponible en ${market.name}.`, { productId: product.id, marketId: market.id });
      }
      if (link) {
        await tx
          .update(productMarkets)
          .set({ isAvailable: true })
          .where(and(eq(productMarkets.productId, product.id), eq(productMarkets.marketId, market.id)));
      } else {
        await tx.insert(productMarkets).values({ productId: product.id, marketId: market.id, isAvailable: true });
      }
      await recordAudit(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: "catalog.product_market_added",
        entityType: "product",
        entityId: product.id,
        marketId: market.id,
        metadata: { name: product.name, slug: product.slug, marketCode: market.code, reactivated: !!link },
        ipAddress: meta.ipAddress ?? null,
      });
      return { product: { id: product.id, name: product.name, slug: product.slug }, market, associated: true as boolean };
    });
  } finally {
    clearScopeCache();
  }
}
