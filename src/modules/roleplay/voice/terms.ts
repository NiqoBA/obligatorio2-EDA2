/**
 * Dubious transcription of the product's acronyms in VOICE turns (pure, unit-testable, any industry).
 *
 * The acronyms come from the product's own approved cards (see {@link productAcronyms}). Speech
 * recognition loses case and spelling, so the representative's words are never rewritten; dubious
 * forms are only flagged:
 *  - ambiguous=true  → the heard form could change the meaning of a statement: any proposition that
 *    depends on it is "no verificable" in the evaluation. Two general cases:
 *      · a case change in an acronym whose case carries meaning (a lowercase letter before an
 *        uppercase one: «pCR», «mRNA») heard as another casing («PCR»);
 *      · a form one letter away from two or more acronyms of the product («ISC» between IHC and ISH).
 *  - ambiguous=false → a spaced, dotted or re-cased variant of an acronym (e.g. «HER2 DX», «i h c»);
 *    recorded for QA only.
 */

import type { VoiceUncertainTerm } from "@/db/schema/roleplay";

const MAX_ACRONYMS = 20;

/** Short Spanish words that are never read as a confusable acronym. */
const SHORT_WORDS = new Set(
  "con que las los del por una uno sus mas muy sin son fue hay ese esa era ver dar ser tan dos mis tus les nos asi aun ese eso esto este cual como pero para sea han has hoy vez ella ellos algo bien sus".split(" "),
);

/** Acronym-like token: 2+ capitals, a lowercase-then-capital pattern, or letters with digits. */
function isAcronym(tk: string): boolean {
  if (tk.length < 2 || tk.length > 12 || !/\p{L}/u.test(tk)) return false;
  const caps = (tk.match(/\p{Lu}/gu) ?? []).length;
  return caps >= 2 || /\p{Ll}\p{Lu}/u.test(tk) || (/\d/.test(tk) && caps >= 1);
}

/** The product's acronyms, most frequent first, from its approved card texts. */
export function productAcronyms(texts: string[], limit = MAX_ACRONYMS): string[] {
  const freq = new Map<string, number>();
  for (const t of texts) for (const tk of t.match(/[\p{L}\p{N}][\p{L}\p{N}-]*[\p{L}\p{N}]/gu) ?? []) if (isAcronym(tk)) freq.set(tk, (freq.get(tk) ?? 0) + 1);
  return [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([k]) => k);
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Case carries meaning: a lowercase letter right before an uppercase one («pCR», «mRNA», «eGFR»). */
const caseMatters = (a: string) => /\p{Ll}\p{Lu}/u.test(a.replace(/-/g, ""));
const escape = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Damerau–Levenshtein distance (optimal string alignment), small strings only. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
}

/** Flags dubious forms of the product's acronyms in a transcribed representative turn. */
export function detectUncertainTerms(text: string, acronyms: readonly string[]): VoiceUncertainTerm[] {
  const out: VoiceUncertainTerm[] = [];
  const seen = new Set<string>();
  const taken: [number, number][] = [];
  const free = (s: number, e: number) => !taken.some(([a, b]) => s < b && e > a);
  const push = (term: string, heard: string, ambiguous: boolean, note: string) => {
    const key = `${term}|${heard.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ term, heard, ambiguous, note });
  };

  // 1) Spaced / dotted / re-cased variants, longest acronym first (so «HER2 DX» is not read as «HER2»).
  for (const a of [...acronyms].sort((x, y) => norm(y).length - norm(x).length)) {
    const letters = [...norm(a)];
    if (letters.length < 2) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${letters.map(escape).join("[\\s.-]*")}(?![\\p{L}\\p{N}])`, "giu");
    for (const m of text.matchAll(re)) {
      const s = m.index!;
      const e = s + m[0].length;
      if (!free(s, e)) continue;
      taken.push([s, e]);
      const heard = m[0].trim();
      if (heard === a) continue;
      const ambiguous = caseMatters(a);
      push(a, heard, ambiguous, ambiguous ? `«${heard}» puede no ser «${a}»: en esta sigla las mayúsculas cambian el significado.` : `Variante oral de ${a}.`);
    }
  }

  // 2) Confusable forms: one edit away from two or more acronyms of the product.
  const pool = [...new Set(acronyms.filter((a) => norm(a).length >= 3))];
  for (const m of text.matchAll(/(?<![\p{L}\p{N}])[\p{L}\p{N}]{3,6}(?![\p{L}\p{N}])/gu)) {
    const s = m.index!;
    const tk = m[0];
    const n = norm(tk);
    if (!free(s, s + tk.length) || SHORT_WORDS.has(n) || pool.some((a) => norm(a) === n)) continue;
    const near = pool.filter((a) => norm(a).length === n.length && distance(n, norm(a)) === 1);
    if (near.length >= 2) push(near.join("/"), tk, true, `No se puede saber si dijo ${near.join(" o ")}.`);
  }
  return out;
}

export function hasAmbiguousTerms(terms: VoiceUncertainTerm[] | null | undefined): boolean {
  return (terms ?? []).some((t) => t.ambiguous);
}

/** QA summary: how each acronym of the product was transcribed across voice turns (forms and counts). */
export function transcriptionForms(texts: string[], acronyms: readonly string[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  const bump = (term: string, form: string) => {
    out[term] ??= {};
    out[term]![form] = (out[term]![form] ?? 0) + 1;
  };
  for (const text of texts) {
    for (const a of acronyms) {
      for (const _ of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escape(a)}(?![\\p{L}\\p{N}])`, "gu"))) bump(a, a);
    }
    for (const u of detectUncertainTerms(text, acronyms)) bump(u.term, u.heard);
  }
  return out;
}
