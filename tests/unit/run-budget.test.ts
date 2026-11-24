import { describe, expect, it } from "vitest";
import { MIN_OUTPUT_TOKENS, RunBudget } from "@/modules/ai/run-budget";

const rates = { inputPer1M: 2, outputPer1M: 8 };

describe("presupuesto de la ejecución (AI_RUN_BUDGET_USD)", () => {
  it("reduce el límite de salida para que el peor caso entre en el saldo, y descuenta el uso real", () => {
    const b = new RunBudget(0.25, rates);
    const r = b.reserve(30_000, 32_000, "knowledge_card_extraction"); // 10k input tokens (conservative)
    expect(r.maxCostUsd).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(r.maxOutputTokens).toBeLessThan(32_000);
    b.settle(r, "knowledge_card_extraction", "succeeded", { inputTokens: 3000, outputTokens: 2000 });
    expect(b.spentUsd).toBeCloseTo(0.022, 6);
    expect(b.remainingUsd).toBeCloseTo(0.228, 6);
  });

  it("las reservas concurrentes no pueden superar el total", () => {
    const b = new RunBudget(0.05, rates);
    const r1 = b.reserve(3000, 12_000, "a"); // ~0.098 worst → capped to fit 0.05
    expect(r1.maxCostUsd).toBeLessThanOrEqual(0.05 + 1e-9);
    expect(() => b.reserve(3000, 12_000, "b")).toThrow(/insuficiente/);
    b.settle(r1, "a", "succeeded", { inputTokens: 1000, outputTokens: 1000 });
    expect(b.reserve(3000, 12_000, "b").maxOutputTokens).toBeGreaterThanOrEqual(MIN_OUTPUT_TOKENS);
  });

  it("si ni una respuesta mínima entra, la llamada no se hace", () => {
    const b = new RunBudget(0.005, rates);
    expect(() => b.reserve(3000, 12_000, "manager_assistant_turn")).toThrow(/No se hizo la llamada/);
    expect(b.spentUsd).toBe(0);
  });
});
