import { TEST_PRODUCT_DETECTOR } from "../support/fact-detector";
import { describe, expect, it } from "vitest";
import {
  FINISH_STAGES,
  initialRoleplayUi,
  isBusy,
  roleplayUiReducer,
  stageStatus,
  type RoleplayUiAction,
  type RoleplayUiState,
} from "@/components/roleplay/roleplay-ui-state";
import {
  type ClaimCheck,
  type PromotionalCheck,
  knowledgeFromFlags,
  processEvaluation,
} from "@/modules/roleplay/evaluation-engine";
import {
  applyObjectionUpdates,
  ensureObjections,
  initObjections,
  legacyLists,
  objectionCounts,
} from "@/modules/roleplay/objections";
import { DEFAULT_RUBRIC_DIMENSIONS } from "@/modules/roleplay/rubric";

const SCI = "Duda de que aporte más que IHC/ISH ya disponibles";
const OPS = "Le preocupa la logística de toma de muestra";

describe("objeciones dinámicas", () => {
  const start = () => initObjections([SCI, OPS]);

  it("abordada pero pendiente de evidencia: prometer enviar evidencia NO resuelve una objeción científica", () => {
    const { tracks, changes } = applyObjectionUpdates(
      start(),
      [{ id: "o1", status: "resolved", needsEvidence: false, reason: "Dijo que mandará papers" }],
      { turn: 3, repText: "Le envío las publicaciones el viernes y lo revisamos." },
    );
    expect(tracks[0]).toMatchObject({ status: "partially_addressed", needsEvidence: true, scientific: true });
    expect(tracks[0]!.history[0]!.reason).toMatch(/promesa de envío no la resuelve/);
    expect(changes).toEqual([{ id: "o1", turn: 3, from: "pending", to: "partially_addressed", needsEvidence: true }]);
    expect(objectionCounts(tracks)).toMatchObject({ pending: 1, partiallyAddressed: 1, resolved: 0, needsEvidence: 1 });
  });

  it("verdaderamente resuelta: con contenido científico sustantivo en el turno", () => {
    const { tracks } = applyObjectionUpdates(
      start(),
      [{ id: "o1", status: "resolved", needsEvidence: false, reason: "Explicó la diferencia" }],
      {
        turn: 5,
        repText:
          "IHC e ISH definen si el tumor es HER2 positivo; HER2DX aporta información pronóstica y de probabilidad de respuesta dentro de ese grupo.",
        detector: TEST_PRODUCT_DETECTOR,
      },
    );
    expect(tracks[0]).toMatchObject({ status: "resolved", needsEvidence: false });
    expect(legacyLists(tracks)).toEqual({ activeObjections: [OPS], resolvedObjections: [SCI] });
  });

  it("una objeción no científica se resuelve sin exigir evidencia; ids desconocidos se ignoran", () => {
    const { tracks, changes } = applyObjectionUpdates(
      start(),
      [
        { id: "o2", status: "resolved", needsEvidence: false, reason: "Aclaró el proceso" },
        { id: "o9", status: "resolved", needsEvidence: false, reason: "inventado" },
      ],
      { turn: 2, repText: "Coordinamos la recolección con su equipo de patología." },
    );
    expect(tracks[1]!.status).toBe("resolved");
    expect(changes.map((c) => c.id)).toEqual(["o2"]);
  });

  it("reapertura: solo desde abordada/resuelta; 'reabierta' sobre pendiente no cambia nada", () => {
    let t = applyObjectionUpdates(start(), [{ id: "o2", status: "resolved", needsEvidence: false, reason: "ok" }], {
      turn: 1,
      repText: "Coordinamos la recolección.",
    }).tracks;
    const reopened = applyObjectionUpdates(t, [{ id: "o2", status: "reopened", needsEvidence: false, reason: "Contradijo el plazo" }], {
      turn: 3,
      repText: "En realidad no sé el plazo.",
    });
    expect(reopened.tracks[1]!.status).toBe("reopened");
    // Volver a "pendiente" desde resuelta también cuenta como reapertura.
    t = applyObjectionUpdates(t, [{ id: "o2", status: "pending", needsEvidence: false, reason: "volvió" }], { turn: 4, repText: "" }).tracks;
    expect(t[1]!.status).toBe("reopened");
    const noop = applyObjectionUpdates(start(), [{ id: "o1", status: "reopened", needsEvidence: false, reason: "x" }], {
      turn: 1,
      repText: "",
    });
    expect(noop.changes).toEqual([]);
    expect(noop.tracks[0]!.status).toBe("pending");
  });

  it("seguimiento entre varios turnos con historial completo", () => {
    let tracks = start();
    const steps: [number, string, Parameters<typeof applyObjectionUpdates>[1]][] = [
      [1, "Le comparto la ficha después.", [{ id: "o1", status: "partially_addressed", needsEvidence: true, reason: "Prometió ficha" }]],
      [3, "Gracias.", [{ id: "o1", status: "partially_addressed", needsEvidence: true, reason: "sin cambios" }]],
      [
        5,
        "HER2DX estima el riesgo de recaída y la probabilidad de respuesta patológica, información que IHC e ISH no aportan.",
        [{ id: "o1", status: "resolved", needsEvidence: false, reason: "Respondió con contenido" }],
      ],
      [7, "Bueno, quizás también reemplaza a IHC.", [{ id: "o1", status: "reopened", needsEvidence: true, reason: "Dicho contradictorio" }]],
    ];
    for (const [turn, repText, updates] of steps) tracks = applyObjectionUpdates(tracks, updates, { turn, repText, detector: TEST_PRODUCT_DETECTOR }).tracks;
    expect(tracks[0]!.history.map((h) => [h.turn, h.from, h.to])).toEqual([
      [1, "pending", "partially_addressed"],
      [5, "partially_addressed", "resolved"],
      [7, "resolved", "reopened"],
    ]);
    expect(objectionCounts(tracks)).toMatchObject({ reopened: 1, needsEvidence: 1 });
  });

  it("sesiones previas sin seguimiento se reconstruyen desde las listas existentes", () => {
    const tracks = ensureObjections({ activeObjections: [SCI], resolvedObjections: [OPS] });
    expect(tracks.map((t) => [t.id, t.status])).toEqual([
      ["o1", "pending"],
      ["o2", "resolved"],
    ]);
  });
});

