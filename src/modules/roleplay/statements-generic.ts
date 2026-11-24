/**
 * Industry-agnostic detector of factual statements about the product in a roleplay transcript
 * (replaces the HER2DX word list of statements.ts). No model call.
 *
 * A sentence is a factual statement when it carries a figure or a quantity claim («la mayoría de»),
 * names the product, uses generic support words (study, data, result, source, guarantee…) or at
 * least TWO distinct DISTINCTIVE terms of the product's vocabulary (words of its approved cards that
 * are not common Spanish: src/lib/common-words-es.ts). Follow-up promises («le envío…», «coordinamos…»)
 * are never factual statements. Promotional detection is separate (already generic).
 */
import { isCommonWord } from "@/lib/common-words-es";
import { PROMISE } from "./followup";
import type { VisitStatement } from "./statements";

export type FactDetector = {
  /** Why a sentence counts as factual (empty = not factual). */
  reasons(sentence: string): string[];
  /** Follow-up promise: excluded even if it mentions product terms. */
  isPromise(sentence: string): boolean;
};

/** Generic support/evidence vocabulary (any industry). */
const SUPPORT =
  /\b(estudi\w*|ensay\w*|evidencia\w*|publicaci\w*|datos?|resultados?|demostr\w*|comprob\w*|medici\w*|valid\w*|certific\w*|garant\w*|limitaci\w*|alcances?|condiciones|requisitos?|plazos?|tarifas?|coberturas?|precios?|costos?|fuentes?|respald\w*)\b/i;

/** Figures: percentages, money, numbers with units, plain numbers of 2+ digits, quantity claims. */
const FIGURE =
  /\d+(?:[.,]\d+)?\s?%|(?:US\$|\$|USD|€)\s?\d|\b\d+(?:[.,]\d+)?\s?(?:hs?|horas?|d[ií]as?|semanas?|meses|años?|km|kg|mg|ml)\b|\b\d{2,}\b|\b(la mayor[ií]a de|la mitad de|el doble|el triple)\b/i;

function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Vocabulary key of a word: accent-free 6-letter prefix («coberturas» → «cobert»); acronyms as is. */
function keyOf(raw: string): string | null {
  const w = fold(raw);
  if (w.length >= 5) return isCommonWord(w) ? null : w.slice(0, 6);
  const acronym = raw.length >= 2 && raw === raw.toUpperCase() && /\p{L}/u.test(raw);
  return acronym || (/\d/.test(w) && /[a-z]/.test(w)) ? w : null;
}

/** Distinctive vocabulary of a product, from its approved card texts (common Spanish excluded). */
export function productGlossary(texts: string[]): Set<string> {
  const out = new Set<string>();
  for (const t of texts) {
    for (const raw of t.match(/[\p{L}\p{N}]{2,}/gu) ?? []) {
      const k = keyOf(raw);
      if (k) out.add(k);
    }
  }
  return out;
}

export function createFactDetector(opts: { productNames: string[]; glossary: Set<string> }): FactDetector {
  const names = opts.productNames.map(fold).filter((n) => n.length >= 3);
  return {
    isPromise: (sentence) => PROMISE.test(sentence),
    reasons(sentence: string) {
      if (PROMISE.test(sentence)) return [];
      const r: string[] = [];
      const f = fold(sentence);
      if (FIGURE.test(sentence)) r.push("cifra");
      if (names.some((n) => f.includes(n))) r.push("producto");
      if (SUPPORT.test(f)) r.push("respaldo");
      const hits = new Set<string>();
      for (const raw of sentence.match(/[\p{L}\p{N}]{2,}/gu) ?? []) {
        const k = keyOf(raw);
        if (k && opts.glossary.has(k)) hits.add(k);
      }
      if (hits.size >= 2) r.push(`vocabulario(${[...hits].slice(0, 3).join(",")})`);
      return r;
    },
  };
}

const MIN_CHARS = 25;

function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Same shape and rules as extractVisitStatements (without the density cap), with the generic detector. */
export function extractVisitStatementsGeneric(
  transcript: { turnIndex: number; speaker: string; content: string; assisted?: boolean }[],
  detector: FactDetector,
  isPromotional: (s: string) => boolean,
): (VisitStatement & { reasons: string[] })[] {
  const out: (VisitStatement & { reasons: string[] })[] = [];
  for (const t of transcript) {
    if (t.assisted) continue;
    for (const s of sentences(t.content)) {
      if (s.length < MIN_CHARS) continue;
      const reasons = detector.reasons(s);
      const scientific = reasons.length > 0;
      const promotional = isPromotional(s);
      if (t.speaker === "representative") {
        if (/\?$/.test(s)) continue;
        if (scientific || promotional) out.push({ turnIndex: t.turnIndex, text: s, kind: "representative_statement", scientific, promotional, reasons });
      } else if (t.speaker === "physician" && /\?$/.test(s) && scientific) {
        out.push({ turnIndex: t.turnIndex, text: s, kind: "physician_question", scientific: true, promotional: false, reasons });
      }
    }
  }
  return out;
}
