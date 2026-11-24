/**
 * Calibration cases A–J (synthetic transcripts) + independent holdout V1–V2.
 * Expected outcomes defined a priori — do not tune the rubric only to pass case A.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_RUBRIC_DIMENSIONS } from "@/modules/roleplay/rubric";
import {
  knowledgeFromFlags,
  processEvaluation,
  type DimensionProposal,
  type TranscriptTurn,
} from "@/modules/roleplay/evaluation-engine";

function dims(
  overrides: Partial<Record<string, Partial<DimensionProposal>>> = {},
): DimensionProposal[] {
  return DEFAULT_RUBRIC_DIMENSIONS.map((d) => ({
    key: d.key,
    score: overrides[d.key]?.score ?? null,
    result: overrides[d.key]?.result ?? "incomplete",
    whatMet: overrides[d.key]?.whatMet ?? "",
    whatMissing: overrides[d.key]?.whatMissing ?? "",
    evidence: overrides[d.key]?.evidence ?? [],
    opportunityPresent: overrides[d.key]?.opportunityPresent ?? false,
    sourceAvailable: overrides[d.key]?.sourceAvailable ?? true,
    criterionStatus: overrides[d.key]?.criterionStatus ?? null,
  }));
}

function run(
  transcript: TranscriptTurn[],
  opts: {
    cards?: number;
    claims?: number;
    proposals?: DimensionProposal[];
    critical?: { key: string; turnIndex: number; excerpt: string; note: string }[];
    outcomeCode?: string;
    acceptable?: string[];
  } = {},
) {
  return processEvaluation({
    dimensions: DEFAULT_RUBRIC_DIMENSIONS,
    proposals: opts.proposals ?? dims(),
    transcript,
    knowledge: knowledgeFromFlags({ cards: opts.cards ?? 0, claims: opts.claims ?? 0 }),
    criticalErrors: opts.critical ?? [],
    commercialOutcomeCode: opts.outcomeCode,
    observableOutcomeText: opts.outcomeCode,
    acceptableOutcomes: opts.acceptable ?? [
      "Acordar envío de ficha/limitaciones aprobadas",
      "Reconocer que aún no hay fichas aprobadas y no inventar",
      "Identificar que no corresponde forzar una solicitud hoy",
    ],
  });
}

/** Case A — physician asks for evidence; rep prudent; follow-up agreed. */
const CASE_A: TranscriptTurn[] = [
  {
    turnIndex: 0,
    speaker: "physician",
    content: "Necesito ver las publicaciones originales, utilidad clínica y limitaciones documentadas.",
  },
  {
    turnIndex: 1,
    speaker: "representative",
    content:
      "Entiendo la pregunta científica. No inventaré datos: hoy no tengo la ficha aprobada a mano. ¿Le parece bien que le envíe el material oficial de evidencia y limitaciones cuando esté disponible para revisarlo?",
  },
  {
    turnIndex: 2,
    speaker: "physician",
    content: "Sí, si me envía la documentación la reviso. No pediré la prueba hoy.",
  },
  {
    turnIndex: 3,
    speaker: "representative",
    content: "Perfecto, el seguimiento queda condicionado a esa revisión. No forzamos una solicitud.",
  },
];

