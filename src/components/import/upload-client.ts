/**
 * Client transport for import uploads (shared by the batch screen and the manager assistant).
 * Picks proxy vs resumable automatically; resumable uploads keep their state in localStorage so
 * re-selecting the same file after an interruption continues where it stopped.
 */
import {
  clearResumeState,
  friendlyUploadError,
  loadResumeState,
  maxBytesForFile,
  saveResumeState,
  shouldUseResumableUpload,
  type UploadLimits,
} from "./upload-transport";

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

async function uploadViaProxy(
  batchId: string,
  file: File,
  onProgress: (pct: number) => void,
): Promise<{
  ok: boolean;
  error?: string;
  summary?: string;
  useResumable?: boolean;
}> {
  return new Promise((resolve) => {
    const fd = new FormData();
    fd.append("files", file);
    const xhr = new XMLHttpRequest();
    xhr.open(
      "PUT",
      `/api/import-batches?batchId=${encodeURIComponent(batchId)}`,
    );
    xhr.upload.onprogress = (ev) =>
      ev.lengthComputable &&
      onProgress(Math.round((ev.loaded / ev.total) * 100));
    xhr.onerror = () =>
      resolve({ ok: false, error: "Error de red. Reintentá." });
    xhr.onload = () => {
      let body: {
        error?: string;
        code?: string;
        results?: {
          ok: boolean;
          duplicate?: boolean;
          needsAttention?: boolean;
        }[];
      } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status === 413 || body.code === "USE_DIRECT_UPLOAD") {
        resolve({ ok: false, useResumable: true });
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        resolve({ ok: false, error: friendlyUploadError(body.error) });
        return;
      }
      const ok =
        body.results?.filter((r) => r.ok && !r.needsAttention).length ?? 0;
      const attn = body.results?.filter((r) => r.needsAttention).length ?? 0;
      const dup = body.results?.filter((r) => r.duplicate).length ?? 0;
      resolve({
        ok: true,
        summary: `${ok} agregados · ${attn} con atención · ${dup} duplicados`,
      });
    };
    xhr.send(fd);
  });
}

