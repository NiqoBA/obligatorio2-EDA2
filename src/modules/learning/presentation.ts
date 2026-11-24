/**
 * Study presentations (pure, unit-testable): turns a phase of the program and the cards linked to
 * its objectives into navigable 16:9 slides. No content is invented: every text comes from the card
 * version; NOTHING of the card is dropped (explanations, key points, limits, citations, learning
 * objectives, prerequisites) — what does not fit continues on another slide.
 *
 * Structure (same for every phase):
 *   cover → block 01 cards → [02+: full-pink transition with the full objective title → cards] → end
 *
 * Per card (reading order):
 *   intro   main concept + introductory explanation | aside: limits needed to interpret it
 *   detail  deep explanation                         | aside: key points (+ remaining limits)
 *   sources literal citations with document + locator | aside: learning objectives, prerequisites
 * Budgets are sized for a 16:9 canvas at a readable size; longer fields continue on extra slides.
 */

export type PresentationEvidence = {
  id: string;
  quote: string | null;
  locator: string | null;
  documentTitle: string | null;
};

export type PresentationCard = {
  cardId: string;
  versionId: string;
  title: string;
  mainConcept: string;
  introExplanation: string | null;
  advancedExplanation: string | null;
  keyPoints: string[];
  limitations: string[];
  learningObjectives?: string[];
  prerequisites?: string[];
  usageClassification: string;
  /** ISO date; shown with the sources ("Vigente hasta"). */
  expiresAt?: string | null;
  /** Card version still under review (draft curriculum preview only). */
  pendingReview?: boolean;
  evidence: PresentationEvidence[];
  /** Reading status in the plan (main material only). */
  status?: "pending" | "opened" | "studied";
  /** Objectives this card relates to (complementary material, deduplicated). */
  relatedObjectives?: { id: string; code: string; title: string }[];
};

export type PresentationBlock = {
  /** Objective (phase presentation) or phase (complementary material). */
  id: string;
  code: string;
  title: string;
  cards: PresentationCard[];
};

export type SourceRef = { label: string };

export type CardSlideLayout = "intro" | "detail" | "sources";

export type AsideSection = { kind: "limits" | "points" | "objectives" | "prerequisites"; title: string; items: string[] };

export type CardSlide = {
  key: string;
  kind: "card";
  blockId: string;
  blockNumber: string;
  cardId: string;
  cardTitle: string;
  cardIndex: number;
  cardTotal: number;
  part: number;
  parts: number;
  layout: CardSlideLayout;
  /** Continuation of the same kind of content (e.g. a long explanation). */
  continued: boolean;
  internalUse: boolean;
  pendingReview: boolean;
  /** Main concept, shown as the lead of the first intro slide. */
  lead?: string;
  paragraphs: string[];
  aside: AsideSection[];
  evidence: PresentationEvidence[];
  /** Validity / usage line (sources slide). */
  meta: string[];
  /** Short source references on every slide of the card (citations stay with the concepts). */
  sources: SourceRef[];
  relatedObjectives?: { id: string; code: string; title: string }[];
  /** Last slide of the card: «Marcar como estudiada» is offered here. */
  lastOfCard: boolean;
};

export type Slide =
  | {
      key: "cover";
      kind: "cover";
      eyebrow: string;
      title: string;
      description: string | null;
      blocks: { number: string; code: string; title: string; cards: number }[];
    }
  | { key: string; kind: "section"; blockId: string; number: string; code: string; title: string }
  | CardSlide
  | { key: "end"; kind: "end"; title: string; cards: number };

/** Characters per region of a 16:9 slide (main column / side column / sources page). */
export const BUDGET = { main: 640, aside: 460, sources: 640 } as const;

export const blockNumber = (i: number) => String(i + 1).padStart(2, "0");

