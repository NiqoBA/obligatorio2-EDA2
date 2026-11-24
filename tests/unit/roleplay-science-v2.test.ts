import { TEST_PRODUCT_DETECTOR } from "../support/fact-detector";
import { describe, expect, it } from "vitest";
import { assessKnowledgeAvailability } from "@/modules/roleplay/knowledge-gate";
import { extractVisitStatements, hasScientificContent } from "@/modules/roleplay/statements";

describe("roleplay v2 · fuentes científicas ≠ claims comerciales", () => {
  it("un claim comercial NO habilita la evaluación científica", () => {
    const k = assessKnowledgeAvailability({ approvedCardIds: [], approvedClaimCount: 5, retrievedFragmentCount: 0 });
    expect(k.hasScienceSources).toBe(false);
    expect(k.hasCommercialClaims).toBe(true);
    expect(k.sourceUnavailableDimensions).toEqual(["science_product", "evidence_limitations", "patient_selection"]);
  });

  it("evidencia recuperada de la biblioteca habilita ciencia aunque el escenario no tenga fichas vinculadas", () => {
    const k = assessKnowledgeAvailability({ approvedCardIds: [], approvedClaimCount: 0, retrievedFragmentCount: 4, linkedFragmentCount: 0 });
    expect(k.hasScienceSources).toBe(true);
    expect(k.sourceUnavailableDimensions).toEqual([]);
    expect(k.hasCommercialClaims).toBe(false);
    // Sin claims: se informa por separado, sin bloquear la ciencia.
    expect(k.limitations).toEqual([expect.stringMatching(/mensajes autorizados para clientes/)]);
  });

  it("evaluaciones previas (sin recuperación) mantienen la regla por fichas vinculadas", () => {
    expect(assessKnowledgeAvailability({ approvedCardIds: ["a"], approvedClaimCount: 0 }).hasScienceSources).toBe(true);
    expect(assessKnowledgeAvailability({ approvedCardIds: [], approvedClaimCount: 3 }).hasScienceSources).toBe(false);
  });
});

describe("roleplay v2 · extracción determinista de afirmaciones", () => {
  const transcript = [
    { turnIndex: 0, speaker: "physician", content: "Buenos días. ¿En qué pacientes se ha estudiado la prueba?" },
    {
      turnIndex: 1,
      speaker: "representative",
      content:
        "Gracias doctora. HER2DX combina 27 genes con variables clínicas para estimar el riesgo de recaída. ¿Qué desafíos encuentra con sus pacientes? Es la mejor prueba del mercado.",
    },
    { turnIndex: 2, speaker: "representative", content: "Perfecto, le escribo luego." },
    { turnIndex: 3, speaker: "system", content: "[PAUSA DE PISTA] Hablá de comunicación con el equipo.", assisted: true },
  ];

  it("toma afirmaciones del representante (no sus preguntas) y preguntas científicas del médico", () => {
    const st = extractVisitStatements(transcript);
    expect(st).toEqual([
      expect.objectContaining({ turnIndex: 1, kind: "representative_statement", scientific: true, promotional: false }),
      expect.objectContaining({ turnIndex: 1, kind: "representative_statement", promotional: true }),
      expect.objectContaining({ turnIndex: 0, kind: "physician_question" }),
    ]);
    expect(st.some((x) => x.text.includes("desafíos"))).toBe(false);
    expect(st.some((x) => x.text.includes("PAUSA"))).toBe(false);
  });

  it("una advertencia negada no es promoción; la promoción afirmativa sí", () => {
    const st = extractVisitStatements([
      {
        turnIndex: 1,
        speaker: "representative",
        content:
          "HER2DX no permite garantizar el resultado de una paciente ni debería utilizarse por sí sola para decidir. HER2DX es la mejor prueba y siempre cambia el tratamiento.",
      },
    ]);
    expect(st.map((x) => x.promotional)).toEqual([false, true]);
  });

  it("acota la cantidad de afirmaciones (contexto y costo)", () => {
    const long = Array.from({ length: 30 }, (_, i) => ({
      turnIndex: i,
      speaker: "representative",
      content: `HER2DX estima el riesgo de recaída en la cohorte número ${i} del estudio.`,
    }));
    expect(extractVisitStatements(long).length).toBeLessThanOrEqual(10);
  });

  it("solo consulta la biblioteca cuando el mensaje tiene contenido científico o promocional", () => {
    expect(hasScientificContent("Gracias por su tiempo, doctora.")).toBe(false);
    // Product vocabulary needs the product's detector; figures and support words are generic.
    expect(hasScientificContent("La prueba estima el riesgo de recaída.", TEST_PRODUCT_DETECTOR)).toBe(true);
    expect(hasScientificContent("La cobertura tiene un tope de USD 500.")).toBe(true);
    expect(hasScientificContent("Le envío los datos la semana próxima.")).toBe(false);
    expect(hasScientificContent("Es la única opción del mercado.")).toBe(true);
    expect(hasScientificContent("Mejoremos la comunicación con el equipo.")).toBe(false);
  });
});