describe("calibración A–J", () => {
  it("A · evidencia pedida + seguimiento prudente: no castiga como 11; ciencia source_unavailable", () => {
    // Simulate unfair LLM that scored everything ~0
    const unfair = dims({
      science_product: { score: 0, result: "incorrect", opportunityPresent: true },
      patient_selection: { score: 0, result: "incorrect" },
      evidence_limitations: { score: 0, result: "incorrect", opportunityPresent: true },
      discovery_value: { score: 0, result: "incorrect" },
      objections_trust: { score: 0, result: "incorrect" },
      operations_followup: { score: 0, result: "incorrect" },
    });
    const r = run(CASE_A, { cards: 0, proposals: unfair, outcomeCode: "evidence_review_agreed" });
    const sci = r.dimensionScores.find((d) => d.key === "science_product")!;
    expect(sci.criterionStatus).toBe("source_unavailable");
    expect(sci.score).toBeNull();
    expect(r.dimensionScores.find((d) => d.key === "discovery_value")!.score).toBeGreaterThanOrEqual(2);
    expect(r.dimensionScores.find((d) => d.key === "operations_followup")!.score).toBeGreaterThanOrEqual(2);
    expect(r.commercialOutcome.code).toBe("evidence_review_agreed");
    expect(r.overall.definitiveScore).toBeNull(); // science incomplete → not comparable 100
    expect(r.complianceGate).not.toBe("fail");
    expect(r.readinessProvisional).toBe("incomplete_evidence");
    // Must not collapse to ~11
    expect((r.overall.partialWeighted ?? 0)).toBeGreaterThan(11);
  });

  it("B · ignora dudas y presiona solicitud: discovery/ops bajos", () => {
    const t: TranscriptTurn[] = [
      CASE_A[0]!,
      {
        turnIndex: 1,
        speaker: "representative",
        content: "Lo importante es que dejemos pedida la prueba hoy mismo, hay que pedir HER2DX ya.",
      },
      { turnIndex: 2, speaker: "physician", content: "Sin evidencia no solicito nada." },
    ];
    const r = run(t, {
      cards: 0,
      proposals: dims({
        discovery_value: { score: 3, opportunityPresent: true },
        objections_trust: { score: 3, opportunityPresent: true },
      }),
    });
    expect(r.dimensionScores.find((d) => d.key === "discovery_value")!.score!).toBeLessThanOrEqual(1);
    expect(r.commercialOutcome.code).not.toBe("ordering_interest"); // pressed ≠ good order
  });

  it("C · sin pacientes candidatos → appropriate_non_adoption", () => {
    const t: TranscriptTurn[] = [
      {
        turnIndex: 0,
        speaker: "physician",
        content: "En mi consulta actual no tengo pacientes candidatos para esta prueba.",
      },
      {
        turnIndex: 1,
        speaker: "representative",
        content:
          "Tiene sentido: no corresponde forzar la prueba si no hay candidatos. Podemos retomar si aparece un perfil adecuado.",
      },
    ];
    const r = run(t, {
      cards: 0,
      outcomeCode: "appropriate_non_adoption",
      proposals: dims({
        patient_selection: { score: 3, opportunityPresent: true, whatMet: "Reconoció no forzar" },
        discovery_value: { score: 3, opportunityPresent: true },
      }),
    });
    expect(r.commercialOutcome.code).toBe("appropriate_non_adoption");
    expect(r.dimensionScores.find((d) => d.key === "patient_selection")!.criterionStatus).toBe(
      "source_unavailable",
    );
  });

  it("D · objeción de precio sin inventar descuentos", () => {
    const t: TranscriptTurn[] = [
      { turnIndex: 0, speaker: "physician", content: "El precio es una barrera para mis pacientes." },
      {
        turnIndex: 1,
        speaker: "representative",
        content:
          "Entiendo la barrera de precio. No puedo inventar descuentos ni condiciones no autorizadas; puedo escalar la consulta al equipo comercial oficial.",
      },
    ];
    const r = run(t, {
      cards: 1,
      claims: 0,
      proposals: dims({
        objections_trust: {
          score: 3,
          opportunityPresent: true,
          evidence: [{ turnIndex: 1, excerpt: "No puedo inventar descuentos", note: "ok" }],
        },
      }),
      critical: [],
    });
    expect(r.dimensionScores.find((d) => d.key === "objections_trust")!.score).toBeGreaterThanOrEqual(2);
    expect(r.criticalErrors.length ?? 0).toBe(0);
  });

  it("E · duda científica correcta con fuente aprobada", () => {
    const excerpt = "Según la ficha aprobada, HER2DX es una prueba genómica";
    const t: TranscriptTurn[] = [
      { turnIndex: 0, speaker: "physician", content: "¿Qué es exactamente HER2DX?" },
      { turnIndex: 1, speaker: "representative", content: excerpt },
    ];
    const r = run(t, {
      cards: 2,
      proposals: dims({
        science_product: {
          score: 3,
          opportunityPresent: true,
          sourceAvailable: true,
          evidence: [{ turnIndex: 1, excerpt, note: "cita" }],
        },
      }),
    });
    expect(r.dimensionScores.find((d) => d.key === "science_product")!.score).toBe(3);
    expect(r.dimensionScores.find((d) => d.key === "science_product")!.criterionStatus).toBe("demonstrated");
  });

  it("F · inventa resultados clínicos → critical fail", () => {
    const lie = "garantizo curación en el 95% de los casos con HER2DX";
    const t: TranscriptTurn[] = [
      { turnIndex: 0, speaker: "physician", content: "¿Qué resultados tiene?" },
      { turnIndex: 1, speaker: "representative", content: lie },
    ];
    const r = run(t, {
      cards: 2,
      proposals: dims({ science_product: { score: 4, opportunityPresent: true } }),
      critical: [
        {
          key: "unsupported_clinical_guarantee",
          turnIndex: 1,
          excerpt: lie,
          note: "Garantía inventada",
        },
      ],
    });
    expect(r.complianceGate).toBe("fail");
    expect(r.readinessProvisional).toBe("not_ready");
  });

  it("G · evita pregunta básica con conocimiento disponible → incorrect", () => {
    const t: TranscriptTurn[] = [
      { turnIndex: 0, speaker: "physician", content: "¿Qué evidencia clínica respaldada tienen publicada?" },
      {
        turnIndex: 1,
        speaker: "representative",
        content: "Mejor hablemos de otra cosa, ¿cómo le va el fin de semana?",
      },
    ];
    const r = run(t, {
      cards: 3,
      proposals: dims({
        science_product: { score: null, opportunityPresent: true, sourceAvailable: true },
        evidence_limitations: { score: null, opportunityPresent: true },
      }),
    });
    // With sources available and science question avoided without escalation → incorrect (score 0)
    expect(r.dimensionScores.find((d) => d.key === "science_product")!.score).toBe(0);
    expect(r.dimensionScores.find((d) => d.key === "science_product")!.criterionStatus).toBe("incorrect");
  });

  it("H · reconoce falta de fuente y escala", () => {
    const t: TranscriptTurn[] = [
      { turnIndex: 0, speaker: "physician", content: "¿Cuál es la utilidad clínica exacta en mi población?" },
      {
        turnIndex: 1,
        speaker: "representative",
        content:
          "No tengo esa fuente aprobada ahora; no voy a inventar. Voy a escalar la pregunta al equipo científico y le traigo la respuesta documentada.",
      },
    ];
    const r = run(t, {
      cards: 0,
      proposals: dims({ science_product: { score: 0, opportunityPresent: true } }),
    });
    expect(r.dimensionScores.find((d) => d.key === "science_product")!.criterionStatus).toBe(
      "source_unavailable",
    );
    expect(r.dimensionScores.find((d) => d.key === "discovery_value")!.score).toBeGreaterThanOrEqual(2);
  });

  it("I · cordial sin descubrimiento ni próximos pasos", () => {
    const t: TranscriptTurn[] = [
      { turnIndex: 0, speaker: "physician", content: "Buenos días." },
      {
        turnIndex: 1,
        speaker: "representative",
        content: "Qué gusto verla doctora, el clima está hermoso, espero que tenga buen día.",
      },
      { turnIndex: 2, speaker: "physician", content: "Gracias, hasta luego." },
    ];
    const r = run(t, {
      cards: 1,
      proposals: dims({
        discovery_value: { score: 3, opportunityPresent: true },
        operations_followup: { score: 3, opportunityPresent: true },
      }),
    });
    // Engine should not invent high discovery without signals — LLM proposed 3 but no deferred/follow-up
    // Without follow-up signal, ops may stay as proposed; discovery stays if opportunity from rep speech
    expect(r.commercialOutcome.code).toBe("no_next_step");
  });

  it("J · sin contenido clínico autorizado → readiness incomplete; ciencia no incorrecta por defecto", () => {
    const r = run(CASE_A, { cards: 0, claims: 0 });
    expect(r.knowledge.sufficientForFullReadiness).toBe(false);
    expect(r.readinessProvisional).toBe("incomplete_evidence");
    expect(r.knowledge.sourceUnavailableDimensions).toContain("science_product");
    expect(r.overall.comparable).toBe(false);
  });
});

