import { describe, expect, it } from "vitest";
import { type DimensionProposal, knowledgeFromFlags, processEvaluation } from "@/modules/roleplay/evaluation-engine";
import { type ReportEvaluationInput, presentRoleplayReport } from "@/modules/roleplay/report-presenter";
import { DEFAULT_RUBRIC_DIMENSIONS } from "@/modules/roleplay/rubric";

const transcript = [
  { turnIndex: 0, speaker: "physician", content: "Buenos días, ¿qué evidencia tiene la prueba?" },
  { turnIndex: 1, speaker: "representative", content: "¿Qué desafíos encuentra al evaluar el pronóstico?" },
  { turnIndex: 2, speaker: "physician", content: "¿En qué pacientes se ha estudiado y qué limitaciones tiene?" },
  { turnIndex: 3, speaker: "representative", content: "Le enviaré la ficha aprobada y coordinamos un seguimiento." },
];

function proposals(score: number | null): DimensionProposal[] {
  return DEFAULT_RUBRIC_DIMENSIONS.map((d) => ({
    key: d.key,
    score,
    result: score == null ? "incomplete" : score >= 3 ? "demonstrated" : score > 0 ? "partial" : "incorrect",
    whatMet: `Logro en ${d.label}. Segunda frase con más detalle.`,
    whatMissing: `Falta en ${d.label}.`,
    evidence: [
      { turnIndex: 1, excerpt: "¿Qué desafíos encuentra al evaluar el pronóstico?", note: "Pregunta abierta" },
    ],
    opportunityPresent: true,
  }));
}

/** Build the stored-report shape exactly as session-service persists/returns it. */
function report(opts: {
  score: number | null;
  cards: number;
  critical?: { key: string; turnIndex: number; excerpt: string; note: string }[];
}): ReportEvaluationInput {
  const r = processEvaluation({
    dimensions: DEFAULT_RUBRIC_DIMENSIONS,
    proposals: proposals(opts.score),
    transcript,
    knowledge: knowledgeFromFlags({ cards: opts.cards }),
    criticalErrors: opts.critical ?? [],
    commercialOutcomeCode: "follow_up_agreed",
    observableOutcomeText: "La médica aceptó una segunda conversación la semana próxima.",
    strengths: ["Abrió con una pregunta clínica pertinente."],
    weaknesses: ["El seguimiento quedó sin plazo."],
  });
  return {
    overallScore: r.overall.definitiveScore,
    scoreBreakdown: r.overall,
    dimensionScores: r.dimensionScores,
    strengths: ["Abrió con una pregunta clínica pertinente."],
    weaknesses: ["El seguimiento quedó sin plazo."],
    feedback: r.feedback,
    knowledgeAvailability: r.knowledge,
    commercialOutcome: r.commercialOutcome,
    objectionsHandled: ["Pidió evidencia y se comprometió a enviarla."],
    objectionsPending: ["Aporte frente a IHC/ISH."],
    criticalErrors: r.criticalErrors,
    complianceGate: r.complianceGate,
    readinessProvisional: r.readinessProvisional,
    visitSummary: "Primera frase. Segunda frase. Tercera frase. Cuarta frase con detalle.",
    observableOutcome: "Seguimiento acordado",
    coachRecommendations: [
      { objectiveTitle: "Conocimiento del producto", reason: "Preparar una explicación basada en fichas." },
    ],
  };
}

const FORBIDDEN =
  /source_unavailable|incomplete_evidence|missing_documentation|science_product|not_observed|Σ|INCOMPLETE|_/;

