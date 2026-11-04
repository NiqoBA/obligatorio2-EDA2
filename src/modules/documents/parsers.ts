import { DomainError } from "@/lib/errors";
import { cleanExtractedText } from "./text";

/** A located piece of extracted text (a PDF page, a DOCX section, a TXT block). */
export interface TextSegment {
  text: string;
  page?: number;
  section?: string;
}

export interface ParsedDocument {
  format: SupportedFormat;
  extractor: string;
  segments: TextSegment[];
  pageCount?: number;
  warnings: string[];
}

export type SupportedFormat = "pdf" | "docx" | "txt";

export const FORMAT_MIME: Record<SupportedFormat, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
};

export interface DocumentParser {
  readonly format: SupportedFormat;
  parse(data: Buffer): Promise<ParsedDocument>;
}

/**
 * Detect the real format from the file contents (magic bytes), then check that
 * it agrees with the filename extension. Never trusts the client MIME type.
 */
export function detectFormat(data: Buffer, filename: string): SupportedFormat {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (data.length === 0) throw new DomainError("VALIDATION", "El archivo está vacío");

  let detected: SupportedFormat | null = null;
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") {
    detected = "pdf";
  } else if (data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04) {
    // ZIP container: DOCX stores entry names uncompressed in the archive.
    if (data.includes(Buffer.from("word/document.xml"))) detected = "docx";
  } else if (isProbablyUtf8Text(data)) {
    detected = "txt";
  }

  if (!detected) {
    throw new DomainError("UNSUPPORTED_FORMAT", "Formato no admitido. Solo se aceptan PDF, DOCX y TXT.");
  }
  const expectedExt = { pdf: ["pdf"], docx: ["docx"], txt: ["txt", "text", "md"] }[detected];
  if (!expectedExt.includes(ext)) {
    throw new DomainError(
      "UNSUPPORTED_FORMAT",
      `La extensión .${ext || "(ninguna)"} no coincide con el contenido del archivo (${detected.toUpperCase()}).`,
    );
  }
  return detected;
}

function isProbablyUtf8Text(data: Buffer): boolean {
  if (data.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, Math.min(data.length, 64 * 1024)));
    return true;
  } catch {
    return false;
  }
}

class PdfParser implements DocumentParser {
  readonly format = "pdf" as const;
  async parse(data: Buffer): Promise<ParsedDocument> {
    const { extractText, getDocumentProxy } = await import("unpdf");
    let pages: string[];
    let totalPages: number;
    try {
      const pdf = await getDocumentProxy(new Uint8Array(data));
      ({ totalPages, text: pages } = await extractText(pdf, { mergePages: false }));
    } catch (e) {
      throw new DomainError("VALIDATION", `No se pudo leer el PDF (¿dañado o protegido con contraseña?): ${(e as Error).message}`);
    }
    const segments = pages
      .map((t, i) => ({ text: cleanExtractedText(t), page: i + 1 }))
      .filter((s) => s.text.length > 0);
    const warnings: string[] = [];
    const emptyPages = totalPages - segments.length;
    if (emptyPages > 0) {
      warnings.push(`${emptyPages} página(s) sin texto extraíble (posiblemente imágenes; no se aplica OCR).`);
    }
    return { format: "pdf", extractor: "pdf/unpdf", segments, pageCount: totalPages, warnings };
  }
}

class DocxParser implements DocumentParser {
  readonly format = "docx" as const;
  async parse(data: Buffer): Promise<ParsedDocument> {
    const mammoth = (await import("mammoth")).default;
    let html: string;
    let messages: { type: string; message: string }[];
    try {
      ({ value: html, messages } = await mammoth.convertToHtml({ buffer: data }));
    } catch (e) {
      throw new DomainError("VALIDATION", `No se pudo leer el DOCX: ${(e as Error).message}`);
    }
    const segments = splitHtmlByHeadings(html);
    const warnings = messages.filter((m) => m.type === "warning").slice(0, 5).map((m) => m.message);
    return { format: "docx", extractor: "docx/mammoth", segments, warnings };
  }
}

class TxtParser implements DocumentParser {
  readonly format = "txt" as const;
  async parse(data: Buffer): Promise<ParsedDocument> {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      throw new DomainError("VALIDATION", "El archivo de texto no está codificado en UTF-8");
    }
    const cleaned = cleanExtractedText(text.replace(/^﻿/, ""));
    return {
      format: "txt",
      extractor: "txt/utf8",
      segments: cleaned ? [{ text: cleaned }] : [],
      warnings: [],
    };
  }
}

const PARSERS: Record<SupportedFormat, DocumentParser> = {
  pdf: new PdfParser(),
  docx: new DocxParser(),
  txt: new TxtParser(),
};

export function getParser(format: SupportedFormat): DocumentParser {
  return PARSERS[format];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) return String.fromCodePoint(parseInt(code.slice(2), 16));
    if (code.startsWith("#")) return String.fromCodePoint(parseInt(code.slice(1), 10));
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<\/(p|li|tr|h[1-6])>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/t[dh]>/gi, "\t")
      .replace(/<[^>]+>/g, ""),
  );
}

/** Split mammoth HTML output into sections keyed by the nearest heading. */
export function splitHtmlByHeadings(html: string): TextSegment[] {
  const parts = html.split(/(?=<h[1-6][^>]*>)/i);
  const segments: TextSegment[] = [];
  for (const part of parts) {
    const heading = part.match(/^<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
    const section = heading ? cleanExtractedText(htmlToText(heading[1] ?? "")) : undefined;
    const text = cleanExtractedText(htmlToText(part));
    if (text) segments.push({ text, section: section || undefined });
  }
  return segments;
}
