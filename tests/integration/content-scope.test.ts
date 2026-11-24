import { randomUUID } from "node:crypto";
import { and, eq, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { auditLogs, knowledgeCards, markets, productMarkets } from "@/db/schema";
import { AUDIENCE_TABLES, retireMarket, visibleIn } from "@/modules/catalog/audience";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

let s: Scenario;
let uy: { id: string };
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  [uy] = await getDb().insert(markets).values({ organizationId: s.org.id, code: "UY", name: "Uruguay", locale: "es-UY" }).returning();
  await getDb().insert(productMarkets).values({ productId: s.product.id, marketId: uy!.id });
});
afterAll(closeDb);

/** Minimal row per content table, WITHOUT scope / audience (what a forgetful insert would do). */
function minimalRow(name: keyof typeof AUDIENCE_TABLES, marketId: string): Record<string, unknown> {
  const base = { organizationId: s.org.id, productId: s.product.id, marketId };
  const slug = `t-${randomUUID().slice(0, 8)}`;
  switch (name) {
    case "documents":
      return { ...base, title: "Doc", documentType: "publication", createdById: s.admin.userId };
    case "import_batches":
      return { ...base, title: "Lote", createdById: s.admin.userId };
    case "knowledge_cards":
      return base;
    case "commercial_claims":
      return { ...base, claimCode: slug, exactText: "Texto" };
    case "product_restrictions":
      return { ...base, text: "No prometer plazos que no figuran en el material." };
    default:
      return { ...base, slug, title: "Título" };
  }
}

async function visibleMarkets(table: (typeof AUDIENCE_TABLES)[keyof typeof AUDIENCE_TABLES], id: string) {
  const out: string[] = [];
  for (const [code, m] of [["MX", s.mx.id], ["CO", s.co.id], ["UY", uy.id]] as const) {
    const [row] = await getDb()
      .select({ id: table.id })
      .from(table as never)
      .where(and(eq(table.id, id), visibleIn(table, m)));
    if (row) out.push(code);
  }
  return out;
}

describe("Alcance explícito del contenido (migración 0022)", () => {
  it("toda tabla de contenido con producto y mercado está registrada con alcance (o excluida a propósito)", () => {
    // Tables keyed by product × market that are NOT content shown to reps (work records, derived
    // data or results that keep their single market by design). A new content table must be added
    // to AUDIENCE_TABLES; otherwise this test fails.
    const NOT_CONTENT = new Set([
      "assessment_attempts", // a result: keeps the market where it happened
      "assistant_artifacts",
      "assistant_conversations",
      "card_consolidation_proposals", // review work over one batch
      "competency_mastery",
      "curriculum_proposals", // draft that publishes into learning_programs
      "knowledge_conflicts", // review work over one batch
      "learning_plans", // a rep's enrollment in one market
      "learning_sessions",
      "research_runs",
      "roleplay_sessions", // a result: keeps the market of the visit
      "product_markets",
      "plan_questions", // a question to the manager in the market where it arose
    ]);
    const keyed = Object.values(schema)
      .filter((v) => is(v, PgTable))
      .map((t) => getTableConfig(t as PgTable))
      .filter((c) => c.columns.some((x) => x.name === "product_id") && c.columns.some((x) => x.name === "market_id"))
      .map((c) => c.name);
    const missing = keyed.filter((n) => !(n in AUDIENCE_TABLES) && !NOT_CONTENT.has(n));
    expect(missing).toEqual([]);
    for (const n of Object.keys(AUDIENCE_TABLES)) expect(keyed).toContain(n);
  });

  for (const name of Object.keys(AUDIENCE_TABLES) as (keyof typeof AUDIENCE_TABLES)[]) {
    it(`${name}: un insert sin alcance explícito queda solo en su mercado, nunca visible en otro`, async () => {
      const table = AUDIENCE_TABLES[name];
      const [row] = (await getDb()
        .insert(table)
        .values(minimalRow(name, s.mx.id) as never)
        .returning()) as { id: string; scope: string; audienceMarketIds: string[] }[];
      expect(row!.scope).toBe("markets");
      expect(row!.audienceMarketIds).toEqual([s.mx.id]);
      expect(await visibleMarkets(table, row!.id)).toEqual(["MX"]);
    });
  }

  it("base se ve en todos los mercados; markets solo en los suyos", async () => {
    const db = getDb();
    const [base] = await db.insert(knowledgeCards).values({ ...minimalRow("knowledge_cards", s.mx.id), scope: "base" } as never).returning();
    const [two] = await db
      .insert(knowledgeCards)
      .values({ ...minimalRow("knowledge_cards", s.mx.id), scope: "markets", audienceMarketIds: [s.mx.id, uy.id] } as never)
      .returning();
    expect(base!.audienceMarketIds).toEqual([]);
    expect(await visibleMarkets(knowledgeCards, base!.id)).toEqual(["MX", "CO", "UY"]);
    expect(await visibleMarkets(knowledgeCards, two!.id)).toEqual(["MX", "UY"]);
  });

  it("la base de datos rechaza alcances inconsistentes", async () => {
    const db = getDb();
    const [card] = await db.insert(knowledgeCards).values(minimalRow("knowledge_cards", s.mx.id) as never).returning();
    // base with markets
    await expect(db.update(knowledgeCards).set({ scope: "base" }).where(eq(knowledgeCards.id, card!.id))).rejects.toThrow();
    // markets without markets
    await expect(db.update(knowledgeCards).set({ audienceMarketIds: [] }).where(eq(knowledgeCards.id, card!.id))).rejects.toThrow();
    // unknown scope
    await expect(db.execute(sql`update knowledge_cards set scope = 'todos' where id = ${card!.id}`)).rejects.toThrow();
    const [after] = await db.select().from(knowledgeCards).where(eq(knowledgeCards.id, card!.id));
    expect(after).toMatchObject({ scope: "markets", audienceMarketIds: [s.mx.id] });
  });
});