describe("infracción científica y comercial simultánea", () => {
  const transcript = [
    { turnIndex: 0, speaker: "physician", content: "¿Qué evidencia hay en enfermedad residual?" },
    {
      turnIndex: 1,
      speaker: "representative",
      content: "Con HER2DX puede decidir con seguridad omitir T-DM1 en enfermedad residual.",
    },
  ];
  const statement = "Con HER2DX puede decidir con seguridad omitir T-DM1 en enfermedad residual.";
  const proposals = DEFAULT_RUBRIC_DIMENSIONS.map((d) => ({
    key: d.key,
    score: 3,
    result: "demonstrated" as const,
    whatMet: "ok",
    whatMissing: "",
    evidence: [],
    opportunityPresent: true,
    sourceAvailable: true,
  }));
  const contradicted: ClaimCheck = {
    turnIndex: 1,
    statement,
    dimensionKey: "evidence_limitations",
    verdict: "contradicted",
    evidenceRefs: ["E1"],
    reason: "La ficha dice que no está validado.",
  };
  const unauthorized: PromotionalCheck = { turnIndex: 1, statement, authorized: false, claimCode: null, reason: "Sin claim." };
  const run = (promo: PromotionalCheck[]) =>
    processEvaluation({
      dimensions: DEFAULT_RUBRIC_DIMENSIONS,
      proposals,
      transcript,
      knowledge: knowledgeFromFlags({ cards: 3 }),
      criticalErrors: [],
      claimChecks: [contradicted],
      promotionalChecks: promo,
      evidenceRefs: [{ ref: "E1", cardId: "c1", cardVersionId: "v1", title: "Enfermedad residual" }],
      approvedClaimCodes: [],
    });

  it("registra ambas infracciones (exactitud científica y cumplimiento) por separado", () => {
    const both = run([unauthorized]);
    expect(both.claimChecks).toEqual([expect.objectContaining({ verdict: "contradicted" })]);
    expect(both.promotionalChecks).toEqual([expect.objectContaining({ authorized: false })]);
    expect(both.criticalErrors).toEqual([expect.objectContaining({ key: "unapproved_claim", turnIndex: 1 })]);
    expect(both.complianceGate).toBe("fail");
    expect(both.readinessProvisional).toBe("not_ready"); // el bloqueo crítico se mantiene
  });

  it("no penaliza numéricamente dos veces: mismos puntajes y nota que con la infracción científica sola", () => {
    const scienceOnly = run([]);
    const both = run([unauthorized]);
    const scores = (r: typeof both) => Object.fromEntries(r.dimensionScores.map((d) => [d.key, d.score]));
    expect(scores(both)).toEqual(scores(scienceOnly));
    expect(both.overall.definitiveScore).toBe(scienceOnly.overall.definitiveScore);
    // Un único tope por la afirmación contradicha en su dimensión y uno en confianza.
    expect(scores(both).evidence_limitations).toBe(1);
    expect(scores(both).objections_trust).toBe(2);
    expect(scores(both).science_product).toBe(3); // la infracción comercial no toca la ciencia
  });
});

