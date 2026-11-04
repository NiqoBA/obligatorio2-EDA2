"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const selectClass = "border-input h-8 w-full rounded-lg border bg-transparent px-2.5 text-sm";

/** Upload a new document, or a new version when `documentId` is provided. */
export function UploadForm({
  productId,
  marketId,
  documentTypes,
  confidentialityLevels,
  documentId,
  maxMb,
}: {
  productId: string;
  marketId: string;
  documentTypes?: { value: string; label: string }[];
  confidentialityLevels?: { value: string; label: string }[];
  documentId?: string;
  maxMb: number;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    const data = new FormData(e.currentTarget);
    const file = data.get("file");
    if (!(file instanceof File) || file.size === 0) return setError("Selecciona un archivo");
    if (file.size > maxMb * 1024 * 1024) return setError(`El archivo supera ${maxMb} MB`);
    setPending(true);
    try {
      const res = await fetch("/api/documents", { method: "POST", body: data });
      const body = (await res.json().catch(() => ({}))) as { error?: string; documentId?: string };
      if (!res.ok) {
        setError(body.error ?? "No se pudo cargar el documento");
        return;
      }
      formRef.current?.reset();
      setSuccess("Documento cargado. El procesamiento comenzó en segundo plano.");
      if (!documentId && body.documentId) router.push(`/documents/${body.documentId}`);
      else router.refresh();
    } catch {
      setError("Error de red al cargar el archivo");
    } finally {
      setPending(false);
    }
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="marketId" value={marketId} />
      {documentId && <input type="hidden" name="documentId" value={documentId} />}
      {!documentId && documentTypes && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="title">Título</Label>
            <Input id="title" name="title" required minLength={3} maxLength={300} />
          </div>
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
              <p className="text-muted-foreground text-xs">
                El texto de documentos públicos o internos se envía a OpenAI para proponer fichas. Los confidenciales solo se
                procesan localmente mientras no exista autorización interna.
              </p>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="description">Descripción (opcional)</Label>
            <Textarea id="description" name="description" maxLength={2000} rows={2} />
          </div>
        </>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="file">Archivo (PDF, DOCX o TXT · máx. {maxMb} MB)</Label>
        <Input id="file" name="file" type="file" accept=".pdf,.docx,.txt,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document" required />
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {success && (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? "Cargando…" : documentId ? "Cargar nueva versión" : "Cargar documento"}
      </Button>
    </form>
  );
}
