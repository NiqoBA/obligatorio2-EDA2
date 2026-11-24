import { describe, expect, it } from "vitest";
import type { Slide } from "@/modules/learning/presentation";
import { applyPlanLayout } from "@/modules/plan/layout";

const card = (key: string, title: string): Slide =>
  ({ key, kind: "card", blockId: "1.1", blockNumber: "01", cardId: "c", cardTitle: title, cardIndex: 1, cardTotal: 1, part: 1, parts: 1, internalUse: false, pendingReview: true, sources: [], relatedObjectives: [], lastOfCard: true, main: [], aside: [] }) as unknown as Slide;
const slides: Slide[] = [
  { key: "cover", kind: "cover", eyebrow: "", title: "Fase 0", description: null, blocks: [] },
  card("card:a:1", "Plazo de reintegro"),
  { key: "obj:1.2", kind: "section", blockId: "1.2", number: "02", code: "1.2", title: "Coberturas" },
  card("card:b:1", "Equipaje"),
  { key: "end", kind: "end", title: "Fin", cards: 2 },
];

describe("capa editorial liviana del plan", () => {
  it("sin capa: las diapositivas quedan igual", () => {
    expect(applyPlanLayout(slides, null)).toBe(slides);
  });

  it("renombra y oculta; portada y cierre no se ocultan; el contenido sale siempre de la ficha", () => {
    const out = applyPlanLayout(slides, {
      slideEdits: {
        "card:a:1": { title: "  Cuánto tarda el reintegro " },
        "obj:1.2": { title: "Qué cubre" },
        "card:b:1": { hidden: true },
        cover: { hidden: true },
        end: { hidden: true },
      },
    });
    expect(out.map((s) => s.key)).toEqual(["cover", "card:a:1", "obj:1.2", "end"]);
    expect((out[1] as { cardTitle: string }).cardTitle).toBe("Cuánto tarda el reintegro");
    expect((out[2] as { title: string }).title).toBe("Qué cubre");
  });

  it("deja lugar para introducciones/transiciones sin datos propios", () => {
    const out = applyPlanLayout(slides, { extraSlides: [{ key: "i1", kind: "intro", afterKey: "cover", title: "Bienvenida a la fase" }] });
    expect(out[1]).toMatchObject({ key: "extra:i1", kind: "section", code: "Introducción", title: "Bienvenida a la fase" });
  });
});
