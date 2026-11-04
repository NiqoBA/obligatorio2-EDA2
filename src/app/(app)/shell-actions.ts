"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { clientIp, getCurrentActor } from "@/lib/auth/current";
import { SCOPE_COOKIE } from "@/lib/scope";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { recordAuthEvent } from "@/modules/auth/service";
import { listAccessibleScopes } from "@/modules/catalog/service";

export async function logoutAction(): Promise<void> {
  const actor = await getCurrentActor();
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  if (actor) await recordAuthEvent("auth.logout", { actor, ipAddress: await clientIp() });
  redirect("/login");
}

export async function selectScopeAction(formData: FormData): Promise<void> {
  const actor = await getCurrentActor();
  if (!actor || actor.mustChangePassword) redirect("/login");
  const value = String(formData.get("scope") ?? "");
  const [productId, marketId] = value.split(":");
  const allowed = (await listAccessibleScopes(actor)).some((s) => s.productId === productId && s.marketId === marketId);
  if (allowed) {
    (await cookies()).set(SCOPE_COOKIE, value, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  }
  redirect("/");
}
