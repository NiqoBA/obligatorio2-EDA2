/**
 * Read-only "photo" of what each user of an organization sees, per product × market, through the
 * app's own read services. Used to prove that the multi-market migration changes nothing for an
 * existing organization (e.g. SouthGenetics / HER2DX MX): take one before, one after each stage,
 * and compare.
 *
 *   pnpm scope:snapshot --org=southgenetics --label=antes
 *   pnpm scope:snapshot --org=southgenetics --label=etapa1 --compare=antes
 *
 * Safety: the database connection is opened with default_transaction_read_only=on, so any write
 * attempted by a service fails instead of changing data. No AI is called: the search uses vectors
 * already stored in card_embeddings. Output: .scope-snapshots/<org>-<label>.json (ids only, no text).
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();

// Must run before the db client is created (it reads DATABASE_URL lazily on first use).
{
  const url = new URL(process.env.DATABASE_URL!);
  const prev = url.searchParams.get("options");
  url.searchParams.set("options", `${prev ? `${prev} ` : ""}-c default_transaction_read_only=on`);
  process.env.DATABASE_URL = url.toString();
  // At most 2 connections: the session pooler has few client slots shared with the dev server.
  process.env.DB_POOL_MAX = "2";
}

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { cardEmbeddings, knowledgeCards, organizations, users } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { listPublishedDiagnostic } from "@/modules/assessment/diagnostic-service";
import type { Actor } from "@/modules/auth/permissions";
import { can } from "@/modules/auth/permissions";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { listCards, listHomeCards } from "@/modules/cards/service";
import { contentAvailability } from "@/modules/catalog/availability";
import { listAccessibleScopes } from "@/modules/catalog/service";
import { listClaimsForManager } from "@/modules/claims/service";
import { listDocuments } from "@/modules/documents/service";
import { knowledgeAttention } from "@/modules/import/batch-service";
import { listPrograms } from "@/modules/learning/program-service";
import { getStudyProgram, getTrainingOverview } from "@/modules/learning/study-service";
import { listReferences } from "@/modules/references/service";
import { searchByVector, searchInputSchema } from "@/modules/retrieval/search";
import { countOfficialScienceCards } from "@/modules/roleplay/science-evidence";
import { listPublishedScenarios, listScenariosForManager } from "@/modules/roleplay/scenario-service";
import { listTeam, recentActivity, recentDecisions } from "@/modules/supervision/service";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const DIR = ".scope-snapshots";

/** hash: exact value (order included). setHash: same value with every array sorted (order-insensitive). */
type Entry = { ok: true; count: number | null; ids: string[]; hash: string; setHash?: string } | { ok: false; error: string };

/** Every value under an "id"-like key, recursively (stable identity of what a screen shows). */
function collectIds(v: unknown, out: Set<string>) {
  if (Array.isArray(v)) v.forEach((x) => collectIds(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if ((k === "id" || k.endsWith("Id")) && typeof x === "string") out.add(`${k}:${x}`);
      else collectIds(x, out);
    }
  }
}
/** Columns added by the multi-market migration: new metadata, not a change of what users see. */
const IGNORED_KEYS = new Set(["scope", "audienceMarketIds", "baseLocale"]);
function stable(v: unknown, unordered = false): string {
  if (Array.isArray(v)) {
    const items = v.map((x) => stable(x, unordered));
    return `[${(unordered ? items.sort() : items).join(",")}]`;
  }
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => !IGNORED_KEYS.has(k))
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k], unordered)}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}
const sha = (t: string) => createHash("sha256").update(t).digest("hex").slice(0, 16);
async function take(fn: () => Promise<unknown>): Promise<Entry> {
  try {
    const value = await fn();
    const ids = new Set<string>();
    collectIds(value, ids);
    return { ok: true, count: Array.isArray(value) ? value.length : null, ids: [...ids].sort(), hash: sha(stable(value)), setHash: sha(stable(value, true)) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 200) : String(e) };
  }
}

