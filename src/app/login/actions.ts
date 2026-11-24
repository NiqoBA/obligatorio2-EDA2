"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { clientIp } from "@/lib/auth/current";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { loadActorByAuthUserId, recordAuthEvent, recordLogin } from "@/modules/auth/service";
import { homeFor } from "@/lib/navigation";

const loginSchema = z.object({
  email: z.email("Email inválido").max(320),
  password: z.string().min(1, "Ingresa tu contraseña").max(200),
});

export type LoginState = { error?: string };

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = loginSchema.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  const email = parsed.data.email.trim().toLowerCase();
  const ip = await clientIp();

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password: parsed.data.password });
  if (error || !data.user) {
    await recordAuthEvent("auth.login_failed", { email, ipAddress: ip });
    return { error: "Email o contraseña incorrectos" };
  }

  const actor = await loadActorByAuthUserId(data.user.id);
  if (!actor) {
    await supabase.auth.signOut();
    await recordAuthEvent("auth.login_denied_no_profile", { email, ipAddress: ip });
    return { error: "Tu usuario no tiene acceso a la plataforma. Contacta a un administrador." };
  }
  await recordLogin(actor, ip);
  redirect(homeFor(actor));
}