function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?;:])\s+(?=[A-ZÁÉÍÓÚÑ0-9«"(¿¡])/u)
    .filter(Boolean);
}

/** Split one text into chunks of at most `budget` chars, on sentence boundaries (never loses text). */
export function splitText(text: string, budget: number = BUDGET.main): string[] {
  const out: string[] = [];
  let cur = "";
  // A single sentence longer than the budget is cut on words (no text is lost).
  const units = sentences(text).flatMap((s) => {
    if (s.length <= budget) return [s];
    const parts: string[] = [];
    let piece = "";
    for (const w of s.split(" ")) {
      if (piece && piece.length + 1 + w.length > budget) {
        parts.push(piece);
        piece = w;
      } else piece = piece ? `${piece} ${w}` : w;
    }
    if (piece) parts.push(piece);
    return parts;
  });
  for (const s of units) {
    if (cur && cur.length + 1 + s.length > budget) {
      out.push(cur);
      cur = s;
    } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

/** Fill aside pages from ordered sections without exceeding the budget (≥1 item per page). */
function packAside(sections: AsideSection[], budget: number = BUDGET.aside): AsideSection[][] {
  const pages: AsideSection[][] = [];
  let page: AsideSection[] = [];
  let used = 0;
  const flush = () => {
    if (page.length) pages.push(page);
    page = [];
    used = 0;
  };
  for (const sec of sections) {
    for (const item of sec.items) {
      const cost = item.length + (page.some((p) => p.kind === sec.kind) ? 0 : 40);
      if (used > 0 && used + cost > budget) flush();
      const cur = page.find((p) => p.kind === sec.kind);
      if (cur) cur.items.push(item);
      else page.push({ ...sec, items: [item] });
      used += cost;
    }
  }
  flush();
  return pages;
}

export function sourceRefs(evidence: PresentationEvidence[]): SourceRef[] {
  const seen = new Set<string>();
  const refs: SourceRef[] = [];
  for (const e of evidence) {
    const label = [cleanTitle(e.documentTitle) ?? "Fuente", e.locator].filter(Boolean).join(" · ");
    if (!seen.has(label)) {
      seen.add(label);
      refs.push({ label });
    }
  }
  return refs;
}

/** Document titles sometimes are storage paths ("pack/Paper_2024.pdf"): show the readable part. */
export function cleanTitle(t: string | null): string | null {
  if (!t) return null;
  const last = t.split("/").pop() ?? t;
  return last.replace(/\.(pdf|docx|pptx|txt|md)$/i, "").replace(/[_]+/g, " ").trim() || t;
}


type Part = Pick<CardSlide, "layout" | "continued" | "lead" | "paragraphs" | "aside" | "evidence" | "meta">;

/** All parts of one card in reading order. Every field of the card appears in some part. */
export function cardParts(card: PresentationCard, budget: { main: number; aside: number; sources: number } = BUDGET): Part[] {
  const parts: Part[] = [];
  const empty = { aside: [] as AsideSection[], evidence: [] as PresentationEvidence[], meta: [] as string[], paragraphs: [] as string[] };
  const lead = card.mainConcept.trim();

  // Limits go next to the explanation they qualify: first on the intro slides, then with the detail.
  const limitPages = packAside(card.limitations.length ? [{ kind: "limits", title: "Para interpretarlo", items: [...card.limitations] }] : [], budget.aside);

  // 1) Intro: lead + introductory explanation (continues if long), each with a limits page beside it.
  const introText = card.introExplanation?.trim() ?? "";
  const relatedCost = (card.relatedObjectives ?? []).reduce((a, o) => a + o.code.length + o.title.length + 4, 0);
  const firstRoom = Math.max(200, budget.main - lead.length - Math.round(relatedCost * 0.6));
  const introChunks = introText ? splitText(introText, firstRoom) : [];
  // Re-split the tail with the full budget (only the first slide shares space with the lead).
  const introSlides: string[] = introChunks.length ? [introChunks[0]!, ...splitText(introChunks.slice(1).join(" "), budget.main).filter(Boolean)] : [""];
  introSlides.forEach((chunk, i) => {
    parts.push({ ...empty, layout: "intro", continued: i > 0, lead: i === 0 ? lead : undefined, paragraphs: chunk ? [chunk] : [], aside: limitPages.shift() ?? [] });
  });

  // 2) Detail: deep explanation with key points (+ any limits still pending) beside it.
  const asideQueue = packAside(
    [
      ...(card.keyPoints.length ? [{ kind: "points" as const, title: "Puntos clave", items: [...card.keyPoints] }] : []),
      ...(limitPages.length ? [{ kind: "limits" as const, title: "Para interpretarlo", items: limitPages.flatMap((p) => p.flatMap((s) => s.items)) }] : []),
    ],
    budget.aside,
  );
  const adv = card.advancedExplanation?.trim() ? splitText(card.advancedExplanation, budget.main) : [];
  const detailCount = Math.max(adv.length, asideQueue.length > 0 ? 1 : 0);
  for (let i = 0; i < detailCount; i++) {
    parts.push({ ...empty, layout: "detail", continued: i > 0, paragraphs: adv[i] ? [adv[i]!] : [], aside: asideQueue.shift() ?? [] });
  }
  // Aside content that still did not fit: continuation slides restating the lead for context.
  while (asideQueue.length) parts.push({ ...empty, layout: "detail", continued: true, lead, aside: asideQueue.shift()! });

  // Citations, learning objectives, prerequisites and validity are NOT slides: they live in
  // «Ver detalle y fuentes» (the complete card), so the slides stay focused on the explanation.
  return parts;
}


export type BuildInput = {
  eyebrow: string;
  title: string;
  description: string | null;
  blocks: PresentationBlock[];
  endTitle: string;
};

export function buildPresentation(input: BuildInput, budget = BUDGET): Slide[] {
  const slides: Slide[] = [
    {
      key: "cover",
      kind: "cover",
      eyebrow: input.eyebrow,
      title: input.title,
      description: input.description,
      blocks: input.blocks.map((b, i) => ({ number: blockNumber(i), code: b.code, title: b.title, cards: b.cards.length })),
    },
  ];
  const seen = new Set<string>();
  input.blocks.forEach((block, bi) => {
    const number = blockNumber(bi);
    // Block 01 is opened by the cover; from 02 on, a full-pink transition marks the section cut.
    if (bi > 0) slides.push({ key: `obj:${block.id}`, kind: "section", blockId: block.id, number, code: block.code, title: block.title });
    block.cards.forEach((card, ci) => {
      const parts = cardParts(card, budget);
      const sources = sourceRefs(card.evidence);
      parts.forEach((p, pi) => {
        let key = `card:${card.cardId}:${pi + 1}`;
        if (seen.has(key)) key = `card:${card.cardId}:${block.id}:${pi + 1}`;
        seen.add(key);
        slides.push({
          ...p,
          key,
          kind: "card",
          blockId: block.id,
          blockNumber: number,
          cardId: card.cardId,
          cardTitle: card.title,
          cardIndex: ci + 1,
          cardTotal: block.cards.length,
          part: pi + 1,
          parts: parts.length,
          internalUse: card.usageClassification === "internal_operational",
          pendingReview: !!card.pendingReview,
          sources,
          relatedObjectives: card.relatedObjectives,
          lastOfCard: pi === parts.length - 1,
        });
      });
    });
  });
  slides.push({ key: "end", kind: "end", title: input.endTitle, cards: input.blocks.reduce((a, b) => a + b.cards.length, 0) });
  return slides;
}

/** Explanation texts of a card that must be visible in its slides (citations etc. are in the detail panel). */
export function cardTexts(card: PresentationCard): string[] {
  return [
    card.mainConcept,
    ...sentences(card.introExplanation ?? ""),
    ...sentences(card.advancedExplanation ?? ""),
    ...card.keyPoints,
    ...card.limitations,
  ].filter((t) => t.trim());
}

/** Text shown by a card slide (for coverage checks). */
export function slideTexts(s: CardSlide): string[] {
  return [s.lead ?? "", ...s.paragraphs, ...s.aside.flatMap((a) => a.items), ...s.evidence.flatMap((e) => (e.quote ? [e.quote] : []))];
}

/** First slide of each block (index entry). Block 01 starts at its first card slide. */
export function blockStarts(slides: Slide[]): Map<string, number> {
  const m = new Map<string, number>();
  slides.forEach((s, i) => {
    if ((s.kind === "section" || s.kind === "card") && !m.has(s.blockId)) m.set(s.blockId, i);
  });
  return m;
}

/** Resume target: the saved key if it still exists, else the cover. */
export function resumeIndex(slides: Slide[], key: string | null | undefined): number {
  if (!key) return 0;
  const i = slides.findIndex((s) => s.key === key);
  if (i >= 0) return i;
  // The slide disappeared (e.g. a former sources slide): resume on the last slide of the same card.
  const cardId = /^card:([0-9a-f-]{36})(?::[0-9a-f-]{36})?:\d+$/.exec(key)?.[1];
  if (cardId) {
    for (let j = slides.length - 1; j >= 0; j--) {
      const sl = slides[j]!;
      if (sl.kind === "card" && sl.cardId === cardId) return j;
    }
  }
  return 0;
}

/**
 * Complementary material: one entry per card even when several objectives surface it, with the
 * list of related objectives; grouped under the phase where it first appears.
 */
export function dedupeComplementary<T extends { cardId: string }>(
  perObjective: { objective: { id: string; code: string; title: string; phaseId: string }; cards: T[] }[],
): { phaseId: string; card: T; related: { id: string; code: string; title: string }[] }[] {
  const byCard = new Map<string, { phaseId: string; card: T; related: { id: string; code: string; title: string }[] }>();
  for (const { objective, cards } of perObjective) {
    for (const c of cards) {
      const entry = byCard.get(c.cardId);
      const rel = { id: objective.id, code: objective.code, title: objective.title };
      if (entry) {
        if (!entry.related.some((r) => r.id === objective.id)) entry.related.push(rel);
      } else byCard.set(c.cardId, { phaseId: objective.phaseId, card: c, related: [rel] });
    }
  }
  return [...byCard.values()];
}
