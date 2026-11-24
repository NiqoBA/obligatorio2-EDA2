import { describe, expect, it } from "vitest";
import { rankCoachKnowledge } from "@/modules/retrieval/coach-ranking";

const hit = (cardId: string, score: number, usageClassification = "scientific_educational") => ({
  cardId,
  score,
  usageClassification,
});

describe("ranking de conocimiento del coach", () => {
  it("las vinculadas tienen prioridad pero no excluyen a las demás", () => {
    const r = rankCoachKnowledge({
      global: [hit("U1", 0.82), hit("L1", 0.7)],
      priority: [hit("L1", 0.7)],
      priorityCardIds: ["L1"],
    });
    expect(r.hits.map((h) => [h.cardId, h.role])).toEqual([
      ["U1", "complementario"],
      ["L1", "central"],
    ]);
    expect(r.hits.find((h) => h.cardId === "L1")!.finalScore).toBeCloseTo(0.75);
    expect(r.sufficient).toBe(true);
  });

  it("incluye una vinculada pertinente aunque haya muchas complementarias más relevantes", () => {
    const global = Array.from({ length: 15 }, (_, i) => hit(`U${i}`, 0.9 - i * 0.01));
    const r = rankCoachKnowledge({ global, priority: [hit("L1", 0.6)], priorityCardIds: ["L1"] });
    expect(r.hits).toHaveLength(8);
    expect(r.hits.some((h) => h.cardId === "L1" && h.role === "central")).toBe(true);
  });

  it("reserva lugar para complementarias aunque haya muchas vinculadas", () => {
    const priority = Array.from({ length: 10 }, (_, i) => hit(`L${i}`, 0.85 - i * 0.005));
    const r = rankCoachKnowledge({
      global: [...priority, hit("U1", 0.7)],
      priority,
      priorityCardIds: priority.map((p) => p.cardId),
    });
    expect(r.hits.some((h) => h.cardId === "U1")).toBe(true);
  });

  it("descarta ruido y marca evidencia insuficiente", () => {
    const r = rankCoachKnowledge({ global: [hit("U1", 0.25), hit("U2", 0.2)], priority: [], priorityCardIds: [] });
    expect(r.hits).toHaveLength(0);
    expect(r.sufficient).toBe(false);
    const weak = rankCoachKnowledge({ global: [hit("U1", 0.35)], priority: [], priorityCardIds: [] });
    expect(weak.hits).toHaveLength(1);
    expect(weak.sufficient).toBe(false);
  });

  it("marca el uso interno operativo", () => {
    const r = rankCoachKnowledge({ global: [hit("OP", 0.8, "internal_operational")], priority: [], priorityCardIds: [] });
    expect(r.hits[0]).toMatchObject({ internalUse: true, usageClassification: "internal_operational" });
  });

  it("sin vínculos se comporta como búsqueda global", () => {
    const r = rankCoachKnowledge({ global: [hit("U1", 0.8), hit("U2", 0.75)], priority: [], priorityCardIds: [] });
    expect(r.hits.every((h) => h.role === "complementario")).toBe(true);
    expect(r.hits).toHaveLength(2);
  });
});
