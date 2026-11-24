import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guard of the multi-market migration: content with a scope (migration 0022) is filtered by market
 * ONLY through `visibleIn` / `requireAudienceAccess` (modules/catalog/audience.ts). A new exact
 * filter `eq(<content table>.marketId, …)` (or its SQL equivalent) outside the helper fails here.
 */
const CONTENT = ["documents", "importBatches", "knowledgeCards", "commercialClaims", "learningPrograms", "roleplayScenarios", "assessmentBlueprints", "productRestrictions"];
const RAW = ["documents", "import_batches", "knowledge_cards", "commercial_claims", "learning_programs", "roleplay_scenarios", "assessment_blueprints", "product_restrictions"];
const PATTERNS = [
  new RegExp(`eq\\(\\s*(${CONTENT.join("|")})\\.marketId`),
  new RegExp(`\\$\\{(${CONTENT.join("|")})\\.marketId\\}\\s*=`),
  new RegExp(`=\\s*\\$\\{(${CONTENT.join("|")})\\.marketId\\}`),
  // Raw SQL over a content table aliased in the same statement: «from knowledge_cards k … k.market_id =».
  new RegExp(`from (${RAW.join("|")}) (\\w+)[^;]*?\\b\\2\\.market_id\\s*=`, "s"),
];

/**
 * Allowed occurrences, each with its reason. «etapa 4»: Coach and evaluator, migrated in stage 4.
 * «pendiente»: modules of stage 2 not migrated yet (must be empty when stage 2 ends).
 */
const ALLOWED: Record<string, string> = {
  "src/scripts/inspect-her2dx-batch.ts": "script de inspección de solo lectura de un lote HER2DX (no es la app)",
};
const PENDING = new Set<string>([
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

describe("Filtros de mercado sobre contenido con alcance", () => {
  const offenders = files("src")
    .filter((f) => !f.startsWith("src/db/schema") && f !== "src/modules/catalog/audience.ts")
    .filter((f) => PATTERNS.some((re) => re.test(readFileSync(f, "utf8"))));

  it("no hay filtros exactos por market_id de contenido fuera del helper (salvo excepciones documentadas)", () => {
    expect(offenders.filter((f) => !(f in ALLOWED) && !PENDING.has(f))).toEqual([]);
  });

  it("la etapa 2 no deja módulos pendientes", () => {
    expect([...PENDING]).toEqual([]);
  });

  it("las excepciones siguen siendo necesarias (una que ya no tiene filtros se quita de la lista)", () => {
    expect([...Object.keys(ALLOWED), ...PENDING].filter((f) => !offenders.includes(f))).toEqual([]);
  });
});
