"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { CheckCircle2, FileUp, Upload, XCircle } from "lucide-react";
import { Bar } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const selectClass = "border-input bg-background h-9 w-full rounded-md border px-2.5 text-sm";
type Option = { value: string; label: string };

/**
 * New VERSION of an existing document: real upload to /api/documents (Supabase Storage +
 * ingestion job) with the actual transfer progress. New material is loaded in the Asistente.
 */
export function UploadForm({
  productId,
  marketId,
  documentTypes,
  confidentialityLevels,
  documentId,
  maxMb,
  onDone,
}: {
  productId: string;
  marketId: string;
  documentTypes?: Option[];
  confidentialityLevels?: Option[];
  documentId: string;
  maxMb: number;
  onDone?: () => void;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    const data = new FormData(e.currentTarget);
    if (!file || file.size === 0) return setError("Selecciona un archivo");
    if (file.size > maxMb * 1024 * 1024) return setError(`El archivo supera ${maxMb} MB`);
    data.set("file", file);
    setProgress(0);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/documents");
    xhr.upload.onprogress = (ev) => ev.lengthComputable && setProgress(Math.round((ev.loaded / ev.total) * 100));
    xhr.onerror = () => {
      setProgress(null);
      setError("Error de red al cargar el archivo");
    };
    xhr.onload = () => {
      setProgress(null);
      let body: { error?: string; documentId?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* non-JSON error */
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        setError(body.error ?? "No se pudo cargar el documento");
        return;
      }
      formRef.current?.reset();
      setFile(null);
      setSuccess("Documento cargado. El procesamiento comenzó en segundo plano.");
      onDone?.();
      if (!documentId && body.documentId) router.push(`/gerente/conocimiento/${body.documentId}`);
      else router.refresh();
    };
    xhr.send(data);
  }

  const uploading = progress !== null;
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="marketId" value={marketId} />
      {documentId && <input type="hidden" name="documentId" value={documentId} />}
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className={cn(
          "hover:border-teal flex w-full cursor-pointer flex-col items-center rounded-xl border-2 border-dashed p-6 text-center transition",
          file && "border-teal bg-teal-soft",
        )}
      >
        <FileUp className="text-teal size-8" />
        <div className="mt-2 text-sm font-semibold">{file ? file.name : "Seleccionar archivo"}</div>
        <div className="text-muted-foreground text-xs">PDF, DOCX o TXT · máx. {maxMb} MB</div>
      </button>
      <input
        ref={inputRef}
        type="file"
        aria-label="Archivo"
        className="sr-only"
        accept=".pdf,.docx,.txt,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
      />
      {!documentId && documentTypes && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="title">Título</Label>
            <Input id="title" name="title" required minLength={3} maxLength={300} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="documentType">Tipo de documento</Label>
              <select id="documentType" name="documentType" required className={selectClass} defaultValue="">
                <option value="" disabled>
                  Selecciona…
                </option>
                {documentTypes.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            {confidentialityLevels && (
              <div className="space-y-1.5">
                <Label htmlFor="confidentiality">Confidencialidad</Label>
                <select id="confidentiality" name="confidentiality" required className={selectClass} defaultValue="">
                  <option value="" disabled>
                    Selecciona…
                  </option>
                  {confidentialityLevels.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <p className="text-muted-foreground text-xs">
            El texto de documentos públicos o internos se envía a OpenAI para proponer fichas. Los confidenciales solo se procesan
            localmente mientras no exista autorización interna.
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="description">Descripción (opcional)</Label>
            <Textarea id="description" name="description" maxLength={2000} rows={2} />
          </div>
        </>
      )}
      {uploading && (
        <div className="space-y-1" aria-live="polite">
          <div className="text-muted-foreground flex justify-between text-xs">
            <span>Subiendo archivo…</span>
            <span>{progress}%</span>
          </div>
          <Bar value={progress ?? 0} />
        </div>
      )}
      {error && (
        <div role="alert" className="bg-destructive-soft text-destructive flex gap-2 rounded-xl p-3 text-xs">
          <XCircle className="size-4 shrink-0" />
          {error}
        </div>
      )}
      {success && (
        <div role="status" className="bg-success-soft flex gap-2 rounded-xl p-3 text-xs">
          <CheckCircle2 className="text-success size-4 shrink-0" />
          {success}
        </div>
      )}
      <Button type="submit" disabled={uploading || !file}>
        <Upload className="size-4" />
        {uploading ? "Cargando…" : documentId ? "Cargar nueva versión" : "Cargar documento"}
      </Button>
    </form>
  );
}
