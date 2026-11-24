"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { type ActionState, runAction } from "@/lib/action-result";
import { clientIp, requireActor } from "@/lib/auth/current";
import { DomainError } from "@/lib/errors";
import { homeFor } from "@/lib/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getUiView } from "@/lib/ui-view";
import type { Actor } from "@/modules/auth/permissions";
import { markPasswordChanged } from "@/modules/users/service";

const schema = z
  .object({
    current: z.string().min(1, "Ingresa tu contraseña actual"),
    next: z.string().min(12, "La nueva contraseña debe tener al menos 12 caracteres").max(200),
    confirm: z.string(),
  })
  .refine((v) => v.next === v.confirm, { message: "Las contraseñas no coinciden" })
  .refine((v) => v.next !== v.current, { message: "La nueva contraseña debe ser distinta de la actual" });

export async function changePasswordAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let actor: Actor | null = null;
  const state = await runAction(async () => {
    actor = await requireActor({ allowPendingPassword: true });
    const input = schema.parse({ current: fd.get("current"), next: fd.get("next"), confirm: fd.get("confirm") });
    const supabase = await createSupabaseServerClient();
    // Re-authenticate before changing the password.
    const { error: authError } = await supabase.auth.signInWithPassword({ email: actor.email, password: input.current });
    if (authError) throw new DomainError("VALIDATION", "La contraseña actual no es correcta");
    const { error } = await supabase.auth.updateUser({ password: input.next });
    if (error) throw new DomainError("VALIDATION", `No se pudo cambiar la contraseña: ${error.message}`);
    await markPasswordChanged(actor, { ipAddress: await clientIp() });
  });
  if (state.error) return state;
  redirect(homeFor(actor!, await getUiView(actor!)));
}
