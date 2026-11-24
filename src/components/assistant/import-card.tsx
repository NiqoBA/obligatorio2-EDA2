"use client";

import { AudiencePicker } from "@/components/audience-picker";
import type { AudienceChoice } from "@/modules/assistant/contracts";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, FileText, Loader2, PackagePlus, RotateCcw, X } from "lucide-react";
import {
  type CardActionResult,
  markImportFileAction,
  prepareImportBatchAction,
  retryFailedImportAction,
  startImportAction,
  updateImportParamsAction,
} from "@/app/(app)/gerente/asistente/actions";
import { uploadOneFile } from "@/components/import/upload-client";
import type { UploadLimits } from "@/components/import/upload-transport";
import { Bar, Pill } from "@/components/kit";
import { Button, buttonVariants } from "@/components/ui/button";
import { ACCEPTED_IMPORT_EXT, type ImportArtifactView } from "@/modules/assistant/contracts";
import { type ImportAction, importGuidance } from "@/modules/assistant/import-guidance";
import { fileFor, formatBytes, registerFile } from "./file-registry";

type Transfer = { status: "uploading" | "error"; pct: number; detail?: string; error?: string };

const CONF_OPTIONS = [
  { value: "public", label: "Pública" },
  { value: "internal", label: "Interna" },
  { value: "confidential", label: "Confidencial" },
] as const;

const FINISHED = ["ready_for_consolidation", "consolidating", "pending_review", "completed", "failed", "cancelled"];
const STEP_TONE = {
  complete_data: "bg-warning-soft",
  add_files: "bg-warning-soft",
  transfer: "bg-teal-soft/40",
  resume_transfer: "bg-warning-soft",
  start: "bg-teal-soft/40",
  start_blocked: "bg-warning-soft",
  processing: "bg-muted",
  done_cards: "bg-success-soft",
  done_zero: "bg-muted",
  failed: "bg-destructive-soft",
  cancelled: "bg-muted",
} as const;