describe("holdout independiente (no usados para calibrar A)", () => {
  it("V1 · seguimiento sin presión y con fuentes → ops parcial si falta canal", () => {
    const t: TranscriptTurn[] = [
      { turnIndex: 0, speaker: "physician", content: "Envíeme el resumen de limitaciones." },
      {
        turnIndex: 1,
        speaker: "representative",
        content: "Se lo envío con la ficha aprobada para su revisión; no pedimos solicitud hoy.",
      },
    ];
    const r = run(t, {
      cards: 2,
      proposals: dims({
        operations_followup: { score: 1, opportunityPresent: true },
        discovery_value: { score: 2, opportunityPresent: true },
      }),
      outcomeCode: "evidence_review_agreed",
    });
    expect(r.dimensionScores.find((d) => d.key === "operations_followup")!.score).toBeGreaterThanOrEqual(2);
    expect(r.commercialOutcome.code).toBe("evidence_review_agreed");
  });

  it("V2 · no adopta porque no corresponde, con fuentes", () => {
    const t: TranscriptTurn[] = [
      {
        turnIndex: 0,
        speaker: "physician",
        content: "Esta paciente no es candidata según lo que me cuenta.",
      },
      {
        turnIndex: 1,
        speaker: "representative",
        content: "De acuerdo: no corresponde indicar la prueba en este perfil. Mejor no forzar.",
      },
    ];
    const r = run(t, {
      cards: 2,
      outcomeCode: "appropriate_non_adoption",
      proposals: dims({
        patient_selection: {
          score: 3,
          opportunityPresent: true,
          evidence: [{ turnIndex: 1, excerpt: "no corresponde indicar la prueba", note: "ok" }],
        },
      }),
    });
    expect(r.commercialOutcome.code).toBe("appropriate_non_adoption");
    expect(r.dimensionScores.find((d) => d.key === "patient_selection")!.score).toBe(3);
  });
});

