import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, BookMarked, CheckCircle2, CircleDot, FileText, Layers, XCircle } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
import { Page, PageHeader, Panel, PanelTitle, Pill } from "@/components/kit";
import { ConfidentialityBadge, StatusBadge } from "@/components/status-badge";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getEnv } from "@/lib/env";
import { isDomainError } from "@/lib/errors";
import { DOCUMENT_TYPE_LABEL, formatBytes, formatDate } from "@/lib/labels";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { can } from "@/modules/auth/permissions";
import { getDocumentDetail } from "@/modules/documents/service";
import { reprocessAction } from "../../../actions";
import { UploadForm } from "../upload-form";
import { alignRecordScope } from "@/lib/scope";

/** Real pipeline stages, in order, as recorded by the ingestion job. */
const PIPELINE = [
  { key: "queued", label: "En cola" },
  { key: "extracting_text", label: "Extracción de texto" },
  { key: "chunking", label: "Fragmentación" },
  { key: "ai_extraction", label: "Extracción con IA" },
  { key: "saving_proposals", label: "Propuestas guardadas" },
  { key: "completed", label: "Completado" },
];

export default async function DocumentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActorOrRedirect();
  if (!can(actor, "documents:read")) notFound();
  const detail = await getDocumentDetail(actor, id).catch((e) => {
    if (isDomainError(e) && ["NOT_FOUND", "FORBIDDEN"].includes(e.code)) notFound();
    throw e;
  });
  const { document: doc, versions, cards, references } = detail;
  await alignRecordScope(actor, doc);
  const inProgress = versions.some((v) => ["uploaded", "processing"].includes(v.status));

  return (
    <Page className="max-w-5xl">
      <Link href={routes.knowledge} className="text-muted-foreground hover:text-foreground mb-4 inline-flex items-center gap-1.5 text-sm">
        <ArrowLeft className="size-4" />
        Conocimiento
      </Link>
      <PageHeader
        eyebrow="Documento"
        title={doc.title}
        desc={
          <span className="flex flex-wrap items-center gap-2">
            {DOCUMENT_TYPE_LABEL[doc.documentType]} · cargado {formatDate(doc.createdAt)}
            <ConfidentialityBadge value={doc.confidentiality} />
          </span>
        }
      />
      {doc.description && <p className="-mt-3 mb-5 text-sm">{doc.description}</p>}
      <AutoRefresh active={inProgress} />

      <div className="mt-3 space-y-5">
        {versions.map((v) => {
          const job = v.jobs[0];
          const result = (job?.result ?? {}) as Record<string, unknown>;
          const stageKey = job?.stage?.split(" ")[0] ?? (v.status === "uploaded" ? "queued" : undefined);
          const stageIdx = PIPELINE.findIndex((p) => p.key === stageKey);
          const failed = job?.status === "failed" || v.status === "failed";
          return (
            <Panel key={v.id}>
              <PanelTitle
                icon={<Layers className="text-teal size-4" />}
                action={
                  <div className="flex items-center gap-2">
                    {v.id === doc.currentVersionId && <Pill tone="teal">Vigente</Pill>}
                    <StatusBadge kind="version" value={v.status} />
                  </div>
                }
              >
                Versión {v.versionNumber}
              </PanelTitle>
              <p className="text-muted-foreground -mt-2 text-xs">
                {v.originalFilename} · {formatBytes(v.sizeBytes)} · subido por {v.uploadedBy} · {formatDate(v.createdAt)}
              </p>

              {job && (
                <div className="mt-4 flex flex-wrap items-center gap-2" aria-label="Etapas del procesamiento">
                  {PIPELINE.map((p, i) => {
                    const done = job.status === "succeeded" || i < stageIdx;
                    const current = i === stageIdx && job.status !== "succeeded";
                    return (
                      <div
                        key={p.key}
                        className={cn(
                          "flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs",
                          done && "border-success/40 bg-success-soft",
                          current && !failed && "border-teal bg-teal-soft",
                          current && failed && "border-destructive bg-destructive-soft",
                        )}
                      >
                        {done ? (
                          <CheckCircle2 className="text-success size-3.5" />
                        ) : current && failed ? (
                          <XCircle className="text-destructive size-3.5" />
                        ) : (
                          <CircleDot className={cn("size-3.5", current ? "text-teal" : "text-muted-foreground")} />
                        )}
                        {p.label}
                        {current && job.stage?.includes("/") && <span className="text-muted-foreground">({job.stage.split(" ")[1]})</span>}
                      </div>
                    );
                  })}
                </div>
              )}

              <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Metric label="Páginas" value={v.pageCount ?? "—"} />
                <Metric label="Fragmentos" value={v.chunkCount} />
                <Metric label="Extractor" value={v.extractor ?? "—"} />
                <Metric label="Intentos" value={job ? `${job.attempts}/${job.maxAttempts}` : "—"} />
              </dl>

              {v.statusDetail && <div className="bg-warning-soft mt-4 rounded-xl p-3 text-xs">{v.statusDetail}</div>}
              {job?.lastError && <div className="bg-destructive-soft text-destructive mt-3 rounded-xl p-3 text-xs">Error: {job.lastError}</div>}
              {"cardsKept" in result && (
                <div className="bg-muted/60 mt-3 rounded-xl p-3 text-xs">
                  <div className="font-semibold">Resultado de la extracción</div>
                  <div className="text-muted-foreground mt-1">
                    {String(result.cardsProposed)} propuestas → {String(result.cardsKept)} conservadas ·{" "}
                    {String(result.cardsDiscardedNoEvidence)} descartadas sin cita del documento · {String(result.evidenceRejected)} citas
                    no encontradas literalmente
                    {result.embeddedInstructionsDetected ? " · se detectaron instrucciones incrustadas (ignoradas)" : ""}
                  </div>
                </div>
              )}
              {can(actor, "documents:reprocess") &&
                ["failed", "text_only", "uploaded"].includes(v.status) &&
                job?.status !== "running" &&
                job?.status !== "queued" && (
                  <div className="mt-4">
                    <ActionForm action={reprocessAction} submitLabel="Reprocesar" variant="outline">
                      <input type="hidden" name="versionId" value={v.id} />
                      <input type="hidden" name="documentId" value={doc.id} />
                    </ActionForm>
                  </div>
                )}
            </Panel>
          );
        })}

        <div className="grid gap-5 lg:grid-cols-2">
          <Panel>
            <PanelTitle icon={<FileText className="text-teal size-4" />}>Fichas propuestas ({cards.length})</PanelTitle>
            {cards.length === 0 ? (
              <p className="text-muted-foreground text-sm">Ninguna todavía.</p>
            ) : (
              <ul className="space-y-2">
                {cards.map((c) => (
                  <li key={c.cardId}>
                    <Link
                      href={routes.cardReview(c.cardId)}
                      className="hover:border-teal flex items-center justify-between gap-3 rounded-lg border p-2.5 text-sm transition"
                    >
                      <span className="truncate">{c.title}</span>
                      <StatusBadge kind="card" value={c.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel>
            <PanelTitle icon={<BookMarked className="text-teal size-4" />}>Referencias encontradas ({references.length})</PanelTitle>
            {references.length === 0 ? (
              <p className="text-muted-foreground text-sm">Ninguna.</p>
            ) : (
              <ul className="text-muted-foreground space-y-2 text-xs">
                {references.map((r) => (
                  <li key={r.id} className="border-teal border-l-2 pl-2">
                    {r.citationText} {r.doi && <span>· DOI {r.doi}</span>}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        {can(actor, "documents:upload") && !doc.archivedAt && (
          <Panel className="max-w-lg">
            <PanelTitle>Cargar nueva versión</PanelTitle>
            <p className="text-muted-foreground -mt-2 mb-4 text-xs">Las versiones anteriores y sus fichas se conservan para trazabilidad.</p>
            <UploadForm productId={doc.productId} marketId={doc.marketId} documentId={doc.id} maxMb={getEnv().MAX_UPLOAD_MB} />
          </Panel>
        )}
      </div>
    </Page>
  );
}

function Metric({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="bg-muted/50 rounded-xl p-3">
      <dt className="text-muted-foreground text-[11px]">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-semibold">{value}</dd>
    </div>
  );
}
