import { blockStarts, resumeIndex, type Slide } from "@/modules/learning/presentation";

export type StartParams = { d?: string; objetivo?: string; ficha?: string; detalle?: string };

/**
 * Where the viewer opens:
 *  - ?d=<slide key>                    exact slide;
 *  - ?ficha=<card>[&objetivo=<id>]      first slide of that card (in that objective when given);
 *  - ?objetivo=<id>                     start of the block (for 02+, its pink cover);
 *  - otherwise the saved position.
 * `detail` asks the viewer to open «Ver detalle y fuentes» for the card on arrival.
 */
export function startingSlide(slides: Slide[], sp: StartParams, saved: string | null) {
  const detail = sp.detalle === "1";
  if (sp.d) {
    const i = slides.findIndex((s) => s.key === sp.d);
    if (i >= 0) return { index: i, resumed: false, detail };
  }
  if (sp.ficha) {
    const i =
      slides.findIndex((s) => s.kind === "card" && s.cardId === sp.ficha && (!sp.objetivo || s.blockId === sp.objetivo)) ??
      -1;
    const j = i >= 0 ? i : slides.findIndex((s) => s.kind === "card" && s.cardId === sp.ficha);
    if (j >= 0) return { index: j, resumed: false, detail };
  }
  if (sp.objetivo) {
    const i = blockStarts(slides).get(sp.objetivo);
    if (i != null) return { index: i, resumed: false, detail: false };
  }
  const i = resumeIndex(slides, saved);
  return { index: i, resumed: i > 0, detail: false };
}
