/**
 * Multi-market audience helpers shared by server and client code (no database access here).
 * The server-side rules live in modules/catalog/audience.ts.
 */

/** Manager list filter: «todos» (any market of theirs), «base», «pais» (specific to the scope's market). */
export const AUDIENCE_FILTERS = ["todos", "base", "pais"] as const;
export type AudienceFilter = (typeof AUDIENCE_FILTERS)[number];
export const AUDIENCE_FILTER_LABEL: Record<AudienceFilter, string> = { todos: "Todos", base: "Base", pais: "País" };

export function parseAudienceFilter(raw: string | string[] | undefined): AudienceFilter {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return (AUDIENCE_FILTERS as readonly string[]).includes(v ?? "") ? (v as AudienceFilter) : "todos";
}

/** Label of an audience for the UI: «Base» or the country codes («UY · AR»). */
export function audienceLabel(row: { scope: "base" | "markets"; audienceMarketIds: string[] }, codeOf: (marketId: string) => string | undefined): string {
  if (row.scope === "base") return "Base";
  const codes = row.audienceMarketIds.map((m) => codeOf(m) ?? "otro país");
  return codes.length ? codes.join(" · ") : "—";
}
