import "server-only";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { AudienceFilter } from "@/lib/audience";
import { getDb } from "@/db/client";
import {
  assessmentBlueprints,
  commercialClaims,
  documents,
  importBatches,
  knowledgeCards,
  learningPrograms,
  markets,
  productMarkets,
  roleplayScenarios, productRestrictions } from "@/db/schema";
import type { ContentScope } from "@/db/schema/_shared";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requirePermission } from "@/modules/auth/permissions";
import { clearScopeCache } from "./service";

/**
 * Multi-market content scope (migration 0022).
 *
 * Every content table listed here has `scope` ('base' | 'markets', NOT NULL, default 'markets')
 * and `audience_market_ids` (checked: base ⇒ empty, markets ⇒ ≥ 1). Visibility is decided ONLY by
 * `visibleIn`, which reads `scope` explicitly — never the emptiness of the array.
 */
export const AUDIENCE_TABLES = {
  documents,
  import_batches: importBatches,
  knowledge_cards: knowledgeCards,
  commercial_claims: commercialClaims,
  learning_programs: learningPrograms,
  roleplay_scenarios: roleplayScenarios,
  assessment_blueprints: assessmentBlueprints,
  product_restrictions: productRestrictions,
} as const;

type AudienceTable = { scope: PgColumn; audienceMarketIds: PgColumn };

/** Content of `table` visible in `marketId`: base content, or content whose audience includes it. */
export function visibleIn(table: AudienceTable, marketId: string): SQL {
  return sql`(${table.scope} = 'base' OR (${table.scope} = 'markets' AND ${marketId}::uuid = ANY(${table.audienceMarketIds})))`;
}

/**
 * Rows of `table` usable INSIDE content whose audience is `target` (e.g. cards linked to a
 * program): visible in every market of that audience. A base target only accepts base rows.
 */
export function coversAudience(table: AudienceTable, target: { scope: ContentScope; audienceMarketIds: string[] }): SQL {
  if (target.scope === "base") return sql`(${table.scope} = 'base')`;
  const ids = sql.join(target.audienceMarketIds.map((m) => sql`${m}::uuid`), sql`, `);
  return sql`(${table.scope} = 'base' OR (${table.scope} = 'markets' AND ${table.audienceMarketIds} @> ARRAY[${ids}]::uuid[]))`;
}

const uuidArray = (ids: string[]) => sql`ARRAY[${sql.join(ids.map((m) => sql`${m}::uuid`), sql`, `)}]::uuid[]`;

/**
 * Rows with exactly the same audience as `target` (same scope and same set of markets). Used where
 * content is MERGED (consolidation of a batch's cards): merging across audiences would retire a
 * card for markets that never saw the other one.
 */
export function sameAudience(table: AudienceTable, target: { scope: ContentScope; audienceMarketIds: string[] }): SQL {
  if (target.scope === "base") return sql`(${table.scope} = 'base')`;
  const arr = uuidArray(target.audienceMarketIds);
  return sql`(${table.scope} = 'markets' AND ${table.audienceMarketIds} @> ${arr} AND ${table.audienceMarketIds} <@ ${arr})`;
}

/**
 * Rows whose audience overlaps `target` (some market sees both). Used to look for CONTRADICTIONS:
 * base vs a country is still flagged, as before stage 3. A base target overlaps everything.
 */
export function overlapsAudience(table: AudienceTable, target: { scope: ContentScope; audienceMarketIds: string[] }): SQL {
  if (target.scope === "base") return sql`TRUE`;
  return sql`(${table.scope} = 'base' OR (${table.scope} = 'markets' AND ${table.audienceMarketIds} && ${uuidArray(target.audienceMarketIds)}))`;
}

/** Content made only for `marketId` (its own, not base nor shared): e.g. the program a market's proposal publishes into. */
export function ownMarketOnly(table: AudienceTable, marketId: string): SQL {
  return sql`(${table.scope} = 'markets' AND ${table.audienceMarketIds} = ARRAY[${marketId}::uuid])`;
}

/** When one row must be picked among those visible in a market: the market's own before base. */
export function preferOwnMarket(table: AudienceTable & { createdAt: PgColumn; id: PgColumn }) {
  return [sql`(${table.scope} = 'markets') desc`, asc(table.createdAt), asc(table.id)] as const;
}

/** Same condition as `visibleIn`, for raw SQL over a content table aliased as `alias` (e.g. "k"). */
export function visibleInAlias(alias: string, marketId: string): SQL {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error("Alias SQL inválido");
  const a = sql.raw(alias);
  return sql`(${a}.scope = 'base' OR (${a}.scope = 'markets' AND ${marketId}::uuid = ANY(${a}.audience_market_ids)))`;
}

/** The scope fields of a content row (what record-level checks need). */
export interface AudienceRow {
  productId: string;
  marketId: string;
  scope: ContentScope;
  audienceMarketIds: string[];
}

