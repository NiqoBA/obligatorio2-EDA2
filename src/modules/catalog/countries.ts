import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { markets, products, userMarketAssignments } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { LATAM_CODES, languageOf, latamCountry } from "@/lib/latam";
import { productSlug } from "@/lib/product-slug";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requirePermission } from "@/modules/auth/permissions";
import { clearScopeCache, createProduct } from "./service";

export const productInCountriesSchema = z.object({
  name: z.string().trim().min(2, "Indicá el nombre del producto").max(120),
  internalDescription: z.string().trim().max(2000).optional().default(""),
  categoryId: z.string().uuid().nullable().optional(),
  countryCodes: z
    .array(z.enum(LATAM_CODES as [string, ...string[]]))
    .min(1, "Elegí al menos un país")
    .max(LATAM_CODES.length),
});
export type ProductInCountriesInput = z.input<typeof productInCountriesSchema>;

export interface ProductInCountriesResult {
  product: { id: string; name: string; slug: string };
  /** Markets where the product is now available (in the order chosen). The first is the working one. */
  markets: { id: string; code: string; name: string; locale: string; created: boolean; alreadyAvailable: boolean }[];
  associated: boolean;
  /** Base language of the product and the markets whose language differs (no translations yet). */
  baseLocale: string;
  otherLanguageMarkets: string[];
}

/**
 * Adds a product to the catalog in one or more Latin American countries.
 *  - A country the organization does not have yet is created as a market and the creator is
 *    assigned to it (decision: «quien crea el producto» gets access to NEW countries).
 *  - An existing market the actor does not work in: administrators assign themselves; a manager
 *    gets FORBIDDEN (access to existing countries is granted by an administrator).
 *  - The product is never duplicated: an existing one is associated to the missing countries.
 *  - The product's base language is the first country's locale (when it has none yet).
 */
export async function createProductInCountries(
  actor: Actor,
  raw: ProductInCountriesInput,
  meta: { ipAddress?: string | null } = {},
): Promise<ProductInCountriesResult> {
  requirePermission(actor, "catalog:manage");
  const input = productInCountriesSchema.parse(raw);
  const codes = [...new Set(input.countryCodes)];
  const db = getDb();

  // 1) Markets: existing ones checked, missing ones created and assigned to the creator.
  const ensured = await db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(markets)
      .where(and(eq(markets.organizationId, actor.organizationId), inArray(markets.code, codes)));
    const out: { id: string; code: string; name: string; locale: string; created: boolean }[] = [];
    const assign: string[] = [];
    for (const code of codes) {
      const country = latamCountry(code)!;
      const found = existing.find((m) => m.code === code);
      if (found) {
        if (!found.isActive) throw new DomainError("CONFLICT", `${found.name} está retirado en esta organización. Pedí a un administrador que lo reactive.`);
        if (!actor.marketIds.includes(found.id)) {
          if (actor.role !== "admin") {
            throw new DomainError("FORBIDDEN", `No trabajás en ${found.name}. Pedí a un administrador que te asigne ese país.`, { marketId: found.id });
          }
          assign.push(found.id);
        }
        out.push({ id: found.id, code, name: found.name, locale: found.locale, created: false });
        continue;
      }
      const [m] = await tx
        .insert(markets)
        .values({ organizationId: actor.organizationId, code, name: country.name, locale: country.locale })
        .returning();
      await recordAudit(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: "catalog.market_created",
        entityType: "market",
        entityId: m!.id,
        marketId: m!.id,
        metadata: { code, name: country.name, locale: country.locale, reason: "product_created" },
        ipAddress: meta.ipAddress ?? null,
      });
      assign.push(m!.id);
      out.push({ id: m!.id, code, name: country.name, locale: country.locale, created: true });
    }
    if (assign.length) {
      await tx.insert(userMarketAssignments).values(assign.map((marketId) => ({ userId: actor.userId, marketId }))).onConflictDoNothing();
      await recordAudit(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: "user.markets_assigned_on_product_creation",
        entityType: "user",
        entityId: actor.userId,
        metadata: { marketIds: assign },
        ipAddress: meta.ipAddress ?? null,
      });
    }
    return out;
  });
  clearScopeCache();

  // 2) Product: created in the first country, associated to the others (never duplicated).
  const withAccess: Actor = { ...actor, marketIds: [...new Set([...actor.marketIds, ...ensured.map((m) => m.id)])] };
  const out: ProductInCountriesResult["markets"] = [];
  let product: ProductInCountriesResult["product"] | null = null;
  let associated = false;
  for (const m of ensured) {
    try {
      const r = await createProduct(withAccess, { name: input.name, internalDescription: input.internalDescription, categoryId: input.categoryId ?? null, marketId: m.id }, meta);
      product = r.product;
      associated ||= r.associated;
      out.push({ ...m, alreadyAvailable: false });
    } catch (e) {
      // Already available there: keep going with the other countries.
      if (e instanceof DomainError && e.code === "CONFLICT" && /ya está disponible/.test(e.message)) {
        const productId = (e.details as { productId?: string } | undefined)?.productId;
        if (productId && !product) {
          const [p] = await db.select({ id: products.id, name: products.name, slug: products.slug }).from(products).where(eq(products.id, productId)).limit(1);
          product = p ?? null;
        }
        associated = true;
        out.push({ ...m, alreadyAvailable: true });
        continue;
      }
      throw e;
    }
  }
  if (!product) throw new DomainError("CONFLICT", "No se pudo agregar el producto.");
  // Nothing new: already available in every chosen country (same answer as a single market).
  if (out.every((m) => m.alreadyAvailable)) {
    throw new DomainError("CONFLICT", `«${product.name}» ya está disponible en ${out.map((m) => m.name).join(", ")}.`, { productId: product.id });
  }

  // 3) Base language: the first country's, unless the product already has one.
  const [row] = await db.select({ baseLocale: products.baseLocale }).from(products).where(eq(products.id, product.id)).limit(1);
  let baseLocale = row?.baseLocale ?? null;
  if (!baseLocale) {
    baseLocale = ensured[0]!.locale;
    await db.update(products).set({ baseLocale, updatedAt: new Date() }).where(eq(products.id, product.id));
  }
  const otherLanguageMarkets = out.filter((m) => languageOf(m.locale) !== languageOf(baseLocale!)).map((m) => m.name);
  clearScopeCache();
  return { product: { ...product, slug: product.slug ?? productSlug(product.name) }, markets: out, associated, baseLocale, otherLanguageMarkets };
}
