import { randomUUID } from "node:crypto";
import { getDb } from "@/db/client";
import { markets, organizations, productMarkets, products, userMarketAssignments, users } from "@/db/schema";
import type { Actor, Role } from "@/modules/auth/permissions";
import { loadActorByAuthUserId } from "@/modules/auth/service";

/**
 * Multi-market fixture (test data only, never real data).
 *
 * Organization A: markets UY, AR and CL; product «Seguro de viaje» available in UY and AR only.
 * Organization B: market UY and a product with the same name and slug (to catch cross-org leaks).
 *
 * Audiences for content rows: `aud.base` (every market of the product), `aud.UY`, `aud.AR`,
 * `aud.UYAR` (both), each with its origin market (market_id).
 */
export async function createMultiMarketOrgs() {
  const db = getDb();
  async function org(label: string, codes: string[], available: string[]) {
    const [o] = await db.insert(organizations).values({ name: `Org ${label}`, slug: `org-${label.toLowerCase()}-${randomUUID().slice(0, 8)}` }).returning();
    const m: Record<string, string> = {};
    for (const code of codes) {
      const [row] = await db.insert(markets).values({ organizationId: o!.id, code, name: code, locale: `es-${code}` }).returning();
      m[code] = row!.id;
    }
    const [p] = await db.insert(products).values({ organizationId: o!.id, slug: "seguro-de-viaje", name: "Seguro de viaje", baseLocale: "es-UY" }).returning();
    for (const code of available) await db.insert(productMarkets).values({ productId: p!.id, marketId: m[code]! });
    async function user(role: Role, codes: string[], label2: string): Promise<Actor> {
      const authUserId = randomUUID();
      const [u] = await db
        .insert(users)
        .values({ authUserId, organizationId: o!.id, email: `${label}-${label2}-${authUserId}@test.local`, name: `${label} ${label2}`, role })
        .returning();
      for (const code of codes) await db.insert(userMarketAssignments).values({ userId: u!.id, marketId: m[code]! });
      return (await loadActorByAuthUserId(authUserId))!;
    }
    const aud = {
      base: { marketId: m.UY!, scope: "base" as const, audienceMarketIds: [] as string[] },
      UY: { marketId: m.UY!, scope: "markets" as const, audienceMarketIds: [m.UY!] },
      AR: { marketId: m.AR ?? m.UY!, scope: "markets" as const, audienceMarketIds: [m.AR ?? m.UY!] },
      UYAR: { marketId: m.UY!, scope: "markets" as const, audienceMarketIds: m.AR ? [m.UY!, m.AR] : [m.UY!] },
    };
    return { org: o!, product: p!, m, aud, user, scope: (code: string) => ({ productId: p!.id, marketId: m[code]! }) };
  }

  const A = await org("A", ["UY", "AR", "CL"], ["UY", "AR"]);
  const B = await org("B", ["UY"], ["UY"]);
  return {
    A: {
      ...A,
      admin: await A.user("admin", ["UY", "AR", "CL"], "admin"),
      managerAll: await A.user("manager", ["UY", "AR"], "gerente-todos"),
      managerUY: await A.user("manager", ["UY"], "gerente-uy"),
      repUY: await A.user("representative", ["UY"], "rep-uy"),
      repAR: await A.user("representative", ["AR"], "rep-ar"),
    },
    B: {
      ...B,
      admin: await B.user("admin", ["UY"], "admin"),
      repUY: await B.user("representative", ["UY"], "rep-uy"),
    },
  };
}
export type MultiMarket = Awaited<ReturnType<typeof createMultiMarketOrgs>>;

/** Title marker that says which org/audience a row belongs to (asserted by leak tests). */
export const tag = (org: "A" | "B", audience: "base" | "UY" | "AR" | "UYAR") => `[${org}:${audience}]`;
