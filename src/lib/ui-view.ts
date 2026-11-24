import "server-only";

import { cookies } from "next/headers";
import { type Actor, can } from "@/modules/auth/permissions";

/** Cookie: UI chrome only. Server actions always use the real role. */
export const UI_VIEW_COOKIE = "sg_ui_view";

export type UiView = "representative" | "manager";

export const UI_VIEW_LABEL: Record<UiView, string> = {
  representative: "Representante",
  manager: "Gerente",
};

/** Supervisors (manager/admin) may preview the representative shell. */
export function canSwitchUiView(actor: Actor): boolean {
  return can(actor, "cards:read_all");
}

export function defaultUiView(actor: Actor): UiView {
  return canSwitchUiView(actor) ? "manager" : "representative";
}

/** Resolve the active UI view. Non-supervisors are always locked to representative. */
export async function getUiView(actor: Actor): Promise<UiView> {
  if (!canSwitchUiView(actor)) return "representative";
  const raw = (await cookies()).get(UI_VIEW_COOKIE)?.value;
  return raw === "representative" || raw === "manager" ? raw : defaultUiView(actor);
}