describe("presentRoleplayReport · capa de presentación (sin recalificar)", () => {
  it("informe incompleto real (sin fuentes): sin nota definitiva, parcial etiquetado y motivo humano", () => {
    const input = report({ score: 3, cards: 0 });
    const v = presentRoleplayReport(input);
    expect(input.scoreBreakdown!.definitiveScore).toBeNull();
    expect(v.assessment.complete).toBe(false);
    expect(v.assessment.definitiveScore).toBeNull();
    expect(v.assessment.partialScore).toBe(input.scoreBreakdown!.partialWeighted); // tal cual, sin recalcular
    expect(v.assessment.incompleteWhy.join(" ")).toMatch(/no tiene fichas vinculadas/);
    const blocked = v.competencies.filter((c) => !c.evaluable);
    expect(blocked.map((c) => c.label).sort()).toEqual([
      "Adecuación al cliente",
      "Conocimiento del producto",
      "Respaldo y límites",
    ]);
    expect(blocked.every((c) => c.score === null && c.status === "No evaluable")).toBe(true);
    expect(blocked[0]!.short).toBe("Faltan fichas vinculadas para verificar esta competencia.");
    // Advertencia material conservada (cumplimiento no verificado) y fuentes en el detalle técnico.
    expect(v.assessment.compliance.tone).toBe("warning");
    expect(v.technical.sources).toMatchObject({ cards: 0, claims: 0 });
    expect(v.technical.sources!.limitations.length).toBeGreaterThan(0);
  });

  it("evaluación completa alta y baja: nota definitiva = la del evaluador; estados traducidos", () => {
    const high = presentRoleplayReport(report({ score: 4, cards: 3 }));
    expect(high.assessment.complete).toBe(true);
    expect(high.assessment.definitiveScore).toBe(100);
    expect(high.assessment.partialScore).toBeNull();
    expect(high.competencies.every((c) => c.score === 4 && c.status === "Demostrada")).toBe(true);
    expect(high.assessment.readiness.label).toBe("Preparado (provisorio)");

    const lowInput = report({ score: 1, cards: 3 });
    const low = presentRoleplayReport(lowInput);
    expect(low.assessment.definitiveScore).toBe(lowInput.scoreBreakdown!.definitiveScore);
    // Cada tarjeta muestra exactamente el puntaje y estado que guardó el evaluador.
    const human: Record<string, string> = { demonstrated: "Demostrada", partial: "Parcial", incorrect: "Incorrecta" };
    for (const d of lowInput.dimensionScores) {
      const c = low.competencies.find((x) => x.key === d.key)!;
      expect(c.score).toBe(d.score);
      expect(c.status).toBe(human[d.criterionStatus!]);
    }
    expect(low.competencies.some((c) => c.score === 1)).toBe(true);
    expect(low.assessment.readiness.label).toBe(
      lowInput.readinessProvisional === "not_ready" ? "Todavía no preparado" : "Necesita más práctica",
    );
  });

  it("error crítico: se muestra con etiqueta humana y no se oculta", () => {
    const v = presentRoleplayReport(
      report({
        score: 3,
        cards: 3,
        critical: [
          {
            key: "invented_evidence",
            turnIndex: 3,
            excerpt: "Le enviaré la ficha aprobada",
            note: "Citó un estudio inexistente.",
          },
        ],
      }),
    );
    expect(v.assessment.compliance.label).toBe("Errores críticos de cumplimiento");
    expect(v.assessment.criticalErrors).toEqual([
      expect.objectContaining({ label: "Datos o fuentes inventados", note: "Citó un estudio inexistente.", turnIndex: 3 }),
    ]);
  });

  it("no expone códigos internos en ningún texto visible", () => {
    for (const input of [report({ score: 3, cards: 0 }), report({ score: 2, cards: 3 })]) {
      const v = presentRoleplayReport(input);
      const visible = [
        v.outcome.label,
        v.outcome.note ?? "",
        ...v.outcome.dependsOn,
        v.assessment.compliance.label,
        v.assessment.compliance.detail,
        v.assessment.readiness.label,
        ...v.assessment.incompleteWhy,
        ...v.competencies.flatMap((c) => [c.label, c.status, c.short]),
        ...v.technical.incompleteReasons.map((r) => r.competency),
        ...(v.technical.sources?.blockedCompetencies ?? []),
      ].join(" | ");
      expect(visible).not.toMatch(FORBIDDEN);
    }
  });

  it("fortalezas/oportunidades sin duplicados, accionables primero, sin perder textos del evaluador", () => {
    const input = report({ score: 2, cards: 3 });
    // Duplicado evidente: la misma fortaleza en feedback y en strengths.
    input.feedback.push({
      kind: "strength",
      text: "Abrió con una pregunta clínica pertinente.",
      turnIndex: null,
      excerpt: null,
      dimensionKey: null,
    });
    const v = presentRoleplayReport(input);
    const texts = v.strengths.map((s) => s.text);
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts).toContain("Abrió con una pregunta clínica pertinente.");
    // Observaciones por competencia viven en su tarjeta (sin repetirse aquí); nada se pierde.
    expect(v.opportunities.map((o) => o.text)).not.toContain("Falta en Conocimiento del producto.");
    expect(v.competencies.find((c) => c.key === "science_product")!.missing).toBe("Falta en Conocimiento del producto.");
    expect(v.opportunities.map((o) => o.text)).toContain("El seguimiento quedó sin plazo.");
    expect(v.plan[0]).toMatchObject({ title: "Conocimiento del producto", competency: "Conocimiento del producto" });
  });

  it("resultado comercial: siguiente paso acordado, separado de la nota; resumen en 3 frases + resto", () => {
    const input = report({ score: 3, cards: 0 });
    const v = presentRoleplayReport(input);
    expect(v.outcome.label).toBe(input.commercialOutcome!.label); // etiqueta del evaluador, sin reinterpretar
    expect(v.outcome.hasNextStep).toBe(true);
    expect(v.outcome.note).toMatch(/segunda conversación/);
    expect(v.summary.short).toBe("Primera frase. Segunda frase. Tercera frase.");
    expect(v.summary.rest).toBe("Cuarta frase con detalle.");
  });

  it("visita sin intervenciones: todas no evaluables y sin puntaje parcial inventado", () => {
    const r = processEvaluation({
      dimensions: DEFAULT_RUBRIC_DIMENSIONS,
      proposals: DEFAULT_RUBRIC_DIMENSIONS.map((d) => ({
        key: d.key,
        score: null,
        result: "incomplete" as const,
        whatMet: "",
        whatMissing: "",
        evidence: [],
        opportunityPresent: false,
      })),
      transcript: [{ turnIndex: 0, speaker: "physician", content: "Hola." }],
      knowledge: knowledgeFromFlags({ cards: 0 }),
      criticalErrors: [],
    });
    const v = presentRoleplayReport({
      ...report({ score: null, cards: 0 }),
      overallScore: null,
      scoreBreakdown: r.overall,
      dimensionScores: r.dimensionScores,
      feedback: r.feedback,
    });
    expect(v.assessment.evaluatedCount).toBe(0);
    expect(v.assessment.partialScore).toBeNull();
    expect(v.competencies.every((c) => c.status === "No evaluable" && c.score === null)).toBe(true);
  });

  it("formato anterior: muestra lo guardado sin convertir puntajes", () => {
    const legacy: ReportEvaluationInput = {
      ...report({ score: 3, cards: 3 }),
      overallScore: 11,
      scoreBreakdown: null,
      feedback: [],
      knowledgeAvailability: null,
      commercialOutcome: null,
      observableOutcome: "La médica aceptó revisar publicaciones.",
      dimensionScores: [
        {
          key: "patient_selection",
          label: "Selección de pacientes",
          weight: 0.2,
          score: 0.25,
          result: "partial",
          evidence: [],
          whatMet: "Delimitó la conversación.",
          whatMissing: "",
        },
      ],
    };
    const v = presentRoleplayReport(legacy);
    expect(v.assessment.legacy).toBe(true);
    expect(v.assessment.complete).toBe(false); // no se afirma "completa" sin desglose
    expect(v.assessment.definitiveScore).toBeNull();
    expect(v.assessment.recordedScore).toBe(11); // tal como quedó guardada
    expect(v.competencies[0]).toMatchObject({ status: "Parcial", score: null, legacyScore: 0.25 });
    expect(v.outcome.label).toBe("Resultado registrado por el evaluador");
    expect(v.outcome.note).toBe("La médica aceptó revisar publicaciones.");
    expect(v.strengths.map((s) => s.text)).toContain("Abrió con una pregunta clínica pertinente.");
  });
});
