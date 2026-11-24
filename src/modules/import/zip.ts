/**
 * Safe ZIP expansion for import batches.
 * Guards: path traversal, zip bombs, entry count, nested depth, executables.
 */
import JSZip from "jszip";
import { getEnv } from "@/lib/env";
import { DomainError } from "@/lib/errors";

const BLOCKED_EXT = new Set([
  "exe",
  "bat",
  "cmd",
  "com",
  "msi",
  "scr",
  "js",
  "mjs",
  "cjs",
  "sh",
  "ps1",
  "dll",
  "so",
  "dylib",
  "jar",
  "apk",
  "dmg",
  "pkg",
  "iso",
]);

const ALLOWED_EXT = new Set(["pdf", "docx", "txt", "text", "md", "pptx", "png", "jpg", "jpeg", "zip"]);

export type ZipEntryFile = {
  filename: string;
  relativePath: string;
  data: Buffer;
};

/** Reject path traversal patterns in ZIP entry names (call before trusting the path). */
export function assertSafeZipEntryName(rawName: string): void {
  const n = rawName.replace(/\\/g, "/");
  if (n.includes("..") || n.startsWith("/") || /^[a-zA-Z]:/.test(n)) {
    throw new DomainError("VALIDATION", `Entrada ZIP insegura (path traversal): ${rawName}`);
  }
}

function normalizeEntryPath(name: string): string {
  assertSafeZipEntryName(name);
  return name.replace(/\\/g, "/").replace(/^\/+/, "");
}

function extOf(path: string): string {
  return (path.split(".").pop() ?? "").toLowerCase();
}

function depthOf(path: string): number {
  return path.split("/").filter(Boolean).length;
}

export type ZipExpandSkipped = { relativePath: string; reason: string; sizeBytes?: number };

export type ZipExpandResult = {
  files: ZipEntryFile[];
  skipped: ZipExpandSkipped[];
};

/**
 * Expand a ZIP buffer into allowed document files.
 * Nested ZIPs are expanded one level only (depth limit).
 * Security failures (traversal, bombs, executables) abort the whole archive.
 * Per-entry size / unsupported format → skipped (caller may record NEEDS_ATTENTION).
 */
export async function expandZipSafe(
  data: Buffer,
  opts: { maxDepth?: number; prefix?: string; maxFileBytes?: number } = {},
): Promise<ZipEntryFile[]> {
  const result = await expandZipSafeDetailed(data, opts);
  if (result.skipped.length > 0 && result.files.length === 0) {
    throw new DomainError("VALIDATION", result.skipped[0]!.reason);
  }
  return result.files;
}

/** Same guards as expandZipSafe, but returns skipped entries instead of failing the batch. */
export async function expandZipSafeDetailed(
  data: Buffer,
  opts: { maxDepth?: number; prefix?: string; maxFileBytes?: number } = {},
): Promise<ZipExpandResult> {
  const env = getEnv();
  const maxEntries = env.IMPORT_BATCH_MAX_ZIP_ENTRIES;
  const maxUncompressed = env.IMPORT_BATCH_MAX_UNCOMPRESSED_MB * 1024 * 1024;
  const maxFileBytes = opts.maxFileBytes ?? env.IMPORT_BATCH_MAX_FILE_MB * 1024 * 1024;
  const maxDepth = opts.maxDepth ?? 2;
  const prefix = opts.prefix ?? "";

  // Compressed container itself must respect ZIP size budget (when known).
  if (data.length > env.IMPORT_BATCH_MAX_ZIP_MB * 1024 * 1024) {
    throw new DomainError(
      "VALIDATION",
      `El ZIP supera el máximo configurado (${env.IMPORT_BATCH_MAX_ZIP_MB} MB).`,
    );
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data, { checkCRC32: true });
  } catch {
    throw new DomainError("VALIDATION", "No se pudo leer el ZIP (archivo corrupto o no válido).");
  }

  const names = Object.keys(zip.files).filter((n) => !zip.files[n]!.dir);
  if (names.length > maxEntries) {
    throw new DomainError("VALIDATION", `El ZIP supera el máximo de ${maxEntries} entradas.`);
  }

  const out: ZipEntryFile[] = [];
  const skipped: ZipExpandSkipped[] = [];
  let uncompressed = 0;

  for (const rawName of names) {
    // Reject traversal using the archive's raw name (JSZip may normalize ../ away).
    if (rawName.includes("..") || rawName.startsWith("/") || rawName.includes("\\..")) {
      throw new DomainError("VALIDATION", `Entrada ZIP insegura (path traversal): ${rawName}`);
    }
    const relativePath = normalizeEntryPath(prefix ? `${prefix}/${rawName}` : rawName);
    if (depthOf(relativePath) > 8) {
      throw new DomainError("VALIDATION", `Ruta demasiado profunda en ZIP: ${relativePath}`);
    }
    const ext = extOf(relativePath);
    if (BLOCKED_EXT.has(ext)) {
      throw new DomainError("VALIDATION", `Tipo no permitido en ZIP: .${ext} (${relativePath})`);
    }
    if (!ALLOWED_EXT.has(ext)) {
      skipped.push({
        relativePath,
        reason: `Formato no admitido: .${ext || "(sin extensión)"}`,
      });
      continue;
    }

    const entry = zip.files[rawName]!;
    // Compressed size heuristic when available
    const meta = entry as unknown as { _data?: { uncompressedSize?: number; compressedSize?: number } };
    const declared = meta._data?.uncompressedSize;
    if (declared != null && declared > maxUncompressed) {
      throw new DomainError("VALIDATION", "El ZIP excede el límite de tamaño descomprimido (posible ZIP bomb).");
    }
    if (declared != null && declared > maxFileBytes && ext !== "zip") {
      skipped.push({
        relativePath,
        reason: `Supera el máximo por documento (${Math.round(maxFileBytes / 1024 / 1024)} MB)`,
        sizeBytes: declared,
      });
      // Still count toward bomb budget using declared size without extracting.
      uncompressed += declared;
      if (uncompressed > maxUncompressed) {
        throw new DomainError("VALIDATION", "Tamaño descomprimido acumulado supera el límite configurado.");
      }
      continue;
    }

    const buf = Buffer.from(await entry.async("uint8array"));
    uncompressed += buf.length;
    if (uncompressed > maxUncompressed) {
      throw new DomainError("VALIDATION", "Tamaño descomprimido acumulado supera el límite configurado.");
    }
    // Compression ratio bomb check
    if (data.length > 0 && uncompressed / data.length > 100 && uncompressed > 50 * 1024 * 1024) {
      throw new DomainError("VALIDATION", "Ratio de compresión sospechoso (posible ZIP bomb).");
    }

    if (ext === "zip") {
      if (maxDepth <= 1) {
        throw new DomainError("VALIDATION", `ZIP anidado no permitido más allá de la profundidad máxima: ${relativePath}`);
      }
      const nested = await expandZipSafeDetailed(buf, {
        maxDepth: maxDepth - 1,
        prefix: relativePath.replace(/\.zip$/i, ""),
        maxFileBytes,
      });
      out.push(...nested.files);
      skipped.push(...nested.skipped);
      continue;
    }

    if (buf.length > maxFileBytes) {
      skipped.push({
        relativePath,
        reason: `Supera el máximo por documento (${Math.round(maxFileBytes / 1024 / 1024)} MB)`,
        sizeBytes: buf.length,
      });
      continue;
    }

    const filename = relativePath.split("/").pop() || relativePath;
    out.push({ filename, relativePath, data: buf });
  }

  return { files: out, skipped };
}
