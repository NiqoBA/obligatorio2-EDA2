/** Text normalization shared by parsing, chunking and evidence verification. */

// Control characters except tab (\x09), newline (\x0A) and carriage return (\x0D).
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Clean extracted text while preserving paragraph structure. */
export function cleanExtractedText(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS, "")
    .replace(/ /g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Aggressive normalization for *comparison only* (never stored): case-folding,
 * unified quotes/dashes, joined hyphenated line breaks and collapsed whitespace.
 */
export function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/(\w)-\s*\n\s*(\w)/g, "$1$2")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim();
}

/** Count of letters/digits — used to decide whether a document is effectively empty. */
export function meaningfulCharCount(text: string): number {
  return (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
}
