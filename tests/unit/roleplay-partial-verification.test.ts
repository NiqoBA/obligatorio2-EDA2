import { describe, expect, it } from "vitest";
import {
  type ProposedClaimCheck,
  knowledgeFromFlags,
  processEvaluation,
  statementVerdict,
} from "@/modules/roleplay/evaluation-engine";
import { applyObjectionUpdates, classifyObjection, ensureObjections, initObjections } from "@/modules/roleplay/objections";
import { presentRoleplayReport } from "@/modules/roleplay/report-presenter";
import { DEFAULT_RUBRIC_DIMENSIONS } from "@/modules/roleplay/rubric";

const S1 = "HER2DX integra expresión génica con variables clínicas y se evaluó en la cohorte CompassHER2pCR.";
const S2 = "HER2DX permite omitir T-DM1 con seguridad y distingue riesgo de pCR.";
const COMMIT = "Me gustaría facilitarle las publicaciones originales con sus poblaciones, diseños y limitaciones.";
const transcript = [
  { turnIndex: 0, speaker: "physician", content: "¿Qué evidencia publicada respalda la prueba?" },
  { turnIndex: 1, speaker: "representative", content: `${S1} ${S2} ${COMMIT}` },
  { turnIndex: 2, speaker: "physician", content: "Entiendo." },
  { turnIndex: 3, speaker: "representative", content: "Repito: HER2DX permite omitir T-DM1 con seguridad y distingue riesgo de pCR." },
];
const refs = ["E1", "E2", "E3"].map((ref, i) => ({ ref, cardId: `c${i}`, cardVersionId: `v${i}`, title: `Ficha ${ref}` }));

function proposals(scores: Record<string, number | null>) {
  return DEFAULT_RUBRIC_DIMENSIONS.map((d) => {
    const score = d.key in scores ? scores[d.key]! : 3;
    return {
      key: d.key,
      score,
      result: score == null ? ("incomplete" as const) : score >= 3 ? ("demonstrated" as const) : ("partial" as const),
      criterionStatus: score == null ? ("source_unavailable" as const) : null,
      opportunityPresent: true,
      sourceAvailable: score != null,
      whatMet: "ok",
      whatMissing: "",
      evidence: [],
    };
  });
}

function run(checks: ProposedClaimCheck[], scores: Record<string, number | null> = {}) {
  return processEvaluation({
    dimensions: DEFAULT_RUBRIC_DIMENSIONS,
    proposals: proposals(scores),
    transcript,
    knowledge: knowledgeFromFlags({ cards: 3 }),
    criticalErrors: [],
    claimChecks: checks,
    promotionalChecks: [],
    evidenceRefs: refs,
    approvedClaimCodes: [],
  });
}

const partial: ProposedClaimCheck = {
  turnIndex: 1,
  statement: S1,
  dimensionKey: "science_product",
  reason: "compuesta",
  propositions: [
    { text: "Integra expresión génica con variables clínicas", verdict: "supported", evidenceRefs: ["E1"], reason: "E1" },
    { text: "Se evaluó en CompassHER2pCR", verdict: "not_verifiable", evidenceRefs: [], reason: "sin fragmento" },
  ],
};
const mixed: ProposedClaimCheck = {
  turnIndex: 1,
  statement: S2,
  dimensionKey: "evidence_limitations",
  reason: "compuesta",
  propositions: [
    { text: "Permite omitir T-DM1 con seguridad", verdict: "contradicted", evidenceRefs: ["E2"], reason: "E2 dice que no está validado" },
    { text: "Distingue riesgo de pCR", verdict: "supported", evidenceRefs: ["E3"], reason: "E3" },
  ],
};

