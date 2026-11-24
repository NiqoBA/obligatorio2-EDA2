import { describe, expect, it } from "vitest";
import { presentationReturnPath } from "@/lib/routes";
import {
  BUDGET,
  type CardSlide,
  cardTexts,
  blockStarts,
  buildPresentation,
  cardParts,
  dedupeComplementary,
  type PresentationCard,
  resumeIndex,
  splitText,
} from "@/modules/learning/presentation";

const card = (id: string, over: Partial<PresentationCard> = {}): PresentationCard => ({
  cardId: id,
  versionId: `v-${id}`,
  title: `Ficha ${id}`,
  mainConcept: "Concepto principal documentado en la ficha aprobada.",
  introExplanation: "Explicación introductoria breve. Segunda oración de la explicación.",
  advancedExplanation: "Profundización basada en el documento. No desarrolla un algoritmo.",
  keyPoints: ["Punto clave uno.", "Punto clave dos.", "Punto clave tres."],
  limitations: ["No presenta resultados de un estudio.", "No cuantifica la incertidumbre."],
  usageClassification: "scientific_educational",
  learningObjectives: ["Explicar el concepto."],
  evidence: [{ id: `e-${id}`, quote: "Biological heterogeneity + Clinical heterogeneity", locator: "p. 3", documentTitle: "pack/Presentacion_HER2DX.pdf" }],
  ...over,
});

/** Phase 0 shape of the pilot: F0-01 with two cards, F0-02 with three. */
const phase0 = () =>
  buildPresentation({
    eyebrow: "Fase 0",
    title: "Conociendo HER2DX",
    description: null,
    blocks: [
      { id: "o1", code: "F0-01", title: "Reconocer la heterogeneidad del cáncer de mama HER2 positivo temprano", cards: [card("a"), card("b")] },
      { id: "o2", code: "F0-02", title: "Identificar biomarcadores y sus límites de interpretación", cards: [card("c"), card("d"), card("e")] },
    ],
    endTitle: "Fin",
  });