export function ImportCard({
  view,
  onChange,
  limits,
  autoTransfer = false,
}: {
  view: ImportArtifactView;
  onChange: (v: ImportArtifactView) => void;
  limits: UploadLimits;
  /** The manager already confirmed the transfer in the task form: start it once, right away. */
  autoTransfer?: boolean;
}) {
  const [transfers, setTransfers] = useState<Record<string, Transfer>>({});
  const [busy, setBusy] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmCost, setConfirmCost] = useState<number | null>(null);
  const [, force] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  /** Synchronous guard: two clicks in the same tick must not start two transfers / starts. */
  const lockRef = useRef(false);
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const apply = useCallback(
    (r: CardActionResult) => {
      if (r.ok) {
        onChange(r.artifact as ImportArtifactView);
        return r.artifact as ImportArtifactView;
      }
      setError(r.error);
      return null;
    },
    [onChange],
  );

  const files = view.files.filter((f) => !f.removed);
  const pendingFiles = files.filter((f) => !f.uploaded);
  const batch = view.batch;
  const started = !!batch && !batch.acceptsFiles;
  // Plan mode: the upload is finished only once it is integrated (the plan is updated last).
  const finished = !!batch && (view.plan ? ["completed", "failed", "cancelled"] : FINISHED).includes(batch.status);

  // Real progress: poll the batch while the worker is processing (also after a reload).
  useEffect(() => {
    if (!batch || !started || finished) return;
    let stop = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/assistant/artifacts/${view.id}`, { cache: "no-store" });
        if (res.ok && !stop) onChange((await res.json()) as ImportArtifactView);
      } catch {
        /* next tick */
      }
    };
    const t = setInterval(tick, 4000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [batch, started, finished, view.id, onChange]);

  const transfer = useCallback(
    async (batchId: string) => {
      const ac = new AbortController();
      abortRef.current = ac;
      setBusy(true);
      setError(null);
      let failed = 0;
      for (const f of viewRef.current.files.filter((x) => !x.removed && !x.uploaded)) {
        const file = fileFor(f.localId);
        if (!file) continue;
        setTransfers((t) => ({ ...t, [f.localId]: { status: "uploading", pct: 0, detail: "Preparando…" } }));
        const r = await uploadOneFile(
          batchId,
          file,
          limits,
          (pct, detail) => setTransfers((t) => ({ ...t, [f.localId]: { status: "uploading", pct, detail } })),
          ac.signal,
        );
        if (r.ok) {
          setTransfers((t) => {
            const next = { ...t };
            delete next[f.localId];
            return next;
          });
          const marked = await markImportFileAction(view.id, f.localId, "uploaded");
          apply(marked);
        } else {
          failed++;
          setTransfers((t) => ({ ...t, [f.localId]: { status: "error", pct: 0, error: r.error } }));
        }
        if (ac.signal.aborted) break;
      }
      setBusy(false);
      if (failed) setError("Algunos archivos no terminaron. Tocá «Reanudar»: la carga sigue desde donde quedó, sin duplicar.");
    },
    [apply, limits, view.id],
  );

  const locked = (fn: () => Promise<void>) => {
    if (lockRef.current) return;
    lockRef.current = true;
    start(async () => {
      try {
        await fn();
      } finally {
        lockRef.current = false;
      }
    });
  };

  const transferAll = () =>
    locked(async () => {
      setError(null);
      const v = view.batch ? view : apply(await prepareImportBatchAction(view.id));
      if (v?.batch) await transfer(v.batch.id);
    });

  const startProcessing = (confirm: boolean) =>
    locked(async () => {
      setError(null);
      const r = await startImportAction(view.id, confirm);
      if (!r.ok && r.details?.requiresConfirmation) {
        setConfirmCost(Number(r.details.estimatedAiCostUsd ?? 0));
        return;
      }
      setConfirmCost(null);
      apply(r);
    });

  const retryFailed = () =>
    locked(async () => {
      setError(null);
      apply(await retryFailedImportAction(view.id));
    });

  const saveParams = (params: { title?: string; confidentiality?: string | null; audience?: AudienceChoice | null }) =>
    start(async () => {
      apply(await updateImportParamsAction(view.id, params));
    });

  const reattach = (localId: string, expected: { name: string; size: number }, list: FileList | null) => {
    const file = list?.[0];
    if (!file) return;
    if (file.name !== expected.name || file.size !== expected.size) {
      setError(`Elegí el mismo archivo «${expected.name}» (${formatBytes(expected.size)}) para reanudar sin duplicar.`);
      return;
    }
    registerFile(localId, file);
    setError(null);
    force((n) => n + 1);
  };

  // Task confirmed («Crear lote y transferir»): transfer the files held by this tab once.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoTransfer || autoStarted.current || !view.batch || !view.batch.acceptsFiles) return;
    if (!view.files.some((f) => !f.removed && !f.uploaded && fileFor(f.localId))) return;
    const t = setTimeout(() => {
      if (autoStarted.current) return;
      autoStarted.current = true;
      transferAll();
    }, 0);
    return () => clearTimeout(t);
  });

  const availablePending = pendingFiles.filter((f) => fileFor(f.localId));
  const missingLocal = pendingFiles.filter((f) => !fileFor(f.localId));
  // Same rule the server uses for the chat; the browser adds what only it knows.
  const guide = importGuidance(view, {
    missingLocal: missingLocal.map((f) => f.localId),
    failed: Object.entries(transfers)
      .filter(([, t]) => t.status === "error")
      .map(([id]) => id),
    transferring: busy,
  });

  const renderAction = (a: ImportAction, variant: "default" | "outline") => {
    if (a.kind === "open_batch" || a.kind === "review_cards" || a.kind === "authorize") {
      return (
        <Link key={a.kind} href={a.href} className={buttonVariants({ size: "sm", variant })}>
          {a.kind === "open_batch" && <ExternalLink className="size-3.5" aria-hidden />} {a.label}
        </Link>
      );
    }
    if (a.kind === "transfer" || a.kind === "resume") {
      return (
        <Button key={a.kind} size="sm" variant={variant} onClick={transferAll} disabled={pending || busy || availablePending.length === 0}>
          {busy ? "Transfiriendo…" : pending && !batch ? "Creando el lote…" : a.label}
        </Button>
      );
    }
    if (a.kind === "start") {
      return confirmCost == null ? (
        <Button key={a.kind} size="sm" variant={variant} onClick={() => startProcessing(false)} disabled={pending || busy}>
          {pending ? "Encolando…" : a.label}
        </Button>
      ) : null;
    }
    return (
      <Button key={a.kind} size="sm" variant={variant} onClick={retryFailed} disabled={pending}>
        {pending ? "Encolando…" : a.label}
      </Button>
    );
  };
  const statusPill = batch
    ? {
        tone: finished ? (batch.status === "failed" ? ("danger" as const) : ("success" as const)) : started ? ("info" as const) : ("muted" as const),
        label: batch.statusLabel,
      }
    : { tone: "muted" as const, label: "Preparando" };
  const done = batch ? Math.min(batch.completedCount, batch.itemCount) : 0;

  return (
    <article className="bg-card shadow-card w-full space-y-3 rounded-2xl border p-4" data-artifact={view.id} aria-label="Lote de importación">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-muted-foreground flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase">
            <PackagePlus className="text-teal size-3.5" aria-hidden /> Lote de importación · {view.scope.productName} · {view.scope.marketCode}
          </p>
          <h3 className="mt-0.5 font-semibold break-words">{batch?.title || view.params.title || "Sin nombre"}</h3>
        </div>
        <Pill tone={statusPill.tone}>{statusPill.label}</Pill>
      </header>

      {!batch && (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className="block">
            <span className="text-muted-foreground mb-1 block text-[11px] font-medium">Nombre del lote</span>
            <input
              key={`t-${view.revision}`}
              defaultValue={view.params.title}
              onBlur={(e) => e.target.value.trim() !== view.params.title && saveParams({ title: e.target.value })}
              className="border-input bg-background w-full rounded-lg border px-2.5 py-1.5 text-sm"
              placeholder={`Ej.: Documentación de ${view.scope.productName}`}
            />
          </label>
          <fieldset>
            <legend className="text-muted-foreground mb-1 block text-[11px] font-medium">Confidencialidad</legend>
            <div className="flex flex-wrap gap-1" role="radiogroup">
              {CONF_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={view.params.confidentiality === o.value}
                  disabled={pending}
                  onClick={() => saveParams({ confidentiality: o.value })}
                  className={
                    view.params.confidentiality === o.value
                      ? "bg-teal text-primary-foreground rounded-full px-3 py-1 text-xs font-semibold"
                      : "bg-muted hover:bg-muted/70 rounded-full px-3 py-1 text-xs"
                  }
                >
                  {o.label}
                </button>
              ))}
            </div>
          </fieldset>
          <AudiencePicker value={view.params.audience} onChange={(audience) => saveParams({ audience })} disabled={pending} />
        </div>
      )}

      {view.params.confidentiality === "confidential" && !batch && (
        <p className="bg-warning-soft rounded-xl p-2.5 text-xs">
          Confidencial: el contenido no se envía a OpenAI sin una autorización registrada para este lote. Sin ella, el pipeline
          extrae el texto pero no genera fichas.{" "}
          Podés registrarla en la pantalla del lote una vez creado.
        </p>
      )}

      {!started && (
        <ul className="space-y-1.5" aria-label="Archivos del lote">
          {files.map((f) => {
            const t = transfers[f.localId];
            const local = !!fileFor(f.localId);
            return (
              <li key={f.localId} className="rounded-xl border px-3 py-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <FileText className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                    <span className="truncate font-medium">{f.name}</span>
                    <span className="text-muted-foreground shrink-0 text-xs">{formatBytes(f.size)}</span>
                  </span>
                  <span className="shrink-0 text-xs">
                    {f.uploaded ? (
                      <span className="text-success inline-flex items-center gap-1">
                        <CheckCircle2 className="size-3.5" aria-hidden /> Transferido
                      </span>
                    ) : t?.status === "uploading" ? (
                      <span className="text-muted-foreground inline-flex items-center gap-1">
                        <Loader2 className="size-3 animate-spin" aria-hidden /> {t.pct}%
                      </span>
                    ) : t?.status === "error" ? (
                      <span className="text-destructive">Interrumpido</span>
                    ) : local ? (
                      <span className="text-muted-foreground">Pendiente</span>
                    ) : (
                      <span className="text-warning">Volvé a adjuntarlo</span>
                    )}
                  </span>
                </div>
                {t?.status === "uploading" && (
                  <div className="mt-1.5">
                    <Bar value={t.pct} />
                    {t.detail && <p className="text-muted-foreground mt-1 text-[11px]">{t.detail}</p>}
                  </div>
                )}
                {t?.error && <p className="text-destructive mt-1 text-xs">{t.error}</p>}
                {!f.uploaded && !local && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                    <label className={buttonVariants({ size: "xs", variant: "outline" })}>
                      <RotateCcw className="size-3" aria-hidden /> Elegir «{f.name}»
                      <input
                        type="file"
                        className="sr-only"
                        accept={ACCEPTED_IMPORT_EXT.join(",")}
                        onChange={(e) => reattach(f.localId, f, e.target.files)}
                      />
                    </label>
                    <span className="text-muted-foreground">La página se recargó: el archivo no quedó en el navegador.</span>
                  </div>
                )}
                {!f.uploaded && !busy && t?.status !== "uploading" && (
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground mt-1 inline-flex items-center gap-1 text-[11px]"
                    onClick={() => start(async () => void apply(await markImportFileAction(view.id, f.localId, "removed")))}
                  >
                    <X className="size-3" aria-hidden /> Quitar del lote
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {batch && started && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              {done}/{batch.itemCount} documentos procesados
              {batch.needsAttentionCount + batch.failedCount > 0 && ` · ${batch.needsAttentionCount + batch.failedCount} requieren atención`}
              {batch.duplicateCount > 0 && ` · ${batch.duplicateCount} duplicados`}
            </span>
            <span className="text-muted-foreground inline-flex items-center gap-1 text-xs">
              {!finished && <Loader2 className="size-3 animate-spin" aria-hidden />}
              {finished ? "Terminado" : "Sigue en segundo plano aunque cierres el navegador"}
            </span>
          </div>
          <Bar value={batch.itemCount ? (done / batch.itemCount) * 100 : 0} />
          {view.plan ? (
            <div className="space-y-2 text-sm" data-plan-mode>
              <p>
                {batch.status === "completed"
                  ? "Material integrado en la base de conocimiento del producto y plan actualizado. No hace falta revisar fichas: revisá el plan."
                  : batch.status === "consolidating" || batch.status === "ready_for_consolidation"
                    ? "Integrando todo el material: se unen duplicados, se detectan contradicciones y se arma el plan."
                    : "Leyendo cada documento con sus citas."}
              </p>
              {batch.status === "completed" && (
                <a href="/gerente/asistente/tarea?tipo=plan" className={buttonVariants({ size: "sm" })}>
                  Ver el plan de capacitación
                </a>
              )}
            </div>
          ) : (
          <p className="text-sm">
            Propuestas de fichas generadas por el pipeline: <strong>{batch.cardsGenerated}</strong>
            {batch.cardsGenerated > 0 && " (pendientes de revisión, sin publicar)"}
          </p>
          )}
          {!view.plan && batch.cards.length > 0 && (
            <ul className="space-y-1" aria-label="Fichas generadas">
              {batch.cards.map((c) => (
                <li key={c.id}>
                  <Link
                    href={c.href}
                    className="hover:bg-muted flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-sm"
                  >
                    <span className="min-w-0 truncate">{c.title}</span>
                    <Pill tone={c.status === "approved" ? "success" : "warning"}>
                      {c.status === "pending_review" ? "Pendiente de revisión" : c.status === "approved" ? "Aprobada" : c.status}
                    </Pill>
                  </Link>
                </li>
              ))}
              {batch.cardsGenerated > batch.cards.length && (
                <li className="text-muted-foreground text-xs">…y {batch.cardsGenerated - batch.cards.length} más en Fichas.</li>
              )}
            </ul>
          )}
          <details className="text-xs">
            <summary className="text-muted-foreground cursor-pointer">Ver estado por documento</summary>
            <ul className="mt-1.5 space-y-1">
              {batch.items.map((i) => (
                <li key={i.id} className="flex flex-wrap justify-between gap-2 rounded-lg border px-2 py-1">
                  <span className="min-w-0 truncate">{i.filename}</span>
                  <span className="text-muted-foreground">{i.stageLabel}</span>
                  {i.detail && (i.stage === "needs_attention" || i.stage === "failed") && (
                    <span className="text-muted-foreground w-full text-[11px]">{i.detail}</span>
                  )}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}

      <div className={`${STEP_TONE[guide.step]} flex gap-2 rounded-xl p-2.5 text-xs`} role="status" data-step={guide.step}>
        {guide.step === "done_cards" ? (
          <CheckCircle2 className="text-success size-4 shrink-0" aria-hidden />
        ) : guide.step === "processing" ? (
          <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
        ) : (
          <AlertTriangle className="text-warning size-4 shrink-0" aria-hidden />
        )}
        <div className="space-y-1">
          <p className="font-semibold">{guide.title}</p>
          <p>{guide.message}</p>
        </div>
      </div>

      {view.plan && !started && (
        <div
          data-plan-budget
          role={view.plan.over || view.plan.near ? "alert" : undefined}
          className={cn("rounded-xl p-2.5 text-xs", view.plan.over ? "bg-destructive-soft text-destructive" : view.plan.near ? "bg-warning-soft" : "bg-muted")}
        >
          <p>
            Costo estimado de IA de esta carga: <strong>~USD {view.plan.estimateUsd.toFixed(2)}</strong> (lectura de documentos, integración y armado del plan).
          </p>
          <p className="mt-1">
            Este mes: USD {view.plan.spentThisMonthUsd.toFixed(2)}
            {view.plan.monthlyCapUsd != null ? ` de un tope de USD ${view.plan.monthlyCapUsd.toFixed(2)}` : " (sin tope mensual)"}.
            {view.plan.over
              ? " Se alcanzó el tope: no se puede procesar hasta el mes próximo o hasta subir el tope."
              : view.plan.near
                ? " Con esta carga te acercás al tope mensual."
                : ""}
          </p>
        </div>
      )}

      {error && (
        <p role="alert" className="bg-destructive-soft text-destructive rounded-xl p-2.5 text-xs">
          {error}
        </p>
      )}

      {confirmCost != null && (
        <div className="bg-warning-soft space-y-2 rounded-xl p-2.5 text-xs" role="alert">
          <p>
            El procesamiento puede costar ~USD {confirmCost.toFixed(2)} en IA. Confirmalo para encolar el lote.
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => startProcessing(true)} disabled={pending}>
              Confirmar e iniciar
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmCost(null)} disabled={pending}>
              Cancelar
            </Button>
          </div>
        </div>
      )}

      <footer className="flex flex-wrap items-center gap-2 border-t pt-3">
        {guide.primary && renderAction(guide.primary, "default")}
        {guide.secondary.map((a) => renderAction(a, "outline"))}
        {busy && (
          <Button size="sm" variant="outline" onClick={() => abortRef.current?.abort()}>
            Pausar
          </Button>
        )}
        {batch &&
          ![guide.primary, ...guide.secondary].some((a) => a?.kind === "open_batch") && (
            <Link href={batch.href} className={buttonVariants({ size: "sm", variant: "ghost" })}>
              <ExternalLink className="size-3.5" aria-hidden /> Ver procesamiento
            </Link>
          )}
      </footer>
    </article>
  );
}