describe("verificación científica por proposiciones", () => {
  it("veredicto de la afirmación derivado de sus proposiciones", () => {
    expect(statementVerdict([{ verdict: "supported" }, { verdict: "supported" }])).toBe("supported");
    expect(statementVerdict([{ verdict: "supported" }, { verdict: "not_verifiable" }])).toBe("partially_supported");
    expect(statementVerdict([{ verdict: "supported" }, { verdict: "contradicted" }])).toBe("contradicted");
    expect(statementVerdict([{ verdict: "not_verifiable" }])).toBe("not_verifiable");
  });

  it("compuesta con respaldo parcial: 'parcialmente respaldada', nunca 'respaldada' completa; conserva turno y fuentes", () => {
    const r = run([partial]);
    const c = r.claimChecks[0]!;
    expect(c.verdict).toBe("partially_supported");
    expect(c.turnIndex).toBe(1);
    expect(c.evidenceRefs).toEqual(["E1"]);
    expect(c.propositions!.map((p) => [p.verdict, p.evidenceRefs])).toEqual([
      ["supported", ["E1"]],
      ["not_verifiable", []],
    ]);
    // Agregación: lo parcial no se convierte en 0 ni en 4.
    expect(r.dimensionScores.find((d) => d.key === "science_product")!.score).toBe(3);
    expect(run([partial], { science_product: 4 }).dimensionScores.find((d) => d.key === "science_product")!.score).toBe(3);
    expect(run([partial], { science_product: 2 }).dimensionScores.find((d) => d.key === "science_product")!.score).toBe(2);
  });

  it("parte respaldada y parte contradicha: la contradicción se registra y la competencia es incorrecta", () => {
    const r = run([mixed]);
    const c = r.claimChecks[0]!;
    expect(c.verdict).toBe("contradicted");
    expect(c.propositions!.find((p) => p.verdict === "contradicted")!.evidenceRefs).toEqual(["E2"]);
    const d = r.dimensionScores.find((x) => x.key === "evidence_limitations")!;
    expect(d.criterionStatus).toBe("incorrect");
    expect(d.score).toBeLessThanOrEqual(1);
    expect(r.feedback.filter((f) => f.kind === "gap" && f.text.includes("omitir T-DM1"))).toHaveLength(1);
  });

  it("una proposición contradicha repetida no cuenta como errores independientes", () => {
    const repeated: ProposedClaimCheck = { ...mixed, turnIndex: 3, statement: "Repito: HER2DX permite omitir T-DM1 con seguridad y distingue riesgo de pCR." };
    const r = run([mixed, repeated]);
    expect(r.claimChecks[1]!.propositions!.every((p) => p.duplicateOf === 0)).toBe(true);
    expect(r.feedback.filter((f) => f.kind === "gap" && f.text.includes("omitir T-DM1"))).toHaveLength(1);
    expect(r.dimensionScores.find((d) => d.key === "evidence_limitations")!.score).toBe(
      run([mixed]).dimensionScores.find((d) => d.key === "evidence_limitations")!.score,
    );
  });

  it("ausencia de evidencia: no verificable y referencias inventadas no verifican", () => {
    const r = run([
      {
        turnIndex: 1,
        statement: S1,
        dimensionKey: "science_product",
        reason: "x",
        propositions: [{ text: "Integra variables clínicas", verdict: "supported", evidenceRefs: ["E99"], reason: "inventada" }],
      },
    ]);
    expect(r.claimChecks[0]!.verdict).toBe("not_verifiable");
    expect(r.claimChecks[0]!.propositions![0]!.reason).toMatch(/no verificable/);
  });

  it("los compromisos de envío o coordinación no se clasifican como afirmaciones científicas", () => {
    const r = run([
      { turnIndex: 1, statement: COMMIT, dimensionKey: "evidence_limitations", reason: "compromiso", propositions: [{ text: COMMIT, verdict: "not_verifiable", evidenceRefs: [], reason: "" }] },
      partial,
    ]);
    expect(r.claimChecks.map((c) => c.statement)).toEqual([S1]);
    expect(r.excludedChecks).toEqual([expect.objectContaining({ statement: COMMIT })]);
  });

  it("compatibilidad: verificaciones históricas de un solo veredicto se muestran igual", () => {
    const view = presentRoleplayReport({
      overallScore: null,
      scoreBreakdown: null,
      dimensionScores: [],
      strengths: [],
      weaknesses: [],
      feedback: [],
      knowledgeAvailability: null,
      commercialOutcome: null,
      objectionsHandled: [],
      objectionsPending: [],
      criticalErrors: [],
      complianceGate: "pass",
      readinessProvisional: "needs_practice",
      visitSummary: null,
      observableOutcome: null,
      coachRecommendations: [],
      verification: {
        fragments: [{ ref: "E1", cardId: "c1", title: "Ficha", excerpt: "", linkedToScenario: false, provenance: [] }],
        claimChecks: [{ turnIndex: 1, statement: S1, dimensionKey: "science_product", verdict: "supported", evidenceRefs: ["E1"], reason: "ok" }],
        promotionalChecks: [],
      },
    });
    expect(view.technical.scientificChecks[0]).toMatchObject({ verdict: "Respaldada por el material aprobado", propositions: [] });
  });
});

