import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import type { Actor } from "@/modules/auth/permissions";
import { DomainError } from "@/lib/errors";

/**
 * Data Access Layer entry point: validates the Supabase JWT (getClaims checks
 * the signature) and resolves the application Actor. Deduplicated per request.
 */
export const getCurrentActor = cache(async (): Promise<Actor | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getClaims();
  const sub = data?.claims?.sub;
  if (error || !sub) return null;
  return loadActorByAuthUserId(sub);
});

/**
 * For pages: redirect to /login when there is no valid session/profile, and to
 * the password page while the account still has a temporary password.
 */
export async function requireActorOrRedirect(opts: { allowPendingPassword?: boolean } = {}): Promise<Actor> {
  const actor = await getCurrentActor();
  if (!actor) redirect("/login");
  if (actor.mustChangePassword && !opts.allowPendingPassword) redirect("/account/password");
  return actor;
}

/** For route handlers and server actions: throw instead of redirecting. */
export async function requireActor(opts: { allowPendingPassword?: boolean } = {}): Promise<Actor> {
  const actor = await getCurrentActor();
  if (!actor) throw new DomainError("UNAUTHENTICATED", "Tu sesión expiró. Vuelve a iniciar sesión.");
  if (actor.mustChangePassword && !opts.allowPendingPassword) {
    throw new DomainError("FORBIDDEN", "Debes cambiar tu contraseña temporal antes de continuar.");
  }
  return actor;
}

export async function clientIp(): Promise<string | null> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? null;
}
