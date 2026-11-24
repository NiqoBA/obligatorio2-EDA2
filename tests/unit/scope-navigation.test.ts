import { describe, expect, it } from "vitest";
import { safeInternalPath } from "@/lib/internal-path";
import { scopeSwitchTarget } from "@/lib/navigation";
import { primingTerms, transcriptionConfig } from "@/modules/roleplay/voice/instructions";

describe("cambio de producto · destino", () => {
  it("una lista se conserva (con sus filtros); un registro del alcance anterior vuelve a la lista de su sección", () => {
    expect(scopeSwitchTarget("/gerente/escenarios?estado=draft", "/gerente")).toBe("/gerente/escenarios?estado=draft");
    expect(scopeSwitchTarget("/gerente/escenarios/0b1c6f3e-0000-4000-8000-000000000000", "/gerente")).toBe("/gerente/escenarios");
    expect(scopeSwitchTarget("/gerente/conocimiento/importar/abc/propuesta/def", "/gerente")).toBe("/gerente/conocimiento/importar");
    expect(scopeSwitchTarget("/gerente/fichas?lote=abc&ficha=def", "/gerente")).toBe("/gerente/fichas");
    expect(scopeSwitchTarget("/busqueda?q=pcr&usage=x&otro=1", "/")).toBe("/busqueda?q=pcr&usage=x");
    expect(scopeSwitchTarget("/coach?chat=abc", "/")).toBe("/coach");
    expect(scopeSwitchTarget("/capacitacion/objetivos/abc/fichas/def", "/")).toBe("/capacitacion");
    expect(scopeSwitchTarget("/roleplays/abc", "/")).toBe("/roleplays");
    expect(scopeSwitchTarget("/fichas/abc", "/gerente")).toBe("/gerente");
    expect(scopeSwitchTarget("/gerente/asistente/abc", "/gerente")).toBe("/gerente/asistente");
  });

  it("solo rutas internas de la app", () => {
    expect(safeInternalPath("/gerente/escenarios?estado=draft")).toBe("/gerente/escenarios?estado=draft");
    for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "/api/documents", "/_next/x", "/login", "/a/../b", "javascript:alert(1)", "", null]) {
      expect(safeInternalPath(bad)).toBeNull();
    }
  });
});

describe("voz · vocabulario del producto de la visita", () => {
  it("usa el nombre del catálogo; más las siglas de sus fichas aprobadas", () => {
    expect(primingTerms({ name: "HER2DX", slug: "her2dx" }, ["pCR", "IHC"])).toEqual(["HER2DX", "pCR", "IHC"]);
    expect(primingTerms({ name: "Prueba B", slug: "prueba-b" })).toEqual(["Prueba B"]);
    const c = transcriptionConfig("gpt-4o-transcribe", { name: "Prueba B", slug: "prueba-b" });
    expect(c.prompt).toContain("Producto: Prueba B.");
    expect(c.prompt).not.toContain("HER2DX");
  });
});