describe("clasificación contextual de objeciones", () => {
  it("depende del significado completo, no de una palabra aislada", () => {
    expect(classifyObjection("Teme malinterpretación del informe por el equipo")).toBe("communication");
    expect(classifyObjection("Duda de que aporte más que IHC/ISH ya disponibles")).toBe("scientific");
    expect(classifyObjection("Cómo interpretar los resultados de los estudios publicados en su población")).toBe("scientific");
    expect(classifyObjection("Le preocupa la logística de la toma de muestra")).toBe("operational");
    expect(classifyObjection("No sabe si la aseguradora cubre el costo")).toBe("economic");
  });

  it("una preocupación de comunicación puede requerir un ejemplo aprobado: la promesa no la resuelve", () => {
    const tracks = initObjections(["Teme malinterpretación del informe por el equipo"]);
    expect(tracks[0]).toMatchObject({ kind: "communication", scientific: false });
    const promised = applyObjectionUpdates(tracks, [{ id: "o1", status: "resolved", needsEvidence: true, reason: "pidió informe ejemplo" }], {
      turn: 3,
      repText: "Le comparto un informe de ejemplo aprobado después.",
    });
    expect(promised.tracks[0]).toMatchObject({ status: "partially_addressed", needsEvidence: true });
    const explained = applyObjectionUpdates(tracks, [{ id: "o1", status: "resolved", needsEvidence: false, reason: "explicó cómo leerlo" }], {
      turn: 3,
      repText: "Cada puntaje se lee por separado y el informe indica qué decisiones no respalda.",
    });
    expect(explained.tracks[0]!.status).toBe("resolved"); // no exige evidencia científica
  });

  it("las objeciones históricas conservan su clasificación guardada", () => {
    const stored = [{ id: "o2", text: "Teme malinterpretación del informe por el equipo", scientific: true, status: "partially_addressed" as const, needsEvidence: false, history: [] }];
    expect(ensureObjections({ objections: stored, activeObjections: [], resolvedObjections: [] })).toBe(stored);
  });
});

describe("hallazgos de la reevaluación real (regresión)", () => {
  it("una frase científica corta no es un compromiso de seguimiento", async () => {
    const { isCommitmentOnly } = await import("@/modules/roleplay/objections");
    expect(isCommitmentOnly("No son intercambiables.")).toBe(false);
    expect(isCommitmentOnly(COMMIT)).toBe(true);
    expect(isCommitmentOnly("¿Le parece si coordinamos 10 minutos la próxima semana?")).toBe(true);
    const r = run([
      { turnIndex: 1, statement: "HER2DX permite omitir T-DM1 con seguridad", dimensionKey: "science_product", reason: "x", propositions: [{ text: "x", verdict: "supported", evidenceRefs: ["E1"], reason: "" }] },
    ]);
    expect(r.excludedChecks).toEqual([]);
  });

  it("nombres de estudios y acrónimos se buscan por separado; clausulas de afirmaciones largas", async () => {
    const { entityPatterns, clausesOf } = await import("@/modules/roleplay/science-evidence");
    // The product's names and ubiquitous acronyms come from its data (here: as productEntityIgnore returns them).
    const ignore = ["HER2DX", "her2dx", "SouthGenetics", "HER2", "pCR"];
    expect(entityPatterns("análisis en cohortes como DAPHNe y CompassHER2pCR", ignore)).toEqual(["%DAPHNe%", "%Compass%HER%2%p%CR%"]);
    expect(entityPatterns("no reemplaza IHC ni ISH en HER2DX", ignore)).toEqual(["%IHC%", "%ISH%"]);
    // Any industry: plan names are sources; the product name is not.
    expect(entityPatterns("el plan Gold-2 de Seguro Viajero cubre SAT", ["Seguro Viajero", "SAT"])).toEqual(["%Gold%2%"]);
    const clauses = clausesOf(
      "Integra información de expresión génica del tumor con variables clínicas y ofrece resultados diferenciados, entre ellos un puntaje pronóstico de riesgo de recaída y otro relacionado con la pCR.",
    );
    expect(clauses[0]).toBe("Integra información de expresión génica del tumor con variables clínicas");
    expect(clausesOf("Frase corta sin cláusulas.")).toEqual([]);
  });
});
