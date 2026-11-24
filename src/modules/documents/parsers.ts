import JSZip from "jszip";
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
  /** When true, pipeline should mark needs_attention (no usable text extractor). */
  needsAttention?: boolean;
}

export type SupportedFormat = "pdf" | "docx" | "txt" | "pptx" | "png" | "jpg";

export const FORMAT_MIME: Record<SupportedFormat, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  png: "image/png",
  jpg: "image/jpeg",
};

/** Formats that can yield text without OCR. */
export const TEXT_EXTRACTABLE: SupportedFormat[] = ["pdf", "docx", "txt", "pptx"];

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
  } else if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    detected = "png";
  } else if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    detected = "jpg";
  } else if (data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04) {
    // ZIP container: DOCX / PPTX
    if (data.includes(Buffer.from("word/document.xml"))) detected = "docx";
    else if (data.includes(Buffer.from("ppt/slides/"))) detected = "pptx";
  } else if (isProbablyUtf8Text(data)) {
    detected = "txt";
  }

  if (!detected) {
    throw new DomainError(
      "UNSUPPORTED_FORMAT",
      "Formato no admitido. Se aceptan PDF, DOCX, TXT, PPTX, PNG y JPG.",
    );
  }
  const expectedExt: Record<SupportedFormat, string[]> = {
    pdf: ["pdf"],
    docx: ["docx"],
    txt: ["txt", "text", "md"],
    pptx: ["pptx"],
    png: ["png"],
    jpg: ["jpg", "jpeg"],
  };
  if (!expectedExt[detected].includes(ext)) {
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
      warnings.push(`${emptyPages} página(s) sin texto extraíble (posiblemente imágenes; OCR no disponible).`);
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

/** Best-effort slide text from PPTX XML (no layout/chart interpretation). */
class PptxParser implements DocumentParser {
  readonly format = "pptx" as const;
  async parse(data: Buffer): Promise<ParsedDocument> {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(data);
    } catch {
      throw new DomainError("VALIDATION", "No se pudo leer el PPTX");
    }
    const slideNames = Object.keys(zip.files)
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)/i)?.[1] ?? 0);
        const nb = Number(b.match(/slide(\d+)/i)?.[1] ?? 0);
        return na - nb;
      });
    const segments: TextSegment[] = [];
    const warnings: string[] = [
      "Extracción PPTX limitada a texto de diapositivas; gráficos y valores visuales no se interpretan como exactos.",
    ];
    for (const name of slideNames) {
      const xml = await zip.files[name]!.async("string");
      const texts = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => m[1] ?? "");
      const text = cleanExtractedText(texts.join(" "));
      const page = Number(name.match(/slide(\d+)/i)?.[1] ?? segments.length + 1);
      if (text) segments.push({ text, page, section: `Diapositiva ${page}` });
    }
    return {
      format: "pptx",
      extractor: "pptx/jszip-xml",
      segments,
      pageCount: slideNames.length,
      warnings,
      needsAttention: segments.length === 0,
    };
  }
}

class ImageStubParser implements DocumentParser {
  constructor(readonly format: "png" | "jpg") {}
  async parse(_data: Buffer): Promise<ParsedDocument> {
    return {
      format: this.format,
      extractor: "image/none",
      segments: [],
      warnings: ["Imagen sin OCR configurado. Requiere atención humana o un proveedor OCR."],
      needsAttention: true,
    };
  }
}

const PARSERS: Record<SupportedFormat, DocumentParser> = {
  pdf: new PdfParser(),
  docx: new DocxParser(),
  txt: new TxtParser(),
  pptx: new PptxParser(),
  png: new ImageStubParser("png"),
  jpg: new ImageStubParser("jpg"),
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