describe("presentaciones de capacitación", () => {
  it("Fase 0: portada, bloque 01 sin transición, transición rosa 02 con el título completo, las 5 fichas y cierre", () => {
    const slides = phase0();
    expect(slides[0]!.kind).toBe("cover");
    const sections = slides.filter((s) => s.kind === "section");
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ number: "02", code: "F0-02", title: "Identificar biomarcadores y sus límites de interpretación" });
    const cardIds = [...new Set(slides.flatMap((s) => (s.kind === "card" ? [s.cardId] : [])))];
    expect(cardIds).toEqual(["a", "b", "c", "d", "e"]);
    // Order: every 01 card slide comes before the 02 transition, and 02 cards after it.
    const t = slides.findIndex((s) => s.kind === "section");
    expect(slides.slice(1, t).every((s) => s.kind === "card" && s.blockNumber === "01")).toBe(true);
    expect(slides.slice(t + 1, -1).every((s) => s.kind === "card" && s.blockNumber === "02")).toBe(true);
    expect(slides.at(-1)!.kind).toBe("end");
    expect(new Set(slides.map((s) => s.key)).size).toBe(slides.length);
  });

  it("cada ficha conserva sus límites junto a la explicación; las fuentes NO son diapositivas (van en «Ver detalle y fuentes»)", () => {
    const slides = phase0().filter((s): s is CardSlide => s.kind === "card" && s.cardId === "a");
    expect(slides.map((s) => s.layout)).toEqual(["intro", "detail"]);
    expect(slides.every((s) => s.evidence.length === 0)).toBe(true);
    const intro = slides.find((s) => s.layout === "intro")!;
    expect(intro.lead).toBe("Concepto principal documentado en la ficha aprobada.");
    expect(intro.aside.find((a) => a.kind === "limits")?.items).toEqual(["No presenta resultados de un estudio.", "No cuantifica la incertidumbre."]);
    expect(slides.find((s) => s.layout === "detail")!.aside.find((a) => a.kind === "points")?.items).toHaveLength(3);
    expect(slides.at(-1)!.lastOfCard).toBe(true);
    // A saved position on a former sources slide resumes on the same card's last slide.
  });

  it("nada de la ficha se pierde: texto largo se reparte en más diapositivas dentro del presupuesto", () => {
    const long = "Oración documentada número uno con contenido. ".repeat(40).trim();
    const many = Array.from({ length: 9 }, (_, i) => `Límite científico número ${i + 1} con una aclaración relevante para interpretar.`);
    const c = card("x", { advancedExplanation: long, limitations: many, introExplanation: long });
    const parts = cardParts(c);
    const shown = parts.map((p) => [p.lead ?? "", ...p.paragraphs, ...p.aside.flatMap((a) => a.items), ...p.evidence.map((e) => e.quote ?? "")].join(" ")).join(" ");
    const norm = (t: string) => t.replace(/\s+/g, " ");
    for (const t of cardTexts(c)) expect(norm(shown)).toContain(norm(t));
    expect(parts.every((p) => p.paragraphs.join(" ").length <= BUDGET.main)).toBe(true);
    expect(parts.every((p) => p.aside.flatMap((a) => a.items).join(" ").length <= BUDGET.aside)).toBe(true);
    // Every limitation is beside an explanation or the restated concept.
    expect(parts.filter((p) => p.aside.some((a) => a.kind === "limits")).every((p) => p.paragraphs.length > 0 || !!p.lead)).toBe(true);
    expect(splitText("Corta.", 400)).toEqual(["Corta."]);
    const run = Array.from({ length: 120 }, (_, i) => `palabra${i}`).join(" ");
    const pieces = splitText(run, 200);
    expect(pieces.every((p) => p.length <= 200)).toBe(true);
    expect(pieces.join(" ")).toBe(run);
  });

  it("volver a la presentación: solo rutas internas de presentaciones", () => {
    expect(presentationReturnPath("/capacitacion/presentaciones/fase/0?d=card%3Aabc%3A2")).toBe("/capacitacion/presentaciones/fase/0?d=card%3Aabc%3A2");
    expect(presentationReturnPath("https://evil.example/x")).toBeNull();
    expect(presentationReturnPath("//evil.example")).toBeNull();
    expect(presentationReturnPath("/admin/users")).toBeNull();
  });

  it("índice por objetivo y retomar la última diapositiva (o la portada si ya no existe)", () => {
    const slides = phase0();
    const starts = blockStarts(slides);
    expect(slides[starts.get("o1")!]!.kind).toBe("card");
    expect(slides[starts.get("o2")!]!.kind).toBe("section");
    const key = slides[7]!.key;
    expect(resumeIndex(slides, key)).toBe(7);
    expect(resumeIndex(slides, "card:otra:1")).toBe(0);
    expect(resumeIndex(slides, null)).toBe(0);
  });

  it("material complementario: una ficha repetida aparece una vez, con todos sus objetivos", () => {
    const o = (id: string, phaseId: string) => ({ id, code: id.toUpperCase(), title: `Objetivo ${id}`, phaseId });
    const out = dedupeComplementary([
      { objective: o("f0-01", "p0"), cards: [{ cardId: "x" }, { cardId: "y" }] },
      { objective: o("f1-02", "p1"), cards: [{ cardId: "x" }] },
    ]);
    expect(out).toHaveLength(2);
    expect(out.find((e) => e.card.cardId === "x")).toMatchObject({ phaseId: "p0", related: [{ id: "f0-01" }, { id: "f1-02" }] });
  });
});

describe("dónde abre el visor (enlaces de estudio unificados)", () => {
  it("ficha + objetivo → primera diapositiva de esa ficha en ese bloque, con el detalle; objetivo → inicio del bloque; nada → posición guardada", async () => {
    const { startingSlide } = await import("@/app/(app)/capacitacion/presentaciones/start");
    const slides = buildPresentation({
      eyebrow: "",
      title: "",
      description: null,
      blocks: [
        { id: "o1", code: "F0-01", title: "Uno", cards: [card("a"), card("shared")] },
        { id: "o2", code: "F0-02", title: "Dos", cards: [card("shared"), card("c")] },
      ],
      endTitle: "",
    });
    const inO2 = startingSlide(slides, { ficha: "shared", objetivo: "o2", detalle: "1" }, null);
    expect(slides[inO2.index]).toMatchObject({ kind: "card", cardId: "shared", blockId: "o2", part: 1 });
    expect(inO2.detail).toBe(true);
    const anyBlock = startingSlide(slides, { ficha: "shared" }, null);
    expect(slides[anyBlock.index]).toMatchObject({ cardId: "shared", blockId: "o1" });
    expect(slides[startingSlide(slides, { objetivo: "o2" }, null).index]!.kind).toBe("section");
    const resumed = startingSlide(slides, {}, slides[5]!.key);
    expect(resumed).toMatchObject({ index: 5, resumed: true, detail: false });
    expect(startingSlide(slides, { ficha: "no-existe" }, null).index).toBe(0);
  });
});