async function main() {
  const slug = arg("org");
  const label = arg("label");
  if (!slug || !label) throw new Error("Uso: pnpm scope:snapshot --org=<slug> --label=<nombre> [--compare=<otro>]");
  const db = getDb();
  const [org] = await db.select().from(organizations).where(eq(organizations.slug, slug));
  if (!org) throw new Error(`No existe la organización ${slug}`);
  const members = await db.select().from(users).where(and(eq(users.organizationId, org.id), eq(users.isActive, true))).orderBy(asc(users.email));

  // Query vectors: 3 stored embeddings of the org's published cards (deterministic, no AI call).
  const model = getEnv().AI_EMBEDDING_MODEL;
  const vectors = await db
    .select({ cardId: knowledgeCards.id, embedding: sql<string>`${cardEmbeddings.embedding}::text` })
    .from(cardEmbeddings)
    .innerJoin(knowledgeCards, eq(knowledgeCards.publishedVersionId, cardEmbeddings.cardVersionId))
    .where(and(eq(knowledgeCards.organizationId, org.id), isNull(knowledgeCards.archivedAt), eq(cardEmbeddings.model, model)))
    .orderBy(asc(cardEmbeddings.id))
    .limit(3);

  const result: Record<string, unknown> = { org: slug, label, takenAt: new Date().toISOString(), members: members.length, searchVectorsFrom: vectors.map((v) => v.cardId) };
  const perUser: Record<string, unknown> = {};
  for (const m of members) {
    const actor = (await loadActorByAuthUserId(m.authUserId)) as Actor | null;
    if (!actor) continue;
    const scopes = await listAccessibleScopes(actor);
    const u: Record<string, unknown> = { role: actor.role, markets: [...actor.marketIds].sort(), scopes: scopes.map((s) => `${s.productId}:${s.marketId}`).sort() };
    for (const s of scopes) {
      const scope = { productId: s.productId, marketId: s.marketId };
      const r: Record<string, Entry> = {};
      r.contentAvailability = await take(() => contentAvailability(actor, scope));
      r.listHomeCards = await take(() => listHomeCards(actor, scope, 50));
      r.listCards = await take(() => listCards(actor, scope));
      r.studyProgram = await take(() => getStudyProgram(actor, { ...scope, isDemo: false }));
      r.trainingOverview = await take(() => getTrainingOverview(actor, { ...scope, isDemo: false }));
      r.publishedScenarios = await take(() => listPublishedScenarios(actor, scope));
      r.publishedDiagnostic = await take(() => listPublishedDiagnostic(actor, scope));
      r.officialScienceCards = await take(() => countOfficialScienceCards(actor, scope));
      for (const [i, v] of vectors.entries()) {
        const params = searchInputSchema.parse({ query: "snapshot", ...scope });
        r[`search${i + 1}`] = await take(() => searchByVector(actor, params, JSON.parse(v.embedding) as number[], model, { withEvidence: true }));
      }
      if (can(actor, "cards:read_all")) {
        r.documents = await take(() => listDocuments(actor, scope));
        r.references = await take(() => listReferences(actor, scope));
        r.claims = await take(() => listClaimsForManager(actor, scope));
        r.programs = await take(() => listPrograms(actor, scope));
        r.scenariosManager = await take(() => listScenariosForManager(actor, scope));
        r.knowledgeAttention = await take(() => knowledgeAttention(actor, scope));
        r.team = await take(() => listTeam(actor, scope.marketId));
        r.recentDecisions = await take(() => recentDecisions(actor, scope, 50));
        r.recentActivity = await take(() => recentActivity(actor, scope, 50));
      }
      u[`${s.productName} · ${s.marketCode}`] = r;
    }
    perUser[`${actor.role}:${m.id}`] = u;
  }
  result.users = perUser;

  if (!existsSync(DIR)) mkdirSync(DIR);
  const file = `${DIR}/${slug}-${label}.json`;
  writeFileSync(file, JSON.stringify(result, null, 2));
  const flat = flatten(perUser);
  const errors = Object.entries(flat).filter(([, e]) => !(e as Entry).ok);
  console.log(`· Foto guardada en ${file}: ${members.length} usuarios, ${Object.keys(flat).length} lecturas, ${errors.length} con error.`);
  for (const [k, e] of errors) console.log(`  ⚠ ${k}: ${(e as { error: string }).error}`);

  const other = arg("compare");
  if (other) {
    const prev = flatten((JSON.parse(readFileSync(`${DIR}/${slug}-${other}.json`, "utf8")) as { users: Record<string, unknown> }).users);
    const keys = new Set([...Object.keys(prev), ...Object.keys(flat)]);
    const diffs: string[] = [];
    const orderOnly: string[] = [];
    for (const k of [...keys].sort()) {
      const a = prev[k] as Entry | undefined;
      const b = flat[k] as Entry | undefined;
      if (!a || !b) diffs.push(`${k}: ${a ? "falta ahora" : "nuevo"}`);
      else if (a.ok !== b.ok) diffs.push(`${k}: ${a.ok ? "ahora falla" : "antes fallaba"}`);
      else if (a.ok && b.ok && (a.hash !== b.hash || a.ids.join() !== b.ids.join())) {
        const gone = a.ids.filter((x) => !b.ids.includes(x)).length;
        const added = b.ids.filter((x) => !a.ids.includes(x)).length;
        // Same content in another order (ties of a non-unique ORDER BY): reported apart, not a change.
        if (gone === 0 && added === 0 && a.setHash && a.setHash === b.setHash) orderOnly.push(k);
        else diffs.push(`${k}: ids −${gone} +${added}${a.hash !== b.hash ? " · contenido distinto" : ""}`);
      }
    }
    console.log(diffs.length ? `· Diferencias contra «${other}» (${diffs.length}):\n  ${diffs.join("\n  ")}` : `· Idéntica a «${other}».`);
    if (orderOnly.length) console.log(`· Mismo contenido en otro orden (${orderOnly.length}): ${orderOnly.join(" | ")}`);
    if (diffs.length) process.exitCode = 2;
  }
}

function flatten(users: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [u, v] of Object.entries(users)) {
    for (const [s, reads] of Object.entries(v as Record<string, unknown>)) {
      if (["role", "markets", "scopes"].includes(s)) {
        out[`${u} / ${s}`] = { ok: true, count: null, ids: [], hash: createHash("sha256").update(stable(reads)).digest("hex").slice(0, 16) };
        continue;
      }
      for (const [name, e] of Object.entries(reads as Record<string, unknown>)) out[`${u} / ${s} / ${name}`] = e;
    }
  }
  return out;
}

// The pool is always closed, on success, on error and on Ctrl-C, so no pooler slot stays taken.
process.once("SIGINT", () => void closeDb().finally(() => process.exit(130)));
main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
