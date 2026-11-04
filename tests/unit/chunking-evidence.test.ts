import { describe, expect, it } from "vitest";
import { chunkSegments, locatorFor } from "@/modules/documents/chunking";
import { quoteAppearsIn, literalIn } from "@/modules/extraction/evidence";
import { buildWindows } from "@/modules/extraction/service";

describe("chunkSegments", () => {
  it("nunca cruza páginas y mantiene offsets consistentes con el texto completo", () => {
    const segments = [
      { text: "Pagina uno. " + "a".repeat(50), page: 1 },
      { text: "Pagina dos.\n\nSegundo parrafo.", page: 2 },
    ];
    const full = segments.map((s) => s.text).join("\n\n");
    const chunks = chunkSegments(segments);
    expect(chunks.map((c) => c.pageStart)).toEqual([1, 2]);
    for (const c of chunks) expect(full.slice(c.charStart, c.charEnd)).toBe(c.content);
    expect(chunks.map((c) => c.chunkIndex)).toEqual([0, 1]);
  });

  it("respeta el tamaño máximo partiendo por oraciones", () => {
    const sentence = "Esta es una oración de prueba bastante larga para el test. ";
    const text = sentence.repeat(80);
    const chunks = chunkSegments([{ text }], { targetChars: 500, maxChars: 700 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(700);
  });

  it("genera localizadores legibles", () => {
    expect(locatorFor({ pageStart: 4, pageEnd: 4 })).toBe("p. 4");
    expect(locatorFor({ sectionTitle: "Resultados" })).toBe("Sección: Resultados");
  });
});

describe("verificación de citas literales", () => {
  const source = `El estudio incluyó pacientes con cáncer de mama HER2-positivo en estadio temprano.
Los resultados se reportaron como “puntuación de riesgo” y se valida-
ron en una cohorte independiente.`;

  it("acepta citas exactas, con diferencias de espacios, mayúsculas, comillas y guionado", () => {
    expect(quoteAppearsIn("incluyó pacientes con cáncer de mama HER2-positivo", source)).toBe(true);
    expect(quoteAppearsIn("INCLUYÓ   pacientes con cáncer\nde mama", source)).toBe(true);
    expect(quoteAppearsIn('se reportaron como "puntuación de riesgo"', source)).toBe(true);
    expect(quoteAppearsIn("se validaron en una cohorte independiente", source)).toBe(true);
  });

  it("acepta elipsis solo si cada parte aparece en orden", () => {
    expect(quoteAppearsIn("El estudio incluyó pacientes... se validaron en una cohorte independiente", source)).toBe(true);
    expect(quoteAppearsIn("se validaron en una cohorte independiente... El estudio incluyó pacientes", source)).toBe(false);
  });

  it("rechaza citas inventadas, parafraseadas o demasiado cortas", () => {
    expect(quoteAppearsIn("El estudio demostró una mejora del 40% en supervivencia", source)).toBe(false);
    expect(quoteAppearsIn("pacientes con cáncer de mama HER2-negativo", source)).toBe(false);
    expect(quoteAppearsIn("cáncer", source)).toBe(false);
  });

  it("literalIn exige que el valor esté escrito en la fuente", () => {
    expect(literalIn("10.1000/xyz123", "doi: 10.1000/xyz123")).toBe(true);
    expect(literalIn("10.1000/inventado", "doi: 10.1000/xyz123")).toBe(false);
  });
});

describe("buildWindows", () => {
  it("agrupa fragmentos sin exceder el tamaño salvo un fragmento individual", () => {
    const chunks = Array.from({ length: 10 }, (_, i) => ({ content: "x".repeat(300), i }));
    const windows = buildWindows(chunks, 1000);
    expect(windows.map((w) => w.length)).toEqual([3, 3, 3, 1]);
  });
});