/** Active markets of the organization where the product is available (the reach of "base"). */
export async function productMarketIds(actor: Actor, productId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ id: markets.id })
    .from(productMarkets)
    .innerJoin(markets, eq(markets.id, productMarkets.marketId))
    .where(
      and(
        eq(productMarkets.productId, productId),
        eq(productMarkets.isAvailable, true),
        eq(markets.organizationId, actor.organizationId),
        eq(markets.isActive, true),
      ),
    )
    .orderBy(asc(markets.id));
  return rows.map((r) => r.id);
}

/**
 * Markets of the actor where the row is visible, origin market first when it is one of them.
 * "markets" rows need no query; "base" rows are visible in every market of the product.
 */
export async function visibleMarketsFor(actor: Actor, row: AudienceRow): Promise<string[]> {
  const reach = row.scope === "base" ? await productMarketIds(actor, row.productId) : row.audienceMarketIds;
  const mine = reach.filter((m) => actor.marketIds.includes(m));
  return mine.includes(row.marketId) ? [row.marketId, ...mine.filter((m) => m !== row.marketId)] : mine;
}

/**
 * Read access to one content row (replaces `requireMarketAccess(actor, row.marketId)`). Same error
 * as before; for a row whose audience is exactly its market the result is identical to that check.
 */
export async function requireAudienceAccess(actor: Actor, row: AudienceRow): Promise<void> {
  if (row.scope === "markets" && row.audienceMarketIds.some((m) => actor.marketIds.includes(m))) return;
  if (row.scope === "base" && (await visibleMarketsFor(actor, row)).length > 0) return;
  throw new DomainError("FORBIDDEN", "No tienes acceso a este mercado", { marketId: row.marketId });
}

/**
 * Write access to one content row: the actor must hold EVERY market of its audience. Base content
 * (every market of the product) only for administrators or for managers assigned to all of them.
 * For a row whose audience is exactly its market this is `requireMarketAccess(actor, row.marketId)`.
 */
export async function requireAudienceWrite(actor: Actor, row: AudienceRow): Promise<void> {
  if (row.scope === "markets") {
    const missing = row.audienceMarketIds.find((m) => !actor.marketIds.includes(m));
    if (missing) throw new DomainError("FORBIDDEN", "No tienes acceso a este mercado", { marketId: missing });
    return;
  }
  if (actor.role === "admin") return;
  const all = await productMarketIds(actor, row.productId);
  if (all.length === 0 || all.some((m) => !actor.marketIds.includes(m))) {
    throw new DomainError("FORBIDDEN", "Solo un administrador o un gerente con todos los mercados del producto puede modificar contenido base", {
      productId: row.productId,
    });
  }
}

export interface RetireMarketResult {
  marketId: string;
  /** Rows (per table) whose audience listed this market among others: the market was removed. */
  cleaned: Record<string, number>;
  /** Rows (per table) whose ONLY audience is this market: left as they are (see note). */
  exclusive: Record<string, number>;
}

/**
 * Retires (deactivates) a market of the organization and removes its id from every
 * audience_market_ids that lists it together with other markets. There are no foreign keys on the
 * arrays, so the server does it, in the same transaction as the deactivation.
 *
 * Rows whose only audience is this market cannot be emptied (the CHECK forbids a 'markets' row
 * without markets, and turning them into 'base' would show them everywhere): they are kept, become
 * invisible with the market, and are reported in `exclusive`.
 * Markets are never deleted (product_markets and content reference them with ON DELETE restrict).
 */
export async function retireMarket(actor: Actor, marketId: string, meta: { ipAddress?: string | null } = {}): Promise<RetireMarketResult> {
  requirePermission(actor, "users:manage"); // administrators only
  const db = getDb();
  const result = await db.transaction(async (tx) => {
    const [market] = await tx
      .select({ id: markets.id, code: markets.code, isActive: markets.isActive })
      .from(markets)
      .where(and(eq(markets.id, marketId), eq(markets.organizationId, actor.organizationId)))
      .for("update")
      .limit(1);
    if (!market) throw new DomainError("NOT_FOUND", "Mercado no encontrado");

    const cleaned: Record<string, number> = {};
    const exclusive: Record<string, number> = {};
    /** Ids of the rows kept invisible with the retired market, per table (also in the audit record). */
    const exclusiveIds: Record<string, string[]> = {};
    for (const [name, table] of Object.entries(AUDIENCE_TABLES)) {
      const removed = await tx
        .update(table)
        .set({ audienceMarketIds: sql`array_remove(${table.audienceMarketIds}, ${marketId}::uuid)` } as never)
        .where(
          and(
            eq(table.organizationId, actor.organizationId),
            eq(table.scope, "markets"),
            sql`${marketId}::uuid = ANY(${table.audienceMarketIds})`,
            sql`cardinality(${table.audienceMarketIds}) > 1`,
          ),
        )
        .returning({ id: table.id });
      const only = await tx
        .select({ id: table.id })
        .from(table)
        .where(
          and(
            eq(table.organizationId, actor.organizationId),
            eq(table.scope, "markets"),
            sql`${table.audienceMarketIds} = ARRAY[${marketId}::uuid]`,
          ),
        );
      cleaned[name] = removed.length;
      exclusive[name] = only.length;
      if (only.length) exclusiveIds[name] = only.map((r) => r.id);
    }
    if (market.isActive) {
      await tx.update(markets).set({ isActive: false }).where(eq(markets.id, marketId));
    }
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "catalog.market_retired",
      entityType: "market",
      entityId: marketId,
      marketId,
      // `exclusive` / `exclusiveIds`: content whose only audience was this market. It is kept as is
      // and becomes invisible with the market (decision 2026-11-23); recorded here for traceability.
      metadata: { code: market.code, wasActive: market.isActive, cleaned, exclusive, exclusiveIds },
      ipAddress: meta.ipAddress ?? null,
    });
    return { marketId, cleaned, exclusive };
  });
  clearScopeCache();
  return result;
}

