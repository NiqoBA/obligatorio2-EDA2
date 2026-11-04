import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getEnv } from "@/lib/env";
import { isDomainError } from "@/lib/errors";
import { CONFIDENTIALITY_LABEL, DOCUMENT_TYPE_LABEL, formatBytes, formatDate } from "@/lib/labels";
import { can } from "@/modules/auth/permissions";
import { getDocumentDetail } from "@/modules/documents/service";
import { reprocessAction } from "../../actions";
import { UploadForm } from "../upload-form";

const STAGE_LABEL: Record<string, string> = {
  queued: "En cola",
  extracting_text: "Extrayendo texto",
  chunking: "Fragmentando",
  ai_extraction: "Extracción con IA",
  saving_proposals: "Guardando propuestas",
  completed: "Completado",
};

export default async function DocumentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActorOrRedirect();
  if (!can(actor, "documents:read")) notFound();
  const detail = await getDocumentDetail(actor, id).catch((e) => {
    if (isDomainError(e) && ["NOT_FOUND", "FORBIDDEN"].includes(e.code)) notFound();
    throw e;
  });
  const { document: doc, versions, cards, references } = detail;
  const inProgress = versions.some((v) => ["uploaded", "processing"].includes(v.status));

  return (
    <div className="space-y-6">
      <div>
        <Link href="/documents" className="text-muted-foreground text-sm hover:underline">
          ← Documentos
        </Link>
        <h1 className="mt-1 text-xl font-semibold">{doc.title}</h1>
        <p className="text-muted-foreground text-sm">
          {DOCUMENT_TYPE_LABEL[doc.documentType]} · {CONFIDENTIALITY_LABEL[doc.confidentiality]} · cargado {formatDate(doc.createdAt)}
        </p>
        {doc.description && <p className="mt-2 text-sm">{doc.description}</p>}
      </div>
      <AutoRefresh active={inProgress} />

      <section className="space-y-3">
        <h2 className="font-medium">Versiones y procesamiento</h2>
        {versions.map((v) => {
          const job = v.jobs[0];
          const result = (job?.result ?? {}) as Record<string, unknown>;
          return (
            <Card key={v.id}>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  Versión {v.versionNumber} <StatusBadge kind="version" value={v.status} />
                  {v.id === doc.currentVersionId && <span className="text-muted-foreground text-xs">(vigente)</span>}
                </CardTitle>
                <CardDescription>
                  {v.originalFilename} · {formatBytes(v.sizeBytes)} · subido por {v.uploadedBy} · {formatDate(v.createdAt)}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <dl className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
                  <Dt label="Páginas" value={v.pageCount ?? "—"} />
                  <Dt label="Fragmentos" value={v.chunkCount} />
                  <Dt label="Extractor" value={v.extractor ?? "—"} />
                  <Dt label="SHA-256" value={<code className="text-xs">{v.sha256.slice(0, 12)}…</code>} />
                </dl>
                {v.statusDetail && (
                  <Alert>
                    <AlertDescription>{v.statusDetail}</AlertDescription>
                  </Alert>
                )}
                {job && (
                  <div className="text-muted-foreground space-y-1 text-xs">
                    <p>
                      Último procesamiento: <StatusBadge kind="job" value={job.status} /> · etapa{" "}
                      {STAGE_LABEL[job.stage?.split(" ")[0] ?? ""] ?? job.stage ?? "—"}
                      {job.stage?.includes("/") ? ` (${job.stage.split(" ")[1]})` : ""} · intento {job.attempts}/{job.maxAttempts}
                    </p>
                    {job.lastError && <p className="text-destructive">Error: {job.lastError}</p>}
                    {"cardsKept" in result && (
                      <p>
                        IA: {String(result.cardsProposed)} propuestas → {String(result.cardsKept)} conservadas;{" "}
                        {String(result.cardsDiscardedNoEvidence)} descartadas sin evidencia verificable;{" "}
                        {String(result.evidenceRejected)} citas no encontradas literalmente en el documento.
                      </p>
                    )}
                  </div>
                )}
                {can(actor, "documents:reprocess") && ["failed", "text_only", "uploaded"].includes(v.status) && job?.status !== "running" && job?.status !== "queued" && (
                  <ActionForm action={reprocessAction} submitLabel="Reprocesar" variant="outline">
                    <input type="hidden" name="versionId" value={v.id} />
                    <input type="hidden" name="documentId" value={doc.id} />
                  </ActionForm>
                )}
              </CardContent>
            </Card>
          );
        })}
      </section>

      <section className="space-y-2">
        <h2 className="font-medium">Propuestas de fichas generadas ({cards.length})</h2>
        {cards.length === 0 ? (
          <p className="text-muted-foreground text-sm">Ninguna todavía.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {cards.map((c) => (
              <li key={c.cardId} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <Link href={`/cards/${c.cardId}`} className="hover:underline">
                  {c.title}
                </Link>
                <StatusBadge kind="card" value={c.status} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="font-medium">Referencias encontradas en el documento ({references.length})</h2>
        {references.length === 0 ? (
          <p className="text-muted-foreground text-sm">Ninguna.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {references.map((r) => (
              <li key={r.id}>
                {r.citationText} {r.doi && <span className="text-muted-foreground">· DOI {r.doi}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {can(actor, "documents:upload") && !doc.archivedAt && (
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle className="text-base">Cargar nueva versión</CardTitle>
            <CardDescription>Las versiones anteriores y sus fichas se conservan para trazabilidad.</CardDescription>
          </CardHeader>
          <CardContent>
            <UploadForm productId={doc.productId} marketId={doc.marketId} documentId={doc.id} maxMb={getEnv().MAX_UPLOAD_MB} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Dt({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
