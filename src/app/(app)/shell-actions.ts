"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { clientIp, getCurrentActor } from "@/lib/auth/current";
import { homeFor, scopeSwitchTarget } from "@/lib/navigation";
import { SCOPE_COOKIE, safeInternalPath } from "@/lib/scope";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { canSwitchUiView, getUiView, UI_VIEW_COOKIE, type UiView } from "@/lib/ui-view";
import { recordAuthEvent } from "@/modules/auth/service";
import { listAccessibleScopes } from "@/modules/catalog/service";

const cookieOpts = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" };

export async function logoutAction(): Promise<void> {
  const actor = await getCurrentActor();
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  const jar = await cookies();
  jar.delete(SCOPE_COOKIE);
  jar.delete(UI_VIEW_COOKIE);
  if (actor) await recordAuthEvent("auth.logout", { actor, ipAddress: await clientIp() });
  redirect("/login");
}

/**
 * Sidebar «Producto · mercado» selector. Only a combination the actor is authorized for is stored
 * (organization, assigned market, active product available there); the page then reloads the same
 * section for the new scope (`to`, an internal path) — or its list, if it was a record of the old one.
 */
export async function selectScopeAction(formData: FormData): Promise<void> {
  const actor = await getCurrentActor();
  if (!actor || actor.mustChangePassword) redirect("/login");
  const value = String(formData.get("scope") ?? "");
  const [productId, marketId] = value.split(":");
  const allowed = (await listAccessibleScopes(actor)).some((s) => s.productId === productId && s.marketId === marketId);
  if (allowed) {
    (await cookies()).set(SCOPE_COOKIE, `${productId}:${marketId}`, cookieOpts);
  }
  const home = homeFor(actor, await getUiView(actor));
  const from = safeInternalPath(String(formData.get("to") ?? ""));
  redirect(from ? scopeSwitchTarget(from, home) : home);
}

/**
 * Opening a record of another authorized product × market (/alcance): stores it and goes to
 * exactly that record (`to`, internal path). An unauthorized combination is not stored.
 */
export async function switchScopeAction(formData: FormData): Promise<void> {
  const actor = await getCurrentActor();
  if (!actor || actor.mustChangePassword) redirect("/login");
  const [productId, marketId] = String(formData.get("scope") ?? "").split(":");
  const allowed = (await listAccessibleScopes(actor)).some((s) => s.productId === productId && s.marketId === marketId);
  if (allowed) (await cookies()).set(SCOPE_COOKIE, `${productId}:${marketId}`, cookieOpts);
  redirect(safeInternalPath(String(formData.get("to") ?? "")) ?? homeFor(actor, await getUiView(actor)));
}

/** Switch the sidebar/home chrome between gerente and representante. Does not change permissions. */
export async function selectUiViewAction(formData: FormData): Promise<void> {
  const actor = await getCurrentActor();
  if (!actor || actor.mustChangePassword) redirect("/login");
  if (!canSwitchUiView(actor)) redirect(homeFor(actor));
  const view = String(formData.get("view") ?? "") as UiView;
  if (view !== "representative" && view !== "manager") redirect(homeFor(actor, await getUiView(actor)));
  (await cookies()).set(UI_VIEW_COOKIE, view, cookieOpts);
  redirect(homeFor(actor, view));
}
