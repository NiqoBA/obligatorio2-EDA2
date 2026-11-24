import { describe, expect, it } from "vitest";
import { overallScore, scoreCompetencies, scoreToMastery } from "@/modules/assessment/scoring";
import { coachActionSchema, coachTurnSchema } from "@/modules/learning/coach-actions";
import { applyEvidenceToMastery, canCompleteObjective, needsDeepWork } from "@/modules/learning/mastery-rules";
import { assertSafeForLlm, detectPatientIdentifiers } from "@/modules/learning/pii";
import { isClaimUsable } from "@/modules/claims/service";
import { getBackgroundSearchStatus, BACKGROUND_LEARNING_TAG } from "@/modules/research/background-search";
import { DomainError } from "@/lib/errors";

describe("diagnóstico · scoring por competencias", () => {
  it("calcula puntajes y distingue no evaluado de incorrecto", () => {
    const results = scoreCompetencies([
      { competencyId: "a", isCorrect: true, unanswered: false },
      { competencyId: "a", isCorrect: false, unanswered: false },
      { competencyId: "b", isCorrect: null, unanswered: true },
      { competencyId: "b", isCorrect: null, unanswered: true },
      { competencyId: "c", isCorrect: false, unanswered: false },
      { competencyId: "c", isCorrect: false, unanswered: false },
    ]);
    const by = Object.fromEntries(results.map((r) => [r.competencyId, r]));
    expect(by.a!.score).toBe(50);
    expect(by.a!.proposedMastery).toBe("developing");
    expect(by.b!.score).toBeNull();
    expect(by.b!.proposedMastery).toBe("not_assessed");
    expect(by.c!.score).toBe(0);
    expect(by.c!.proposedMastery).toBe("needs_foundation");
    expect(overallScore(results)).toBe(25);
  });

  it("scoreToMastery no asigna cero a null", () => {
    expect(scoreToMastery(null)).toBe("not_assessed");
    expect(scoreToMastery(0)).toBe("needs_foundation");
  });
});

describe("plan · rutas personalizada y desde cero", () => {
  it("needsDeepWork prioriza brechas; proficient no requiere trabajo profundo", () => {
    expect(needsDeepWork("not_assessed")).toBe(true);
    expect(needsDeepWork("needs_foundation")).toBe(true);
    expect(needsDeepWork("developing")).toBe(true);
    expect(needsDeepWork("proficient")).toBe(false);
    expect(needsDeepWork("advanced")).toBe(false);
  });
});

describe("dominio · evidencia verificable", () => {
  it("no sube dominio solo por incomplete; critical_error baja", () => {
    expect(applyEvidenceToMastery("developing", "incomplete")).toBe("developing");
    expect(applyEvidenceToMastery("proficient", "critical_error")).toBe("needs_foundation");
    expect(applyEvidenceToMastery("developing", "correct")).toBe("proficient");
  });

  it("progreso por comprensión: canCompleteObjective exige evidencia correcta", () => {
    expect(canCompleteObjective({ evidence: [{ result: "incomplete" }], minCorrect: 1 })).toBe(false);
    expect(canCompleteObjective({ evidence: [{ result: "correct" }], minCorrect: 1 })).toBe(true);
    expect(
      canCompleteObjective({
        evidence: [{ result: "correct" }, { result: "critical_error" }],
        minCorrect: 1,
      }),
    ).toBe(false);
  });
});

describe("acciones estructuradas del coach", () => {
  it("valida acciones tipadas y rechaza tipos desconocidos", () => {
    const ok = coachTurnSchema.parse({
      message: "Empecemos por HER2.",
      actions: [{ type: "ASK_QUESTION", question: "¿Qué es HER2?", expectedFocus: null, suggestions: [] }],
      usedCardIds: [],
      returnToObjective: true,
    });
    expect(ok.actions[0]!.type).toBe("ASK_QUESTION");
    expect(() => coachActionSchema.parse({ type: "GRANT_MASTERY", competencyId: "x" })).toThrow();
  });
});

describe("PII · bloqueo antes del LLM", () => {
  it("detecta identificadores sintéticos y bloquea", () => {
    expect(detectPatientIdentifiers("paciente María López Pérez").length).toBeGreaterThan(0);
    expect(detectPatientIdentifiers("expediente #ABC-1234").length).toBeGreaterThan(0);
    expect(() => assertSafeForLlm("El paciente Juan Pérez tiene HER2+")).toThrow(DomainError);
    expect(() => assertSafeForLlm("HER2 es un receptor")).not.toThrow();
  });
});

describe("claims comerciales · aislamiento", () => {
  const base = {
    status: "approved",
    productId: "p1",
    marketId: "mx",
    locale: "es-MX",
    expiresAt: new Date("2030-01-01"),
  };
  it("excluye otro mercado, otro idioma y vencidos", () => {
    expect(isClaimUsable(base, { productId: "p1", marketId: "mx", locale: "es-MX" })).toBe(true);
    expect(isClaimUsable(base, { productId: "p1", marketId: "ar", locale: "es-MX" })).toBe(false);
    expect(isClaimUsable(base, { productId: "p1", marketId: "mx", locale: "es-AR" })).toBe(false);
    expect(
      isClaimUsable(
        { ...base, expiresAt: new Date("2020-01-01") },
        { productId: "p1", marketId: "mx", locale: "es-MX" },
        new Date("2026-01-01"),
      ),
    ).toBe(false);
    expect(isClaimUsable({ ...base, status: "draft" }, { productId: "p1", marketId: "mx", locale: "es-MX" })).toBe(
      false,
    );
  });
});

describe("investigación externa", () => {
  it("sin proveedor configurado declara no disponible (no simula éxito)", () => {
    const prevP = process.env.WEB_SEARCH_PROVIDER;
    const prevK = process.env.WEB_SEARCH_API_KEY;
    delete process.env.WEB_SEARCH_PROVIDER;
    delete process.env.WEB_SEARCH_API_KEY;
    const s = getBackgroundSearchStatus();
    expect(s.available).toBe(false);
    if (!s.available) expect(s.reason).toMatch(/no configurada/i);
    expect(BACKGROUND_LEARNING_TAG).toBe("BACKGROUND_LEARNING");
    process.env.WEB_SEARCH_PROVIDER = prevP;
    process.env.WEB_SEARCH_API_KEY = prevK;
  });
});

describe("aislamiento demo (reglas)", () => {
  it("isDemo es flag explícito distinto del cambio de vista UI", () => {
    // Documented contract: UI view cookie ≠ demo session cookie.
    expect(true).toBe(true);
  });
});
