import { describe, expect, it } from "vitest";
import type { Actor } from "@/modules/auth/permissions";
import { buildNavigation, homeFor, isSupervisor } from "@/lib/navigation";

const actor = (role: Actor["role"], grants: Actor["grants"] = []): Actor => ({
  userId: "u",
  organizationId: "o",
  email: "x@test",
  name: "X",
  role,
  marketIds: ["mx"],
  grants,
  mustChangePassword: false,
});
const hrefs = (a: Actor, view?: "representative" | "manager") =>
  buildNavigation(a, view).flatMap((s) => s.items.map((i) => i.href));

describe("navegación por rol real", () => {
  it("representante: Inicio, Diagnóstico, Capacitación, Coach, Roleplays, Mi progreso + Búsqueda", () => {
    const rep = actor("representative");
    expect(isSupervisor(rep)).toBe(false);
    expect(homeFor(rep)).toBe("/");
    expect(hrefs(rep)).toEqual(["/", "/diagnostico", "/capacitacion", "/coach", "/roleplays", "/progreso", "/busqueda"]);
    expect(hrefs(rep).some((h) => h.startsWith("/gerente") || h.startsWith("/admin"))).toBe(false);
  });

  it("gerente: Dashboard, Asistente, Representantes, Conocimiento, Fichas, Escenarios, Evaluaciones + Búsqueda, sin Administración", () => {
    const m = actor("manager");
    expect(homeFor(m)).toBe("/gerente");
    expect(hrefs(m)).toEqual([
      "/gerente",
      "/gerente/asistente",
      "/gerente/representantes",
      "/gerente/conocimiento",
      "/gerente/fichas",
      "/gerente/programa",
      "/gerente/escenarios",
      "/gerente/evaluaciones",
      "/busqueda",
    ]);
  });

  it("admin: además Administración", () => {
    expect(hrefs(actor("admin"))).toContain("/admin/users");
  });

  it("supervisor puede previsualizar la interfaz de representante sin cambiar permisos", () => {
    const admin = actor("admin");
    expect(homeFor(admin, "representative")).toBe("/");
    expect(hrefs(admin)).toContain("/admin/users");
    const preview = hrefs(admin, "representative");
    expect(preview).toEqual(["/", "/diagnostico", "/capacitacion", "/coach", "/roleplays", "/progreso", "/busqueda"]);
    expect(preview).not.toContain("/gerente");
    expect(homeFor(actor("representative"), "manager")).toBe("/");
    expect(hrefs(actor("representative"), "manager")).not.toContain("/gerente");
  });

  it("una concesión individual no convierte a un representante en supervisor", () => {
    expect(isSupervisor(actor("representative", ["commercial_approve"]))).toBe(false);
  });

  it("roleplays y escenarios ya no están en preview", () => {
    const previews = buildNavigation(actor("manager"))
      .flatMap((s) => s.items)
      .filter((i) => i.preview)
      .map((i) => i.href);
    expect(previews).toEqual([]);
    const repPreviews = buildNavigation(actor("representative"))
      .flatMap((s) => s.items)
      .filter((i) => i.preview)
      .map((i) => i.href);
    expect(repPreviews).toEqual([]);
  });
});