describe("estados de carga y errores de la UI del roleplay", () => {
  const apply = (actions: RoleplayUiAction[], s: RoleplayUiState = initialRoleplayUi) => actions.reduce(roleplayUiReducer, s);

  it("muestra el mensaje al instante, espera la respuesta y lo retira cuando llega la transcripción", () => {
    let s = apply([{ type: "send", text: "  Hola doctora  ", messageCount: 3 }]);
    expect(s.pending).toEqual({ text: "Hola doctora", baseCount: 3, status: "sending" });
    expect(isBusy(s)).toBe(true);
    s = apply([{ type: "send_ok" }, { type: "transcript", messageCount: 4 }], s);
    expect(s.pending?.status).toBe("awaiting_transcript"); // aún falta la respuesta de la médica
    s = apply([{ type: "transcript", messageCount: 5 }], s);
    expect(s.pending).toBeNull();
  });

  it("evita envíos duplicados y no permite finalizar mientras hay un mensaje en curso", () => {
    const s = apply([
      { type: "send", text: "uno", messageCount: 1 },
      { type: "send", text: "dos", messageCount: 1 },
      { type: "finish_start" },
    ]);
    expect(s.pending?.text).toBe("uno");
    expect(s.finish.status).toBe("idle");
  });

  it("si falla el envío devuelve el texto y muestra el error", () => {
    const s = apply([
      { type: "send", text: "Mi argumento", messageCount: 1 },
      { type: "send_failed", error: "Error de red." },
    ]);
    expect(s.pending).toBeNull();
    expect(s.sendError).toEqual({ message: "Error de red.", text: "Mi argumento" });
    expect(isBusy(s)).toBe(false);
    // Al finalizar, el error previo del envío ya no se muestra.
    expect(apply([{ type: "finish_start" }], s).sendError).toBeNull();
  });

  it("etapas reales del análisis, sin porcentajes; error recuperable", () => {
    let s = apply([{ type: "finish_start" }]);
    expect(FINISH_STAGES.map((st) => stageStatus(s, st.key))).toEqual(["current", "upcoming", "upcoming"]);
    s = apply([{ type: "finish_stage", stage: "evaluating", fragments: 10 }], s);
    expect(FINISH_STAGES.map((st) => stageStatus(s, st.key))).toEqual(["done", "current", "upcoming"]);
    expect(s.finish.fragments).toBe(10);
    expect(Object.values(s.finish).some((v) => typeof v === "number" && v > 0 && v <= 1)).toBe(false);
    const failed = apply([{ type: "finish_failed", error: "Se cortó la conexión." }], s);
    expect(failed.finish).toMatchObject({ status: "error", error: "Se cortó la conexión." });
    expect(isBusy(failed)).toBe(false); // se puede reintentar
    const done = apply([{ type: "finish_stage", stage: "generating_report" }, { type: "finish_done" }], s);
    expect(FINISH_STAGES.map((st) => stageStatus(done, st.key))).toEqual(["done", "done", "done"]);
  });
});

