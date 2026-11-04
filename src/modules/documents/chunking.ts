import { createHash } from "node:crypto";
import type { TextSegment } from "./parsers";

export interface Chunk {
  chunkIndex: number;
  content: string;
  pageStart?: number;
  pageEnd?: number;
  sectionTitle?: string;
  /** Offsets into the full document text (segments joined by "\n\n"). */
  charStart: number;
  charEnd: number;
  contentSha256: string;
}

export interface ChunkOptions {
  targetChars: number;
  maxChars: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { targetChars: 1200, maxChars: 1800 };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Split located segments into traceable chunks. Chunks never cross a segment
 * boundary, so each chunk maps to exactly one page (PDF) or section (DOCX),
 * which keeps citations precise.
 */
export function chunkSegments(segments: TextSegment[], opts: ChunkOptions = DEFAULT_CHUNK_OPTIONS): Chunk[] {
  const chunks: Chunk[] = [];
  let docOffset = 0;

  for (const segment of segments) {
    for (const piece of splitSegment(segment.text, opts)) {
      const content = segment.text.slice(piece.start, piece.end).trim();
      if (!content) continue;
      const leading = segment.text.slice(piece.start, piece.end).search(/\S/);
      const start = docOffset + piece.start + Math.max(leading, 0);
      chunks.push({
        chunkIndex: chunks.length,
        content,
        pageStart: segment.page,
        pageEnd: segment.page,
        sectionTitle: segment.section,
        charStart: start,
        charEnd: start + content.length,
        contentSha256: sha256(content),
      });
    }
    docOffset += segment.text.length + 2; // "\n\n" separator
  }
  return chunks;
}

interface Range {
  start: number;
  end: number;
}

/** Greedy packing of paragraphs (then sentences, then hard cuts) into ranges. */
function splitSegment(text: string, opts: ChunkOptions): Range[] {
  const units = splitUnits(text, opts.maxChars);
  const ranges: Range[] = [];
  let current: Range | null = null;
  for (const u of units) {
    if (!current) {
      current = { ...u };
    } else if (u.end - current.start <= opts.targetChars) {
      current.end = u.end;
    } else {
      ranges.push(current);
      current = { ...u };
    }
  }
  if (current) ranges.push(current);
  return ranges;
}

function splitUnits(text: string, maxChars: number): Range[] {
  const paragraphs = boundaries(text, /\n\n+/g);
  return paragraphs.flatMap((p) => {
    if (p.end - p.start <= maxChars) return [p];
    const sentences = boundaries(text.slice(p.start, p.end), /(?<=[.!?;:])\s+/g).map((s) => ({
      start: s.start + p.start,
      end: s.end + p.start,
    }));
    return sentences.flatMap((s) => hardSplit(s, maxChars));
  });
}

function boundaries(text: string, separator: RegExp): Range[] {
  const out: Range[] = [];
  let last = 0;
  for (const m of text.matchAll(separator)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ start: last, end: idx });
    last = idx + m[0].length;
  }
  if (last < text.length) out.push({ start: last, end: text.length });
  return out;
}

function hardSplit(r: Range, maxChars: number): Range[] {
  const out: Range[] = [];
  for (let s = r.start; s < r.end; s += maxChars) out.push({ start: s, end: Math.min(s + maxChars, r.end) });
  return out;
}

export function locatorFor(chunk: { pageStart?: number | null; pageEnd?: number | null; sectionTitle?: string | null }): string {
  if (chunk.pageStart) {
    return chunk.pageEnd && chunk.pageEnd !== chunk.pageStart
      ? `pp. ${chunk.pageStart}-${chunk.pageEnd}`
      : `p. ${chunk.pageStart}`;
  }
  if (chunk.sectionTitle) return `Sección: ${chunk.sectionTitle}`;
  return "Documento completo";
}
