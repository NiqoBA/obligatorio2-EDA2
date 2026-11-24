import { describe, expect, it } from "vitest";
import {
  applyPhysicianDelta,
  initialPhysicianState,
  visitSuccessHeuristic,
} from "@/modules/roleplay/physician-state";
import { evaluationProposalSchema, physicianTurnSchema } from "@/modules/roleplay/physician-actions";
import { overallFromDimensions, scoreToResult } from "@/modules/roleplay/rubric";
import { voiceNotAvailable } from "@/modules/roleplay/contracts";

describe("physician state · transiciones validadas", () => {
  it("inicializa con objeciones ocultas activas limitadas", () => {
    const s = initialPhysicianState({
      initialAttitude: "skeptical",
      hiddenObjections: ["a", "b", "c"],
      barriers: ["logística"],
    });
    expect(s.attitude).toBe("skeptical");
    expect(s.activeObjections).toEqual(["a", "b"]);
    expect(s.pendingBarriers).toEqual(["logística"]);
    expect(s.interest).toBeLessThan(0.4);
  });

  it("clampa deltas y no salta a receptivo sin confianza", () => {
    const base = initialPhysicianState({
      initialAttitude: "resistant",
      hiddenObjections: ["costo"],
      barriers: [],
    });
    const jumped = applyPhysicianDelta(
      base,
      {
        interestDelta: 5,
        trustDelta: 5,
        attitude: "receptive",
        resolveObjection: "costo",
      },
      { allowAttitudeChange: true },
    );
    expect(jumped.interest).toBeLessThanOrEqual(base.interest + 0.25);
    expect(jumped.attitude).not.toBe("receptive");
    expect(jumped.resolvedObjections).toContain("costo");
    expect(jumped.activeObjections).not.toContain("costo");
  });

  it("éxito no es solo persuasión/solicitud", () => {
    const clarified = visitSuccessHeuristic({
      interest: 0.4,
      trust: 0.4,
      comprehension: 0.7,
      activeObjections: [],
      resolvedObjections: ["x"],
      pendingBarriers: [],
      discoveredInfo: [],
      nextStepWillingness: 0.2,
      attitude: "neutral",
      notes: [],
    });
    expect(clarified.kind).toBe("clarified");

    const notIndicated = visitSuccessHeuristic({
      interest: 0.2,
      trust: 0.3,
      comprehension: 0.4,
      activeObjections: ["y"],
      resolvedObjections: [],
      pendingBarriers: [],
      discoveredInfo: ["no corresponde indicar la prueba en este perfil"],
      nextStepWillingness: 0.1,
      attitude: "skeptical",
      notes: [],
    });
    expect(notIndicated.kind).toBe("not_indicated");
  });
});

describe("rúbrica · INCOMPLETE ≠ 0 y sin renormalizar", () => {
  it("scoreToResult distingue null de cero", () => {
    expect(scoreToResult(null)).toBe("incomplete");
    expect(scoreToResult(0)).toBe("incorrect");
    expect(scoreToResult(3)).toBe("demonstrated");
  });

  it("overall no renormaliza incompletos a 100; definitiva null si falta mandatory", () => {
    const br = overallFromDimensions([
      { key: "a", weight: 0.2, score: 4, mandatory: true },
      { key: "b", weight: 0.2, score: null, mandatory: true },
    ]);
    expect(br.definitiveScore).toBeNull();
    expect(br.partialWeighted).toBe(20); // 0.2 * 4/4 * 100
    expect(br.comparable).toBe(false);
    expect(br.hasMandatoryIncomplete).toBe(true);

    const empty = overallFromDimensions([{ key: "a", weight: 1, score: null, mandatory: true }]);
    expect(empty.definitiveScore).toBeNull();
    expect(empty.partialWeighted).toBeNull();
  });

  it("fórmula sum(weight*score/4) con todas las dimensiones", () => {
    const br = overallFromDimensions([
      { key: "a", weight: 0.5, score: 4, mandatory: true },
      { key: "b", weight: 0.5, score: 2, mandatory: true },
    ]);
    // 0.5*1 + 0.5*0.5 = 0.75 → 75
    expect(br.definitiveScore).toBe(75);
    expect(br.comparable).toBe(true);
  });
});

describe("schemas estructurados", () => {
  it("physician turn exige stateDelta completo (strict OpenAI)", () => {
    const ok = physicianTurnSchema.parse({
      message: "¿Qué evidencia tiene?",
      stateDelta: {
        interestDelta: 0.05,
        trustDelta: -0.05,
        comprehensionDelta: 0.1,
        nextStepDelta: 0,
        resolveObjection: null,
        activateObjection: null,
        discoverInfo: null,
        resolveBarrier: null,
        attitude: null,
        note: null,
      },
      usedCardIds: [],
      learnedFromRepresentative: null,
      objectionUpdates: [],
      internalTag: null,
    });
    expect(ok.message.length).toBeGreaterThan(0);
  });

  it("evaluación permite score null y compliance independiente", () => {
    const ev = evaluationProposalSchema.parse({
      visitSummary: "Visita corta",
      observableOutcome: "Seguimiento",
      commercialOutcomeCode: "follow_up_agreed",
      dimensions: [
        {
          key: "operations_followup",
          score: null,
          result: "incomplete",
          criterionStatus: "not_observed",
          opportunityPresent: false,
          sourceAvailable: true,
          whatMet: "",
          whatMissing: "Sin oportunidad",
          evidence: [],
        },
      ],
      strengths: [],
      weaknesses: [],
      improvements: [],
      objectionsHandled: [],
      objectionsPending: ["duda"],
      criticalErrors: [],
      complianceGate: "pass",
      readinessProvisional: "needs_practice",
      coachRecommendations: [{ objectiveTitle: "Limitaciones", reason: "Reforzar" }],
      claimChecks: [],
      promotionalChecks: [],
    });
    expect(ev.dimensions[0]!.score).toBeNull();
    expect(ev.complianceGate).toBe("pass");
  });
});

describe("voz reservada", () => {
  it("contrato disponible=false y lanza si se invoca", async () => {
    expect(voiceNotAvailable.available).toBe(false);
    await expect(voiceNotAvailable.transcribe(new ArrayBuffer(0))).rejects.toThrow(/voz/);
  });
});
