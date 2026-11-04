import { normalizeForMatch } from "@/modules/documents/text";

export const MIN_QUOTE_CHARS = 15;
export const MAX_QUOTE_CHARS = 800;

/**
 * True only if `quote` appears verbatim (modulo whitespace, case, quote/dash
 * style and hyphenation) in `source`. Ellipses ("...") are allowed: every
 * piece must then appear, in order.
 */
export function quoteAppearsIn(quote: string, source: string): boolean {
  const q = normalizeForMatch(quote).replace(/^["'\s]+|["'\s]+$/g, "");
  if (q.length < MIN_QUOTE_CHARS || q.length > MAX_QUOTE_CHARS) return false;
  const s = normalizeForMatch(source);

  const pieces = q
    .split(/\s*(?:\.\.\.|\[\.\.\.\]|\(\.\.\.\))\s*/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (pieces.length === 0) return false;
  if (pieces.length > 1 && pieces.some((p) => p.length < MIN_QUOTE_CHARS)) return false;

  let from = 0;
  for (const piece of pieces) {
    const idx = s.indexOf(piece, from);
    if (idx === -1) return false;
    from = idx + piece.length;
  }
  return true;
}

/** A value (DOI, year...) is only kept if it is literally written in the source. */
export function literalIn(value: string, source: string): boolean {
  const v = normalizeForMatch(value);
  return v.length > 0 && normalizeForMatch(source).includes(v);
}
