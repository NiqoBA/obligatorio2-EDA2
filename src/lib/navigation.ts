import type { NavSection } from "@/components/shell";
import { type Actor, can } from "@/modules/auth/permissions";
import type { UiView } from "@/lib/ui-view";

/** Managers/admins supervise and curate knowledge; representatives train. */
export const isSupervisor = (actor: Actor) => can(actor, "cards:read_all");

/**
 * Effective navigation persona. Supervisors can preview the representative
 * shell via a cookie; authorization on the server still uses the real role.
 */
export function navigationView(actor: Actor, uiView?: UiView): UiView {
  if (!isSupervisor(actor)) return "representative";
  return uiView ?? "manager";
}

/** Home route for the current UI view (not a permission change). */
export const homeFor = (actor: Actor, uiView?: UiView) =>
  navigationView(actor, uiView) === "manager" ? "/gerente" : "/";

function representativeNav(actor: Actor): NavSection[] {
  return [
    {
      items: [
        { href: "/", label: "Inicio", icon: "home", exact: true },
        { href: "/diagnostico", label: "Diagnóstico", icon: "diagnostic" },
        { href: "/capacitacion", label: "Capacitación", icon: "training" },
        { href: "/coach", label: "Coach", icon: "coach" },
        { href: "/roleplays", label: "Roleplays", icon: "roleplays" },
        { href: "/progreso", label: "Mi progreso", icon: "progress" },
      ],
    },
    ...(can(actor, "knowledge:search")
      ? [{ title: "Conocimiento", items: [{ href: "/busqueda", label: "Búsqueda", icon: "search" as const }] }]
      : []),
  ];
}

function managerNav(actor: Actor): NavSection[] {
  const tools = [
    ...(can(actor, "knowledge:search") ? [{ href: "/busqueda", label: "Búsqueda", icon: "search" as const }] : []),
    ...(can(actor, "users:manage") ? [{ href: "/admin/users", label: "Administración", icon: "admin" as const }] : []),
  ];
  return [
    {
      items: [
        { href: "/gerente", label: "Dashboard", icon: "dashboard", exact: true },
        ...(can(actor, "roleplay:manage") || can(actor, "documents:upload")
          ? [{ href: "/gerente/asistente", label: "Asistente", icon: "assistant" as const }]
          : []),
        { href: "/gerente/representantes", label: "Representantes", icon: "reps" },
        { href: "/gerente/conocimiento", label: "Conocimiento", icon: "knowledge" },
        { href: "/gerente/fichas", label: "Fichas", icon: "cards" },
        { href: "/gerente/programa", label: "Programa", icon: "training" },
        { href: "/gerente/escenarios", label: "Escenarios", icon: "scenarios" },
        { href: "/gerente/evaluaciones", label: "Evaluaciones", icon: "evaluations" },
      ],
    },
    ...(tools.length ? [{ title: "Herramientas", items: tools }] : []),
  ];
}

/**
 * Navigation derived from the authenticated user's permissions + optional UI
 * view. Hiding an item is only a UX affordance: every page and action
 * re-checks permissions on the server.
 */
export function buildNavigation(actor: Actor, uiView?: UiView): NavSection[] {
  return navigationView(actor, uiView) === "manager" ? managerNav(actor) : representativeNav(actor);
}

/** Pages that list or summarize the active product × market (no record id in the path). */
const SCOPE_PAGES = new Set([
  "/",
  "/busqueda",
  "/capacitacion",
  "/capacitacion/coach",
  "/capacitacion/presentaciones/material-complementario",
  "/coach",
  "/diagnostico",
  "/progreso",
  "/roleplays",
  "/gerente",
  "/gerente/asistente",
  "/gerente/conocimiento",
  "/gerente/conocimiento/importar",
  "/gerente/conocimiento/mensajes",
  "/gerente/conocimiento/referencias",
  "/gerente/escenarios",
  "/gerente/evaluaciones",
  "/gerente/fichas",
  "/gerente/programa",
  "/gerente/representantes",
  "/admin/users",
  "/admin/policies",
]);
/** Query parameters that still make sense in another product × market (filters, not records). */
const KEPT_QUERY: Record<string, string[]> = { "/busqueda": ["q", "usage"], "/gerente/escenarios": ["estado"], "/gerente/representantes": ["estado"] };

/**
 * Where to land after choosing another product × market from `path`: the same list page (with its
 * filters), or the list of the section when `path` is a record of the previous scope (a scenario,
 * a batch, a chat…), which would not belong to the new one. Falls back to the home of the view.
 */
export function scopeSwitchTarget(path: string, home: string): string {
  const [pathname = "/", search = ""] = path.split("?");
  let p = pathname.replace(/\/+$/, "") || "/";
  while (!SCOPE_PAGES.has(p) && p !== "/") p = p.slice(0, p.lastIndexOf("/")) || "/";
  if (p === "/" && pathname !== "/") return home;
  if (p === "/gerente" && pathname !== "/gerente") return home;
  if (p !== pathname) return p;
  const keep = KEPT_QUERY[p] ?? [];
  const q = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(search)) if (keep.includes(k)) q.append(k, v);
  const qs = q.toString();
  return qs ? `${p}?${qs}` : p;
}
