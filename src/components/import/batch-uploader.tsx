"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { FileUp, Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { type UploadLimits } from "./upload-transport";
import { uploadOneFile } from "./upload-client";

type FileProgress = {
  name: string;
  pct: number;
  status: "pending" | "uploading" | "done" | "error";
  error?: string;
  detail?: string;
};

export function BatchUploader({
  batchId,
  maxFileMb,
  maxZipMb,
  proxyMb,
}: {
  batchId: string;
  maxFileMb: number;
  maxZipMb: number;
  proxyMb: number;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [drag, setDrag] = useState(false);
  const [limits, setLimits] = useState<UploadLimits>({
    maxFileMb,
    maxZipMb,
    proxyMb,
    chunkMb: 4,
  });
  const [filesProgress, setFilesProgress] = useState<FileProgress[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/import-batches/uploads")
      .then((r) => r.json())
      .then((data) => {
        if (data?.maxZipMb) {
          setLimits({
            maxFileMb: data.maxFileMb ?? maxFileMb,
            maxZipMb: data.maxZipMb ?? maxZipMb,
            proxyMb: data.proxyMb ?? proxyMb,
            chunkMb: data.chunkMb ?? 4,
          });
        }
      })
      .catch(() => undefined);
  }, [maxFileMb, maxZipMb, proxyMb]);

  const upload = useCallback(
    async (list: FileList | File[]) => {
      const files = Array.from(list);
      if (!files.length) return;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;

      setError(null);
      setSummary(null);
      setBusy(true);
      setFilesProgress(
        files.map((f) => ({ name: f.name, pct: 0, status: "pending" })),
      );

      const parts: string[] = [];
      let hadError = false;

      for (let i = 0; i < files.length; i++) {
        const file = files[i]!;
        setFilesProgress((prev) =>
          prev.map((p, idx) =>
            idx === i
              ? { ...p, status: "uploading", pct: 0, detail: "Preparando…" }
              : p,
          ),
        );
        const result = await uploadOneFile(
          batchId,
          file,
          limits,
          (pct, detail) => {
            setFilesProgress((prev) =>
              prev.map((p, idx) => (idx === i ? { ...p, pct, detail } : p)),
            );
          },
          ac.signal,
        );
        if (result.ok) {
          parts.push(`${file.name}: ${result.summary ?? "ok"}`);
          setFilesProgress((prev) =>
            prev.map((p, idx) =>
              idx === i
                ? { ...p, status: "done", pct: 100, detail: undefined }
                : p,
            ),
          );
        } else {
          hadError = true;
          parts.push(`${file.name}: pendiente`);
          setFilesProgress((prev) =>
            prev.map((p, idx) =>
              idx === i
                ? {
                    ...p,
                    status: "error",
                    error: result.error,
                    detail: undefined,
                  }
                : p,
            ),
          );
        }
      }

      setBusy(false);
      setSummary(parts.join(" · "));
      if (hadError) {
        setError(
          "Algunos archivos no terminaron. Volvé a elegir el mismo archivo para reanudar sin duplicar lo ya enviado.",
        );
      }
      router.refresh();
    },
    [batchId, limits, router],
  );

  return (
    <div className="space-y-3">
      <div
        className={cn(
          "rounded-2xl border border-dashed p-8 text-center transition-colors",
          drag ? "border-teal bg-teal-soft/30" : "border-muted-foreground/30",
        )}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
        }}
      >
        <FileUp className="text-muted-foreground mx-auto mb-2 size-8" />
        <p className="text-sm font-medium">
          Arrastrá PDF, DOCX, TXT, PPTX, PNG/JPG o un ZIP
        </p>
        <p className="text-muted-foreground mt-1 text-xs">
          Hasta {limits.maxFileMb} MB por documento · ZIP hasta{" "}
          {limits.maxZipMb} MB. Podés cerrar esta pestaña cuando termine la
          transferencia; el procesamiento sigue en segundo plano.
        </p>
        <div className="mt-4 flex justify-center gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            <Upload className="size-4" /> Elegir archivos
          </Button>
          {busy && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                abortRef.current?.abort();
                setBusy(false);
              }}
            >
              Pausar
            </Button>
          )}
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          accept=".pdf,.docx,.txt,.md,.pptx,.png,.jpg,.jpeg,.zip"
          onChange={(e) => e.target.files && void upload(e.target.files)}
        />
      </div>
      {filesProgress.length > 0 && (
        <ul className="space-y-1.5 text-sm">
          {filesProgress.map((f) => (
            <li key={f.name} className="rounded-lg border px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{f.name}</span>
                <span className="text-muted-foreground shrink-0 text-xs">
                  {f.status === "uploading" && (
                    <span className="inline-flex items-center gap-1">
                      <Loader2 className="size-3 animate-spin" /> {f.pct}%
                    </span>
                  )}
                  {f.status === "done" && "listo"}
                  {f.status === "pending" && "en cola"}
                  {f.status === "error" && (
                    <span className="text-destructive">reintentar</span>
                  )}
                </span>
              </div>
              {f.status === "uploading" && (
                <div className="bg-muted mt-2 h-1.5 overflow-hidden rounded-full">
                  <div
                    className="bg-teal h-full transition-all"
                    style={{ width: `${f.pct}%` }}
                  />
                </div>
              )}
              {f.detail && f.status === "uploading" && (
                <p className="text-muted-foreground mt-1 text-[11px]">
                  {f.detail}
                </p>
              )}
              {f.error && (
                <p className="text-destructive mt-1 text-xs">{f.error}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-destructive text-sm">{error}</p>}
      {summary && !error && <p className="text-success text-sm">{summary}</p>}
    </div>
  );
}
