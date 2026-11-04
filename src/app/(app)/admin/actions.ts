"use server";

import { revalidatePath } from "next/cache";
import { type ActionState, runAction } from "@/lib/action-result";
import { clientIp, requireActor } from "@/lib/auth/current";
import { createUser, resetTemporaryPassword, setUserActive, updateUserAccess } from "@/modules/users/service";

const str = (fd: FormData, key: string) => String(fd.get(key) ?? "");
const all = (fd: FormData, key: string) => fd.getAll(key).map(String).filter(Boolean);

export async function createUserAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const { temporaryPassword } = await createUser(
      actor,
      {
        email: str(fd, "email"),
        name: str(fd, "name"),
        role: str(fd, "role") as never,
        marketIds: all(fd, "marketIds"),
        grants: all(fd, "grants") as never,
      },
      { ipAddress: await clientIp() },
    );
    revalidatePath("/admin/users");
    return temporaryPassword
      ? `Usuario creado. Contraseña temporal (se muestra una sola vez; deberá cambiarla al ingresar): ${temporaryPassword}`
      : "Usuario creado y vinculado a una cuenta de Auth existente (conserva su contraseña).";
  });
}

export async function updateAccessAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await updateUserAccess(
      actor,
      str(fd, "userId"),
      { role: str(fd, "role") as never, marketIds: all(fd, "marketIds"), grants: all(fd, "grants") as never },
      { ipAddress: await clientIp() },
    );
    revalidatePath(`/admin/users/${str(fd, "userId")}`);
    return "Accesos actualizados.";
  });
}

export async function setActiveAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const active = str(fd, "active") === "true";
    await setUserActive(actor, str(fd, "userId"), active, { ipAddress: await clientIp() });
    revalidatePath(`/admin/users/${str(fd, "userId")}`);
    return active ? "Acceso activado." : "Acceso desactivado: la cuenta queda bloqueada en Supabase Auth.";
  });
}

export async function resetPasswordAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const { temporaryPassword } = await resetTemporaryPassword(actor, str(fd, "userId"), { ipAddress: await clientIp() });
    revalidatePath(`/admin/users/${str(fd, "userId")}`);
    return `Nueva contraseña temporal (se muestra una sola vez): ${temporaryPassword}`;
  });
}
