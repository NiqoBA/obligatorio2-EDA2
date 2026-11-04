import "server-only";
import { cookies } from "next/headers";
import type { Actor } from "@/modules/auth/permissions";
import { resolveScope } from "@/modules/catalog/service";

export const SCOPE_COOKIE = "sg_scope";

/** Current product×market scope for the page (cookie), validated against the actor's access. */
export async function getPageScope(actor: Actor) {
  const raw = (await cookies()).get(SCOPE_COOKIE)?.value ?? "";
  const [productId, marketId] = raw.split(":");
  return resolveScope(actor, { productId, marketId });
}
