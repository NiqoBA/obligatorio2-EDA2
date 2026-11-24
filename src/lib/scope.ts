import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { Actor } from "@/modules/auth/permissions";
import { resolveScope } from "@/modules/catalog/service";
import { safeInternalPath } from "./internal-path";

export { safeInternalPath };

export const SCOPE_COOKIE = "sg_scope";
/** Request header set by the proxy with the path being rendered (layouts do not receive it). */
export const PATH_HEADER = "x-sg-path";

/**
 * Current product×market scope for the page (cookie), validated against the actor's access.
 * Memoized per request (layout + page share it); the actor object comes from the per-request
 * cached getCurrentActor, so the key never crosses users.
 */
export const getPageScope = cache(async (actor: Actor) => {
  const raw = (await cookies()).get(SCOPE_COOKIE)?.value ?? "";
  const [productId, marketId] = raw.split(":");
  return resolveScope(actor, { productId, marketId });
});

/** Path (+ query) of the page being rendered, as forwarded by the proxy. */
export async function currentPath(): Promise<string> {
  const p = (await headers()).get(PATH_HEADER) ?? "/";
  return safeInternalPath(p) ?? "/";
}

/** Link that selects a product × market (validated by /alcance) and then opens `to`. */
export function scopeSwitchHref(scope: { productId: string; marketId: string }, to: string): string {
  const q = new URLSearchParams({ p: scope.productId, m: scope.marketId, a: to });
  return `/alcance?${q.toString()}`;
}

/**
 * Detail pages (a scenario, batch, document, chat, attempt…): the record's own product × market is
 * the context. If it is another combination the actor is authorized for, the scope is switched
 * (and the sidebar shows it) before rendering; if the actor has no access to that combination the
 * record does not exist for them (404). Never renders a record under a different scope.
 */
export async function alignRecordScope(
  actor: Actor,
  record: {
    productId: string | null;
    marketId: string | null;
    /** Multi-market content (migration 0022): where the record is visible besides its origin market. */
    scope?: "base" | "markets";
    audienceMarketIds?: string[];
  },
) {
  const scope = await getPageScope(actor);
  if (!record.productId || !record.marketId) return scope;
  // Markets where the record may be shown: its audience (base = every market of the product);
  // without scope fields, only its own market (as before).
  const fits = (s: { productId: string; marketId: string }) =>
    s.productId === record.productId &&
    (record.scope === "base" ? true : (record.scope === "markets" ? record.audienceMarketIds ?? [] : [record.marketId]).includes(s.marketId));
  if (scope && fits(scope.current)) return scope;
  const candidates = scope?.all.filter(fits) ?? [];
  const target = candidates.find((s) => s.marketId === record.marketId) ?? candidates[0];
  if (!target) notFound();
  redirect(scopeSwitchHref(target, await currentPath()));
}
