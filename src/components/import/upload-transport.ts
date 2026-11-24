/**
 * Client-side transport selection for import uploads.
 * Managers never choose a method — this picks proxy vs resumable automatically.
 */

export type UploadLimits = {
  maxFileMb: number;
  maxZipMb: number;
  proxyMb: number;
  chunkMb: number;
};

/** ZIP or anything over the proxy budget must use resumable chunks. */
export function shouldUseResumableUpload(file: { name: string; size: number }, proxyMb: number): boolean {
  if (file.name.toLowerCase().endsWith(".zip")) return true;
  return file.size > proxyMb * 1024 * 1024;
}

export function maxBytesForFile(file: { name: string }, limits: Pick<UploadLimits, "maxFileMb" | "maxZipMb">): number {
  return (file.name.toLowerCase().endsWith(".zip") ? limits.maxZipMb : limits.maxFileMb) * 1024 * 1024;
}

export type ResumeState = {
  uploadId: string;
  batchId: string;
  filename: string;
  sizeBytes: number;
  chunkSize: number;
  /** Highest contiguous chunk index received (exclusive) — i.e. next to send. */
  nextChunk: number;
  updatedAt: number;
};

const resumeKey = (batchId: string, filename: string, sizeBytes: number) =>
  `sg.import.resume:${batchId}:${filename}:${sizeBytes}`;

export function loadResumeState(batchId: string, filename: string, sizeBytes: number): ResumeState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(resumeKey(batchId, filename, sizeBytes));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ResumeState;
    if (parsed.uploadId && parsed.batchId === batchId && parsed.sizeBytes === sizeBytes) return parsed;
  } catch {
    /* ignore */
  }
  return null;
}

export function saveResumeState(state: ResumeState): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(resumeKey(state.batchId, state.filename, state.sizeBytes), JSON.stringify(state));
  } catch {
    /* quota / private mode */
  }
}

export function clearResumeState(batchId: string, filename: string, sizeBytes: number): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(resumeKey(batchId, filename, sizeBytes));
  } catch {
    /* ignore */
  }
}

/** Map technical backend messages to manager-friendly copy. */
export function friendlyUploadError(message: string | undefined): string {
  if (!message) return "No se pudo cargar el archivo";
  if (/proxy|directa\/reanudable|USE_DIRECT|Carga demasiado grande/i.test(message)) {
    return "No se pudo completar la transferencia. Reintentá; la carga se reanuda automáticamente.";
  }
  return message;
}
