import { describe, expect, it } from "vitest";
import {
  compactCardForPrompt,
  estimateGroupTokens,
  planConsolidationPartitions,
  relateConflictsToGroup,
  type ConsolidationCardInput,
} from "@/modules/import/consolidation-cluster";
import { estimateTokensFromChars, getConsolidationLimits } from "@/modules/import/consolidation-limits";

function card(i: number, opts: Partial<ConsolidationCardInput> = {}): ConsolidationCardInput {
  return {
    cardId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    versionId: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    title: `Ficha ${i}`,
    mainConcept: opts.mainConcept ?? "utilidad clinica her2dx neoadyuvancia",
    keyPoints: ["punto A", "punto B"],
    limitations: ["limitacion 1"],
    contentType: opts.contentType ?? "scientific_evidence",
    usageClassification: opts.usageClassification ?? "scientific_educational",
    evidenceQuotes: ["cita corta"],
    ...opts,
  };
}

describe("consolidación incremental · clustering/partición", () => {
  it("agrupa por temática y parte grupos grandes", () => {
    const limits = getConsolidationLimits({ maxCardsPerGroup: 3, maxInputTokensPerCall: 50_000 });
    const cards = Array.from({ length: 10 }, (_, i) => card(i));
    const planned = planConsolidationPartitions(cards, limits);
    const multi = planned.filter((p) => p.cards.length >= 2);
    expect(multi.length).toBeGreaterThan(1);
    expect(multi.every((p) => p.cards.length <= 3)).toBe(true);
    expect(multi.every((p) => p.partitionCount === multi.length || p.partitionCount >= 1)).toBe(true);
  });

  it("no mezcla content types distintos en el mismo themeKey", () => {
    const cards = [
      card(1, { contentType: "clinical_evidence", mainConcept: "pCR prediction" }),
      card(2, { contentType: "commercial", mainConcept: "pCR prediction" }),
    ];
    const planned = planConsolidationPartitions(cards, getConsolidationLimits());
    expect(planned.length).toBe(2);
    expect(planned.every((p) => p.cards.length === 1)).toBe(true);
  });

  it("estima tokens y compacta sin ensayos largos", () => {
    const c = card(1, {
      mainConcept: "x".repeat(500),
      keyPoints: ["k".repeat(400), "k2", "k3", "k4", "k5", "k6"],
      limitations: ["l".repeat(300)],
      evidenceQuotes: ["e".repeat(500)],
    });
    const compact = compactCardForPrompt(c);
    expect(String(compact.mainConcept).length).toBeLessThanOrEqual(240);
    expect((compact.keyPoints as string[]).length).toBeLessThanOrEqual(5);
    const est = estimateGroupTokens([c, card(2)]);
    expect(est.input).toBeGreaterThan(100);
    expect(est.output).toBeLessThanOrEqual(getConsolidationLimits().maxOutputTokensPerCall);
  });

  it("parte cuando el estimado de entrada supera el límite", () => {
    const limits = getConsolidationLimits({
      maxCardsPerGroup: 20,
      maxInputTokensPerCall: 1_500,
      overheadInputTokens: 200,
      estOutputTokensPerCard: 50,
      maxOutputTokensPerCall: 8_000,
    });
    const cards = Array.from({ length: 12 }, (_, i) =>
      card(i, {
        mainConcept: `utilidad clinica her2dx neoadyuvancia ${"detalle ".repeat(40)}`,
        keyPoints: Array.from({ length: 5 }, () => `punto ${i} `.repeat(20)),
        limitations: ["lim ".repeat(20)],
      }),
    );
    const planned = planConsolidationPartitions(cards, limits);
    const multi = planned.filter((p) => p.cards.length >= 2);
    expect(multi.length).toBeGreaterThan(1);
    for (const p of multi) {
      expect(p.inputTokenEstimate).toBeLessThanOrEqual(limits.maxInputTokensPerCall + 500);
    }
  });

  it("relaciona conflictos por versiones de origen", () => {
    const related = relateConflictsToGroup(
      ["v1", "v2"],
      [
        { id: "c1", sourceCardVersionIds: ["v2", "v9"] },
        { id: "c2", sourceCardVersionIds: ["v8"] },
      ],
    );
    expect(related).toEqual(["c1"]);
  });

  it("estimateTokensFromChars es estable", () => {
    expect(estimateTokensFromChars(0)).toBe(0);
    expect(estimateTokensFromChars(8)).toBe(2);
  });
});
