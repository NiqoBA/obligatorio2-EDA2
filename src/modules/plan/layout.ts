/**
 * Plan mode · light editorial layer over the presentations (pure, shared by draft preview and the
 * published viewer). Slides are VIEWS of the cards: their content always comes from the card, so
 * the training, the Coach and the evaluator can never contradict each other. The layer only:
 *   - renames a slide (its visible title),
 *   - hides a slide,
 *   - (order lives in the plan itself: objectives and card ids are ordered arrays).
 * `extraSlides` is reserved for AI-written introduction / transition slides WITHOUT data of their
 * own (no figures, no claims): rendered as section slides; not generated yet.
 */
import type { Slide } from "@/modules/learning/presentation";

export type PlanSlideEdit = { title?: string | null; hidden?: boolean };

export type PlanExtraSlide = {
  key: string;
  kind: "intro" | "transition";
  /** Slide after which it is shown («cover» or any slide key). */
  afterKey: string;
  title: string;
};

export type PlanLayout = {
  /** By slide key (e.g. «card:<cardId>:1», «obj:<objectiveCode>»). */
  slideEdits?: Record<string, PlanSlideEdit>;
  extraSlides?: PlanExtraSlide[];
};

const MAX_TITLE = 140;

export function cleanSlideTitle(t: string | null | undefined): string | null {
  const s = (t ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE).trim();
  return s || null;
}

/** Applies the editorial layer: hidden slides removed, titles replaced, reserved extra slides inserted. */
export function applyPlanLayout(slides: Slide[], layout: PlanLayout | null | undefined): Slide[] {
  if (!layout) return slides;
  const edits = layout.slideEdits ?? {};
  const out: Slide[] = [];
  for (const s of slides) {
    const e = edits[s.key];
    if (e?.hidden && s.kind !== "cover" && s.kind !== "end") continue;
    const title = cleanSlideTitle(e?.title);
    if (title && s.kind === "card") out.push({ ...s, cardTitle: title });
    else if (title && s.kind === "section") out.push({ ...s, title });
    else out.push(s);
    for (const x of layout.extraSlides ?? []) {
      if (x.afterKey !== s.key) continue;
      const blockId = s.kind === "card" || s.kind === "section" ? s.blockId : "";
      out.push({ key: `extra:${x.key}`, kind: "section", blockId, number: "", code: x.kind === "intro" ? "Introducción" : "Transición", title: x.title });
    }
  }
  return out;
}
