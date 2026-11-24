import { describe, expect, it } from "vitest";
import { isCommonWord } from "@/lib/common-words-es";
import { PROMISE } from "@/modules/roleplay/followup";
import { extractVisitStatements } from "@/modules/roleplay/statements";
import { createFactDetector, productGlossary } from "@/modules/roleplay/statements-generic";

/** Another industry: a travel insurance product and its approved cards. */
const travel = createFactDetector({
  productNames: ["Seguro Viajero Plus"],
  glossary: productGlossary([
    "Cobertura de equipaje: pérdida y demora en aeropuertos",
    "Cancelación del viaje con reintegro según anticipación",
    "Asistencia médica en el exterior con prestadores en convenio",
  ]),
});

describe("detector de afirmaciones (cualquier rubro)", () => {
  it("cifras, cantidades, nombre del producto y palabras de respaldo", () => {
    expect(travel.reasons("El tope es de USD 1500 por evento.")).toContain("cifra");
    expect(travel.reasons("Lo contrata la mayoría de las agencias del país.")).toContain("cifra");
    expect(travel.reasons("Seguro Viajero Plus funciona en todo el mundo.")).toContain("producto");
    expect(travel.reasons("No tengo una fuente que lo respalde.")).toContain("respaldo");
  });

  it("vocabulario del producto: al menos dos términos distintivos", () => {
    expect(travel.reasons("La demora de equipaje en aeropuertos queda cubierta.")).toEqual([expect.stringMatching(/^vocabulario/)]);
    // One distinctive term is not enough (the old «one term plus a verb» rule is gone).
    expect(travel.reasons("El equipaje es importante.")).toEqual([]);
  });

  it("palabras comunes de cortesía no cuentan aunque aparezcan en las fichas", () => {
    const d = createFactDetector({ productNames: [], glossary: productGlossary(["Disponible para comunicar y explicar la experiencia"]) });
    expect(d.reasons("Si no está disponible, se lo comunicaré y le explicaré mi experiencia.")).toEqual([]);
    expect(isCommonWord("comunicaré")).toBe(true);
    expect(isCommonWord("aeropuertos")).toBe(false);
  });

  it("las promesas de seguimiento no son afirmaciones, también en futuro", () => {
    for (const s of ["Le enviaré la cobertura de equipaje por correo.", "Compartiré el detalle de reintegro.", "Coordinamos 10 minutos la semana próxima."]) {
      expect(PROMISE.test(s)).toBe(true);
      expect(travel.reasons(s)).toEqual([]);
    }
    expect(PROMISE.test("Repaso la cobertura con usted.")).toBe(false);
  });

  it("extrae afirmaciones y preguntas del cliente con el detector del producto", () => {
    const st = extractVisitStatements(
      [
        { turnIndex: 0, speaker: "physician", content: "¿Qué cubre exactamente si se demora el equipaje en el aeropuerto?" },
        { turnIndex: 1, speaker: "representative", content: "Muchas gracias por su tiempo. La demora de equipaje en aeropuertos está cubierta desde las 12 horas." },
      ],
      travel,
    );
    expect(st.map((s) => [s.kind, s.text])).toEqual([
      ["representative_statement", "La demora de equipaje en aeropuertos está cubierta desde las 12 horas."],
      ["physician_question", "¿Qué cubre exactamente si se demora el equipaje en el aeropuerto?"],
    ]);
  });
});