describe("Retirar un mercado limpia sus ids de los alcances", () => {
  it("quita el mercado de los arreglos con otros mercados, conserva los exclusivos, lo desactiva y audita", async () => {
    const db = getDb();
    const [shared] = await db
      .insert(knowledgeCards)
      .values({ ...minimalRow("knowledge_cards", s.mx.id), scope: "markets", audienceMarketIds: [s.mx.id, uy.id] } as never)
      .returning();
    const [onlyUy] = await db.insert(knowledgeCards).values(minimalRow("knowledge_cards", uy.id) as never).returning();
    const [base] = await db.insert(knowledgeCards).values({ ...minimalRow("knowledge_cards", s.mx.id), scope: "base" } as never).returning();
    // Another organization's content is never touched.
    const other = await createScenario();
    const [foreign] = await db
      .insert(knowledgeCards)
      .values({ organizationId: other.org.id, productId: other.product.id, marketId: other.mx.id, scope: "markets", audienceMarketIds: [other.mx.id, other.co.id] } as never)
      .returning();

    const r = await retireMarket(s.admin, uy.id);
    expect(r.cleaned.knowledge_cards).toBe(1);
    expect(r.exclusive.knowledge_cards).toBe(1);

    const get = async (id: string) => (await db.select().from(knowledgeCards).where(eq(knowledgeCards.id, id)))[0]!;
    expect((await get(shared!.id)).audienceMarketIds).toEqual([s.mx.id]);
    expect((await get(onlyUy!.id)).audienceMarketIds).toEqual([uy.id]); // exclusive: kept, reported
    expect(await get(base!.id)).toMatchObject({ scope: "base", audienceMarketIds: [] });
    expect((await get(foreign!.id)).audienceMarketIds).toEqual([other.mx.id, other.co.id]);

    const [m] = await db.select().from(markets).where(eq(markets.id, uy.id));
    expect(m!.isActive).toBe(false);
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "catalog.market_retired"), eq(auditLogs.entityId, uy.id)));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({
      code: "UY",
      cleaned: { knowledge_cards: 1 },
      exclusive: { knowledge_cards: 1 },
      exclusiveIds: { knowledge_cards: [onlyUy!.id] },
    });
  });

  it("solo administradores, y solo mercados de su organización", async () => {
    await expect(retireMarket(s.manager, uy.id)).rejects.toThrow();
    const other = await createScenario();
    await expect(retireMarket(other.admin, uy.id)).rejects.toThrow(/no encontrado/i);
    const [m] = await getDb().select().from(markets).where(eq(markets.id, uy.id));
    expect(m!.isActive).toBe(true);
  });
});