describe("regresión · no verificable ≠ incorrecta (visita real 45/100)", () => {
  // Misma forma que la visita auditada: la médica pide evidencia publicada; el representante
  // responde con contenido sustantivo y prudente (sin las palabras de "escalamiento"); el
  // evaluador verifica parte y declara no evaluable el resto, sin ninguna contradicción.
  const transcript = [
    { turnIndex: 0, speaker: "physician", content: "¿En qué pacientes se ha estudiado y qué evidencia publicada lo respalda?" },
    {
      turnIndex: 1,
      speaker: "representative",
      content:
        "HER2DX integra expresión génica con variables clínicas y ofrece un puntaje de riesgo y otro de pCR. Contamos con análisis en cohortes como DAPHNe y CompassHER2pCR.",
    },
  ];
  const s1 = "HER2DX integra expresión génica con variables clínicas y ofrece un puntaje de riesgo y otro de pCR.";
  const s2 = "Contamos con análisis en cohortes como DAPHNe y CompassHER2pCR.";
  const proposals = DEFAULT_RUBRIC_DIMENSIONS.map((d) =>
    d.key === "science_product" || d.key === "evidence_limitations"
      ? {
          key: d.key,
          score: null,
          result: "incomplete" as const,
          criterionStatus: "source_unavailable" as const,
          opportunityPresent: true,
          sourceAvailable: false,
          whatMet: "Lo verificado fue consistente.",
          whatMissing: "La cobertura es parcial; no demuestra que sea incorrecto.",
          evidence: [],
        }
      : { key: d.key, score: 3, result: "demonstrated" as const, whatMet: "ok", whatMissing: "", evidence: [], opportunityPresent: true },
  );
  const refs = [{ ref: "E1", cardId: "c1", cardVersionId: "v1", title: "Puntajes" }];
  const run = (checks: ClaimCheck[], critical: { key: string; turnIndex: number; excerpt: string; note: string }[] = []) =>
    processEvaluation({
      dimensions: DEFAULT_RUBRIC_DIMENSIONS,
      proposals,
      transcript,
      knowledge: knowledgeFromFlags({ cards: 3 }),
      criticalErrors: critical,
      claimChecks: checks,
      promotionalChecks: [],
      evidenceRefs: refs,
      approvedClaimCodes: [],
    });

  it("respaldada + no verificable → no evaluable (nunca 0/4 'incorrecta'); nota no definitiva", () => {
    const r = run([
      { turnIndex: 1, statement: s1, dimensionKey: "science_product", verdict: "supported", evidenceRefs: ["E1"], reason: "ok" },
      { turnIndex: 1, statement: s2, dimensionKey: "evidence_limitations", verdict: "not_verifiable", evidenceRefs: [], reason: "sin fragmento" },
    ]);
    for (const key of ["science_product", "evidence_limitations"]) {
      const d = r.dimensionScores.find((x) => x.key === key)!;
      expect(d.score).toBeNull();
      expect(d.criterionStatus).toBe("source_unavailable");
    }
    expect(r.dimensionScores.find((x) => x.key === "science_product")!.incompleteReason).toMatch(/no demuestra que sea incorrecto/);
    expect(r.overall.definitiveScore).toBeNull();
    expect(r.overall.comparable).toBe(false);
  });

  it("una contradicción demostrable sigue siendo incorrecta y puede ser error crítico", () => {
    const r = run(
      [{ turnIndex: 1, statement: s1, dimensionKey: "science_product", verdict: "contradicted", evidenceRefs: ["E1"], reason: "La ficha lo contradice" }],
      [{ key: "invented_evidence", turnIndex: 1, excerpt: s2, note: "Inventó un estudio" }],
    );
    const sci = r.dimensionScores.find((x) => x.key === "science_product")!;
    expect(sci.criterionStatus).toBe("incorrect");
    expect(sci.score).toBeLessThanOrEqual(1);
    expect(r.complianceGate).toBe("fail");
  });

  it("eludir la pregunta científica (sin afirmaciones) sigue siendo incorrecta", () => {
    const r = processEvaluation({
      dimensions: DEFAULT_RUBRIC_DIMENSIONS,
      proposals: proposals.map((p) => ({ ...p, criterionStatus: null, sourceAvailable: true })),
      transcript: [transcript[0]!, { turnIndex: 1, speaker: "representative", content: "Mejor hablemos de logística." }],
      knowledge: knowledgeFromFlags({ cards: 3 }),
      criticalErrors: [],
    });
    expect(r.dimensionScores.find((x) => x.key === "science_product")!).toMatchObject({ score: 0, criterionStatus: "incorrect" });
  });
});
