import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { markets, productCategories, productMarkets, products } from "@/db/schema";
import { type Actor, requirePermission } from "@/modules/auth/permissions";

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
    .orderBy(asc(products.name), asc(markets.name));
}

/**
 * Resolve the scope selected in the UI (?product=&market=), falling back to the
 * first accessible scope. Returns null if the actor has no scope at all.
 */
export async function resolveScope(
  actor: Actor,
  requested: { productId?: string; marketId?: string },
): Promise<{ current: ProductMarketScope; all: ProductMarketScope[] } | null> {
  const all = await listAccessibleScopes(actor);
  if (all.length === 0) return null;
  const current =
    all.find((s) => s.productId === requested.productId && s.marketId === requested.marketId) ?? all[0]!;
  return { current, all };
}