async function uploadResumable(
  batchId: string,
  file: File,
  onProgress: (pct: number, detail?: string) => void,
  signal: AbortSignal,
): Promise<{ ok: boolean; error?: string; summary?: string }> {
  const prior = loadResumeState(batchId, file.name, file.size);

  const initRes = await fetch("/api/import-batches/uploads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      batchId,
      filename: file.name,
      sizeBytes: file.size,
      contentType: file.type || undefined,
      resumeUploadId: prior?.uploadId,
    }),
    signal,
  });
  const initBody = await initRes.json().catch(() => ({}));
  if (!initRes.ok) {
    clearResumeState(batchId, file.name, file.size);
    return { ok: false, error: friendlyUploadError(initBody.error) };
  }

  const uploadId = initBody.uploadId as string;
  const mode = initBody.mode as "signed" | "chunked";
  const chunkSize = Number(initBody.chunkSize);
  const signedUrl = initBody.signedUrl as string | undefined;
  let nextMissing =
    typeof initBody.nextMissing === "number"
      ? (initBody.nextMissing as number)
      : Array.isArray(initBody.received) && initBody.received.length
        ? Math.max(...(initBody.received as number[])) + 1
        : 0;

  saveResumeState({
    uploadId,
    batchId,
    filename: file.name,
    sizeBytes: file.size,
    chunkSize,
    nextChunk: nextMissing ?? 0,
    updatedAt: Date.now(),
  });

  try {
    if (mode === "signed" && signedUrl) {
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", signedUrl);
        xhr.setRequestHeader(
          "Content-Type",
          file.type || "application/octet-stream",
        );
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable)
            onProgress(Math.round((ev.loaded / ev.total) * 90), "Subiendo…");
        };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) resolve();
          else reject(new Error("No se pudo completar la transferencia"));
        };
        xhr.onerror = () => reject(new Error("Error de red. Reintentá."));
        signal.addEventListener("abort", () => {
          xhr.abort();
          reject(new Error("Carga cancelada"));
        });
        xhr.send(file);
      });
      onProgress(95, "Registrando documentos…");
    } else {
      const total = Math.ceil(file.size / chunkSize);
      const startAt = Math.max(0, nextMissing ?? 0);
      if (startAt > 0)
        onProgress(
          Math.round((startAt / total) * 90),
          `Reanudando desde ${startAt}/${total}…`,
        );

      for (let i = startAt; i < total; i++) {
        if (signal.aborted) throw new Error("Carga cancelada");
        const blob = file.slice(
          i * chunkSize,
          Math.min((i + 1) * chunkSize, file.size),
        );
        let attempt = 0;
        for (;;) {
          attempt++;
          try {
            const res = await fetch(
              `/api/import-batches/uploads/chunk?uploadId=${encodeURIComponent(uploadId)}&index=${i}`,
              {
                method: "PUT",
                body: blob,
                headers: { "Content-Type": "application/octet-stream" },
                signal,
              },
            );
            if (res.ok) {
              const body = await res.json().catch(() => ({}));
              if (typeof body.nextMissing === "number")
                nextMissing = body.nextMissing;
              break;
            }
            const err = await res.json().catch(() => ({}));
            if (attempt >= 5)
              throw new Error(
                friendlyUploadError(err.error) || `Error en el tramo ${i + 1}`,
              );
            await sleep(400 * attempt);
          } catch (e) {
            if (signal.aborted) throw e;
            if (attempt >= 5) throw e;
            await sleep(400 * attempt);
          }
        }
        saveResumeState({
          uploadId,
          batchId,
          filename: file.name,
          sizeBytes: file.size,
          chunkSize,
          nextChunk: i + 1,
          updatedAt: Date.now(),
        });
        onProgress(
          Math.round(((i + 1) / total) * 90),
          `Subiendo… ${i + 1}/${total}`,
        );
      }
      onProgress(92, "Procesando archivo…");
    }

    let completeAttempt = 0;
    let completeBody: {
      error?: string;
      results?: {
        ok: boolean;
        duplicate?: boolean;
        needsAttention?: boolean;
      }[];
    } = {};
    for (;;) {
      completeAttempt++;
      const completeRes = await fetch("/api/import-batches/uploads", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadId, batchId }),
        signal,
      });
      completeBody = await completeRes.json().catch(() => ({}));
      if (completeRes.ok) break;
      if (completeAttempt >= 3) {
        // Keep resume state so finalize can be retried after re-selecting the file.
        return {
          ok: false,
          error:
            friendlyUploadError(completeBody.error) ||
            "No se pudo registrar el archivo",
        };
      }
      await sleep(800 * completeAttempt);
    }

    clearResumeState(batchId, file.name, file.size);
    onProgress(100, "Listo");
    const results = completeBody.results ?? [];
    const ok = results.filter((r) => r.ok && !r.needsAttention).length;
    const attn = results.filter((r) => r.needsAttention).length;
    const dup = results.filter((r) => r.duplicate).length;
    return {
      ok: true,
      summary: `${ok} agregados · ${attn} con atención · ${dup} duplicados`,
    };
  } catch (e) {
    // Do NOT abort server session on network errors — allows resume.
    if (signal.aborted) {
      return { ok: false, error: "Carga cancelada" };
    }
    return {
      ok: false,
      error: friendlyUploadError(e instanceof Error ? e.message : undefined),
    };
  }
}

export async function uploadOneFile(
  batchId: string,
  file: File,
  limits: UploadLimits,
  onProgress: (pct: number, detail?: string) => void,
  signal: AbortSignal,
): Promise<{ ok: boolean; error?: string; summary?: string }> {
  const maxBytes = maxBytesForFile(file, limits);
  if (file.size > maxBytes) {
    const isZip = file.name.toLowerCase().endsWith(".zip");
    return {
      ok: false,
      error: isZip
        ? `El archivo supera el máximo permitido (${limits.maxZipMb} MB)`
        : `El archivo supera el máximo permitido (${limits.maxFileMb} MB)`,
    };
  }

  // Automatic transport: ZIP / large → resumable; small → proxy (with silent fallback).
  if (shouldUseResumableUpload(file, limits.proxyMb)) {
    return uploadResumable(batchId, file, onProgress, signal);
  }

  const proxy = await uploadViaProxy(batchId, file, onProgress);
  if (proxy.useResumable) {
    return uploadResumable(batchId, file, onProgress, signal);
  }
  return proxy;
}

/** Server limits (falls back to the given defaults when the request fails). */
export async function fetchUploadLimits(
  fallback: UploadLimits,
): Promise<UploadLimits> {
  try {
    const data = await (await fetch("/api/import-batches/uploads")).json();
    if (!data?.maxZipMb) return fallback;
    return {
      maxFileMb: data.maxFileMb ?? fallback.maxFileMb,
      maxZipMb: data.maxZipMb ?? fallback.maxZipMb,
      proxyMb: data.proxyMb ?? fallback.proxyMb,
      chunkMb: data.chunkMb ?? fallback.chunkMb,
    };
  } catch {
    return fallback;
  }
}