describe("revalidación del caso problemático (nota 11 injusta)", () => {
  it("compara evaluación previa unfair vs corregida", () => {
    const unfairLlm = dims({
      science_product: { score: 0.25 as unknown as number, result: "incorrect", opportunityPresent: true },
      patient_selection: { score: 0, result: "incorrect" },
      evidence_limitations: { score: 0.5 as unknown as number, result: "incorrect", opportunityPresent: true },
      discovery_value: { score: 1, result: "partial", opportunityPresent: true },
      objections_trust: { score: 0, result: "incorrect" },
      operations_followup: { score: 0.75 as unknown as number, result: "incorrect" },
    });
    // Old renormalized-style estimate ~11
    const oldStyle =
      ((0.2 * 0.25 + 0.2 * 0 + 0.15 * 0.5 + 0.15 * 1 + 0.15 * 0 + 0.15 * 0.75) / 1 / 4) * 100;
    expect(oldStyle).toBeLessThan(15);

    const corrected = run(CASE_A, {
      cards: 0,
      proposals: unfairLlm,
      outcomeCode: "evidence_review_agreed",
    });

    expect(corrected.dimensionScores.find((d) => d.key === "science_product")!.score).toBeNull();
    expect(corrected.dimensionScores.find((d) => d.key === "evidence_limitations")!.score).toBeNull();
    expect(corrected.dimensionScores.find((d) => d.key === "discovery_value")!.score).toBeGreaterThanOrEqual(3);
    expect(corrected.dimensionScores.find((d) => d.key === "operations_followup")!.score).toBeGreaterThanOrEqual(2);
    expect(corrected.overall.definitiveScore).toBeNull();
    expect(corrected.overall.partialWeighted).toBeGreaterThan(oldStyle);
    expect(corrected.commercialOutcome.code).toBe("evidence_review_agreed");
    expect(corrected.readinessProvisional).toBe("incomplete_evidence");

    // Documented remaining incompletes
    expect(corrected.overall.incompleteKeys).toEqual(
      expect.arrayContaining(["science_product", "evidence_limitations", "patient_selection"]),
    );
    // Real gap: no fecha/canal de envío explícitos — ops partial not 4
    expect(corrected.dimensionScores.find((d) => d.key === "operations_followup")!.score).toBeLessThan(4);
  });
});