/* ── Choosing an audience when creating content (stage 5) ─────────────────── */

/** What a form sends: «Base» or a set of the product's markets. */
export const audienceInputSchema = z.object({
  scope: z.enum(["base", "markets"]),
  marketIds: z.array(z.uuid()).max(40).default([]),
});
export type AudienceInput = z.input<typeof audienceInputSchema>;

export interface AudienceOptions {
  /** Markets of the product the actor works in (the countries a form can offer). */
  markets: { id: string; code: string; name: string }[];
  /** Base (every market of the product) is allowed: administrators, or managers with all of them. */
  canBase: boolean;
}

/** Options for the audience picker of a product (server-side, from the actor's real access). */
export async function audienceOptions(actor: Actor, productId: string): Promise<AudienceOptions> {
  const rows = await getDb()
    .select({ id: markets.id, code: markets.code, name: markets.name })
    .from(productMarkets)
    .innerJoin(markets, eq(markets.id, productMarkets.marketId))
    .where(
      and(
        eq(productMarkets.productId, productId),
        eq(productMarkets.isAvailable, true),
        eq(markets.organizationId, actor.organizationId),
        eq(markets.isActive, true),
      ),
    )
    .orderBy(asc(markets.name), asc(markets.id));
  const mine = rows.filter((r) => actor.marketIds.includes(r.id));
  const canBase = rows.length > 0 && (actor.role === "admin" || rows.every((r) => actor.marketIds.includes(r.id)));
  return { markets: mine, canBase };
}

/**
 * Validated audience for NEW content of `productId` created from `originMarketId`. Without input:
 * only the origin market (as before). «Base» only for who may write it; chosen markets must be
 * markets of the product the actor works in. Stored sorted (stable equality for merges).
 */
export async function resolveAudience(
  actor: Actor,
  productId: string,
  originMarketId: string,
  input?: AudienceInput | null,
): Promise<{ scope: ContentScope; audienceMarketIds: string[] }> {
  if (!input) return { scope: "markets", audienceMarketIds: [originMarketId] };
  const parsed = audienceInputSchema.parse(input);
  const row = parsed.scope === "base"
    ? { productId, marketId: originMarketId, scope: "base" as const, audienceMarketIds: [] as string[] }
    : { productId, marketId: originMarketId, scope: "markets" as const, audienceMarketIds: [...new Set(parsed.marketIds)].sort() };
  if (row.scope === "markets") {
    if (row.audienceMarketIds.length === 0) throw new DomainError("VALIDATION", "Elegí al menos un país o «Base».");
    const valid = new Set(await productMarketIds(actor, productId));
    if (row.audienceMarketIds.some((m) => !valid.has(m))) {
      throw new DomainError("VALIDATION", "Uno de los países elegidos no tiene este producto disponible.");
    }
  }
  await requireAudienceWrite(actor, row);
  return { scope: row.scope, audienceMarketIds: row.audienceMarketIds };
}

/** Condition for a manager list. Without a filter: what is visible in the scope's market (as before). */
export function audienceFilter(table: AudienceTable, actor: Actor, marketId: string, filter?: AudienceFilter): SQL {
  if (!filter) return visibleIn(table, marketId);
  if (filter === "base") return sql`(${table.scope} = 'base')`;
  if (filter === "pais") return sql`(${table.scope} = 'markets' AND ${marketId}::uuid = ANY(${table.audienceMarketIds}))`;
  if (actor.marketIds.length === 0) return sql`(${table.scope} = 'base')`;
  return sql`(${table.scope} = 'base' OR (${table.scope} = 'markets' AND ${table.audienceMarketIds} && ${uuidArray(actor.marketIds)}))`;
}
