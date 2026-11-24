import Link from "next/link";
import { notFound } from "next/navigation";
import {
  applyConsolidationQueueAction,
  authorizeEmbeddingsAction,
  enqueueSemanticConsolidationAction,
  enqueueSemanticEmbeddingsAction,
  revokeEmbeddingsAction,
  authorizeBatchAiAction,
  cancelBatchAction,
  conflictScanAction,
  consolidateBatchAction,
  enqueueBatchAiReprocessAction,
  proposeCurriculumFromBatchAction,
  refreshBatchAiEstimateAction,
  resolveConflictAction,
  retryFailedConsolidationAction,
  reviewConsolidationAction,
} from "@/app/(app)/import-actions";
import { ActionForm } from "@/components/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
import { RetryItemUploader } from "@/components/import/retry-item-uploader";
import { Page, PageHeader, Panel, PanelTitle, Pill, Stat } from "@/components/kit";
import { buttonVariants } from "@/components/ui/button";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { DomainError } from "@/lib/errors";
import { assistantTaskHref } from "@/modules/assistant/contracts";
import { can } from "@/modules/auth/permissions";
import { estimateBatchAiReprocess, getBatchAiSpend } from "@/modules/import/ai-reprocess";
import { getImportBatchDetail } from "@/modules/import/batch-service";
import { describeConsolidationEffect } from "@/modules/import/consolidation-queue-plan";
import { previewBatchQueue } from "@/modules/import/consolidation-queue";
import { USAGE_SUGGESTION_LABEL } from "@/modules/import/semantic-consolidation-plan";
import { previewSemanticConsolidation } from "@/modules/import/semantic-consolidation";
import { alignRecordScope } from "@/lib/scope";

export default async function ImportBatchDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "documents:read")) notFound();
  const { id } = await params;
  let detail;
  try {
    detail = await getImportBatchDetail(actor, id);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const { batch, items, consolidations, conflicts, consolidationProgress } = detail;
  // The batch's own product × market (catalog names for the texts below).
  const here = (await alignRecordScope(actor, batch))!.current;
  const queuePreview = consolidations.length > 0 ? await previewBatchQueue(actor, batch.id) : null;
  const semantic =
    consolidations.length > 0 && !["uploading", "queued", "processing", "consolidating"].includes(batch.status)
      ? await previewSemanticConsolidation(actor, batch.id)
      : null;
  const pendingQueueChanges = queuePreview
    ? queuePreview.summary.originalsToRetire + queuePreview.duplicates.filter((d) => d.decision === "retire").length
    : 0;
  const inProgress = ["uploading", "queued", "processing", "consolidating"].includes(batch.status);
  const canUpload = ["draft", "uploading"].includes(batch.status) && can(actor, "documents:upload");
  const canReprocessAi = can(actor, "documents:reprocess");
  const aiEstimate = canReprocessAi ? await estimateBatchAiReprocess(actor, batch.id).catch(() => null) : null;
  const aiSpend = canReprocessAi ? await getBatchAiSpend(batch.id).catch(() => null) : null;
  const run = consolidationProgress?.run ?? null;
  const groups = consolidationProgress?.groups ?? [];
  const groupCounts = {
    total: groups.length,
    pending: groups.filter((g) => g.status === "pending" || g.status === "processing").length,
    completed: groups.filter((g) => g.status === "completed").length,
    failed: groups.filter((g) => g.status === "failed").length,
    deferred: groups.filter((g) => g.status === "deferred_budget").length,
    skipped: groups.filter((g) => g.status === "skipped").length,
  };
  const canConsolidate =
    ["processing", "ready_for_consolidation", "pending_review", "consolidating"].includes(batch.status) &&
    can(actor, "cards:edit");

  return (
    <Page>
      <PageHeader
        eyebrow="Lote de importación"
        title={batch.title}
        desc={`Producto/mercado fijados al crear el lote · ${items.length} archivo(s)`}
        actions={
          <Link href="/gerente/conocimiento/importar" className={buttonVariants({ variant: "outline" })}>
            Todos los lotes
          </Link>
        }
      />
      <AutoRefresh active={inProgress} />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Estado" value={batch.status} />
        <Stat label="Completados" value={`${batch.completedCount}/${batch.itemCount}`} />
        <Stat label="Duplicados" value={batch.duplicateCount} />
        <Stat label="Atención / error" value={`${batch.needsAttentionCount} / ${batch.failedCount}`} />
      </div>

      {canReprocessAi && aiEstimate && (
        <Panel className="mb-5 space-y-3 text-sm">
          <PanelTitle>Extracción IA (documentos ya importados)</PanelTitle>
          <p className="text-muted-foreground text-xs">
            Reutiliza texto y fragmentos existentes. No re-sube archivos. Las fichas quedan en revisión — no se
            publican ni alimentan al coach hasta su aprobación.
          </p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Elegibles" value={aiEstimate.eligibleCount} />
            <Stat label="Pend. OCR" value={aiEstimate.skippedOcrCount} />
            <Stat label="Ventanas est." value={aiEstimate.totalWindows} />
            <Stat label="Costo est." value={`USD ${aiEstimate.estCostUsd.toFixed(2)}`} />
          </div>
          <p className="text-muted-foreground text-[11px]">
            Proveedor {aiEstimate.provider} · modelo {aiEstimate.model} · tarifas config. USD{" "}
            {aiEstimate.rates.inputUsdPer1M}/1M in · {aiEstimate.rates.outputUsdPer1M}/1M out · ~"
            {Math.round(aiEstimate.estInputTokens / 1000)}k in / {Math.round(aiEstimate.estOutputTokens / 1000)}k out
          </p>
          {aiEstimate.largeDocuments.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium">Documentos más grandes (dominan el costo)</p>
              <ul className="text-muted-foreground space-y-0.5 text-[11px]">
                {aiEstimate.largeDocuments.map((d) => (
                  <li key={d.versionId}>
                    {d.filename} · {(d.chars / 1000).toFixed(0)}k chars · {d.windows} ventanas · ~USD{" "}
                    {d.estCostUsd.toFixed(2)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {aiSpend && aiSpend.invocations > 0 && (
            <p className="text-xs">
              Consumo registrado en este lote: {aiSpend.invocations} llamadas · {aiSpend.inputTokens} in /{" "}
              {aiSpend.outputTokens} out · ~USD {aiSpend.estCostUsd.toFixed(2)}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <ActionForm action={refreshBatchAiEstimateAction} submitLabel="Actualizar estimación" pendingLabel="…">
              <input type="hidden" name="batchId" value={batch.id} />
            </ActionForm>
          </div>

          {!batch.aiExternalAuthorizedAt ? (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 space-y-2">
              <p className="text-xs font-medium">Autorización por lote (recomendado)</p>
              <p className="text-muted-foreground text-[11px]">
                No se activa el flag global <code>AI_CONFIDENTIAL_PROCESSING_APPROVED</code>. Solo este lote podrá
                enviar contenido confidencial a OpenAI. Archivos siguen privados en Storage.
              </p>
              <ActionForm
                action={authorizeBatchAiAction}
                submitLabel="Registrar autorización OpenAI para este lote"
                pendingLabel="Registrando…"
              >
                <input type="hidden" name="batchId" value={batch.id} />
                <label className="mt-2 block text-[11px]">
                  Finalidad
                  <input
                    name="purpose"
                    required
                    defaultValue={`Extracción de propuestas de fichas educativas a partir de documentos de ${here.productName} ya importados (${here.marketName}), sin publicación automática.`}
                    className="border-input bg-background mt-1 w-full rounded-lg border px-2 py-1.5 text-sm"
                  />
                </label>
                <label className="mt-2 block text-[11px]">
                  Alcance
                  <textarea
                    name="scope"
                    required
                    rows={3}
                    defaultValue={`${aiEstimate.eligibleCount} documentos text_only con chunks en lote ${batch.id}; excluye ${aiEstimate.skippedOcrCount} pendientes de OCR; no incluye otros productos/mercados/organizaciones.`}
                    className="border-input bg-background mt-1 w-full rounded-lg border px-2 py-1.5 text-sm"
                  />
                </label>
                <label className="mt-2 block text-[11px]">
                  Presupuesto máximo USD (opcional)
                  <input
                    name="budgetUsd"
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder={aiEstimate.estCostUsd.toFixed(2)}
                    className="border-input bg-background mt-1 w-full rounded-lg border px-2 py-1.5 text-sm"
                  />
                </label>
                <label className="mt-2 block text-[11px]">
                  Notas
                  <input
                    name="notes"
                    defaultValue={`Autorización comunicada por el responsable del proyecto SouthGenetics para ${here.productName} ${here.marketName}.`}
                    className="border-input bg-background mt-1 w-full rounded-lg border px-2 py-1.5 text-sm"
                  />
                </label>
                <label className="mt-2 flex items-start gap-2 text-[11px]">
                  <input type="checkbox" name="acknowledgeExternalTransfer" value="true" required className="mt-0.5" />
                  <span>
                    Confirmo que contenido marcado como confidencial de este lote se enviará a OpenAI para generar
                    propuestas de fichas (sin publicar).
                  </span>
                </label>
              </ActionForm>
            </div>
          ) : (
            <div className="rounded-xl border border-teal/30 bg-teal-soft/20 p-3 space-y-2">
              <p className="text-xs font-medium">Autorización registrada</p>
              <p className="text-muted-foreground text-[11px]">
                Proveedor: {batch.aiExternalProvider} ·{" "}
                {batch.aiExternalAuthorizedAt
                  ? new Date(batch.aiExternalAuthorizedAt).toLocaleString("es-UY")
                  : "—"}
                {batch.aiBudgetUsd != null ? ` · presupuesto USD ${batch.aiBudgetUsd.toFixed(2)}` : ""}
              </p>
              <p className="text-muted-foreground text-[11px]">{batch.aiExternalPurpose}</p>
              {aiEstimate.eligibleCount > 0 && (
                <ActionForm
                  action={enqueueBatchAiReprocessAction}
                  submitLabel={`Encolar extracción IA (${aiEstimate.eligibleCount} docs · ~USD ${aiEstimate.estCostUsd.toFixed(2)})`}
                  pendingLabel="Encolando…"
                >
                  <input type="hidden" name="batchId" value={batch.id} />
                  <input type="hidden" name="confirmEstimatedCostUsd" value={aiEstimate.estCostUsd.toFixed(4)} />
                  <label className="mt-2 flex items-start gap-2 text-[11px]">
                    <input type="checkbox" name="confirmAiCost" value="true" required className="mt-0.5" />
                    <span>
                      Confirmo el costo estimado (~USD {aiEstimate.estCostUsd.toFixed(2)}) y el inicio del
                      reprocesamiento sin re-subir archivos.
                    </span>
                  </label>
                </ActionForm>
              )}
            </div>
          )}
        </Panel>
      )}

      {canUpload && (
        <Panel className="mb-5 flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-muted-foreground">
            {items.some((i) => i.stage === "uploaded")
              ? "El lote tiene archivos sin procesar. Sumá archivos o iniciá el procesamiento (genera las propuestas de fichas) desde el Asistente."
              : "El lote todavía no tiene archivos. Cargalos desde el Asistente."}
          </p>
          <a href={assistantTaskHref("fichas", { lote: batch.id })} className={buttonVariants()} data-batch-assistant>
            Continuar en el Asistente
          </a>
        </Panel>
      )}

      <div className="mb-5 flex flex-wrap gap-2">
        {canConsolidate && (
          <>
            <ActionForm action={consolidateBatchAction} submitLabel="Consolidar fichas" pendingLabel="Encolando…">
              <input type="hidden" name="batchId" value={batch.id} />
            </ActionForm>
            {(groupCounts.failed > 0 || groupCounts.deferred > 0) && (
              <ActionForm
                action={retryFailedConsolidationAction}
                submitLabel="Reintentar grupos fallidos"
                pendingLabel="Encolando…"
              >
                <input type="hidden" name="batchId" value={batch.id} />
              </ActionForm>
            )}
            <ActionForm action={conflictScanAction} submitLabel="Detectar conflictos" pendingLabel="Encolando…">
              <input type="hidden" name="batchId" value={batch.id} />
            </ActionForm>
          </>
        )}
        {can(actor, "learning:manage") && (
          <ActionForm
            action={proposeCurriculumFromBatchAction}
            submitLabel="Generar propuesta de capacitación"
            pendingLabel="Generando…"
          >
            <input type="hidden" name="batchId" value={batch.id} />
            <input type="hidden" name="productId" value={batch.productId} />
            <input type="hidden" name="marketId" value={batch.marketId} />
          </ActionForm>
        )}
        {!["completed", "cancelled"].includes(batch.status) && can(actor, "documents:upload") && (
          <ActionForm action={cancelBatchAction} submitLabel="Cancelar lote" pendingLabel="Cancelando…" variant="destructive">
            <input type="hidden" name="batchId" value={batch.id} />
          </ActionForm>
        )}
      </div>

      <Panel className="mb-5">
        <PanelTitle>Documentos del lote</PanelTitle>
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={item.id} className="rounded-xl border px-3 py-2.5 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-medium">{item.originalFilename}</div>
                  {item.relativePath && item.relativePath !== item.originalFilename && (
                    <div className="text-muted-foreground text-xs">{item.relativePath}</div>
                  )}
                  {item.statusDetail && <p className="text-muted-foreground mt-1 text-xs">{item.statusDetail}</p>}
                  {item.classification && (
                    <p className="text-muted-foreground mt-1 text-[11px]">
                      Clasificación propuesta: {item.classification.documentType ?? "—"} ·{" "}
                      {item.classification.category ?? "—"} · idioma {item.classification.language ?? "desconocido"}
                      {item.classification.missingMetadata?.length
                        ? ` · faltan: ${item.classification.missingMetadata.join(", ")}`
                        : ""}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  <Pill tone="muted">{item.stage}</Pill>
                  {item.fromZip && <Pill tone="info">ZIP</Pill>}
                  {item.documentId && (
                    <Link href={`/gerente/conocimiento/${item.documentId}`} className="text-teal text-xs underline">
                      Abrir
                    </Link>
                  )}
                </div>
              </div>
              {["needs_attention", "failed"].includes(item.stage) && can(actor, "documents:upload") && (
                <RetryItemUploader
                  itemId={item.id}
                  canRequeue={!!item.documentVersionId}
                  assistantHref={assistantTaskHref("material", { lote: batch.id })}
                />
              )}
            </li>
          ))}
        </ul>
      </Panel>

      {(run || groups.length > 0) && (
        <Panel className="mb-5 space-y-3">
          <PanelTitle>Consolidación incremental</PanelTitle>
          {batch.status === "consolidating" && groupCounts.pending === 0 && groupCounts.failed === 0 && (
            <p className="text-muted-foreground text-xs">
              El lote está marcado como consolidando. Si no hay avance, usá «Consolidar fichas» o «Reintentar grupos
              fallidos».
            </p>
          )}
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
            <Stat label="Grupos" value={groupCounts.total} />
            <Stat label="Completados" value={groupCounts.completed} />
            <Stat label="Pendientes" value={groupCounts.pending} />
            <Stat label="Fallidos / diferidos" value={`${groupCounts.failed} / ${groupCounts.deferred}`} />
            <Stat
              label="Costo run"
              value={
                run?.recordedCostUsd != null
                  ? `USD ${Number(run.recordedCostUsd).toFixed(3)}`
                  : "—"
              }
            />
          </div>
          {run && (
            <p className="text-muted-foreground text-[11px]">
              Run {run.status}
              {run.estimatedCostUsd != null ? ` · est. USD ${Number(run.estimatedCostUsd).toFixed(3)}` : ""}
              {batch.aiBudgetUsd != null ? ` · presupuesto lote USD ${batch.aiBudgetUsd}` : ""}
              {aiSpend ? ` · extracción ~USD ${aiSpend.estCostUsd.toFixed(2)}` : ""}
            </p>
          )}
          {groups.length > 0 && (
            <ul className="max-h-64 space-y-1.5 overflow-y-auto text-xs">
              {groups.slice(0, 40).map((g) => (
                <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate font-medium">{g.title}</span>
                  <span className="text-muted-foreground">
                    {(g.sourceCardIds as string[] | null)?.length ?? 0} fichas
                    {g.partitionCount > 1 ? ` · part ${g.partitionIndex + 1}/${g.partitionCount}` : ""}
                  </span>
                  <Pill
                    tone={
                      g.status === "completed"
                        ? "success"
                        : g.status === "failed"
                          ? "danger"
                          : g.status === "deferred_budget"
                            ? "warning"
                            : "muted"
                    }
                  >
                    {g.status}
                  </Pill>
                </li>
              ))}
              {groups.length > 40 && (
                <li className="text-muted-foreground">…y {groups.length - 40} grupos más</li>
              )}
            </ul>
          )}
        </Panel>
      )}

      {queuePreview && (
        <Panel className="mb-5 space-y-3 text-sm">
          <PanelTitle>Efecto de la consolidación en la cola de revisión</PanelTitle>
          <p className="font-medium">{describeConsolidationEffect(queuePreview.summary)}</p>
          <div className="grid gap-3 sm:grid-cols-4">
            <Stat label="Requieren decisión" value={queuePreview.summary.queueAfter} />
            <Stat label="Consolidadas pendientes" value={queuePreview.summary.consolidatedPending} />
            <Stat label="Independientes pendientes" value={queuePreview.summary.independentPending} />
            <Stat label="Originales incorporadas" value={queuePreview.summary.originalsIncorporated} />
          </div>
          <ul className="text-muted-foreground list-inside list-disc text-xs">
            <li>
              Fichas originales del lote: {queuePreview.summary.originalsTotal}. Siguen en la cola por conflicto abierto:{" "}
              {queuePreview.summary.keptByConflict}; por propuesta aún abierta: {queuePreview.summary.keptByOpenProposal};
              editadas después de consolidar: {queuePreview.summary.keptChanged}; devueltas a mano:{" "}
              {queuePreview.summary.keptManuallyRestored}.
            </li>
            <li>
              Conflictos abiertos del lote: {queuePreview.openConflicts} (afectan {queuePreview.conflictCards} fichas; esas
              fichas no salen de la cola).
            </li>
            <li>Fichas aprobadas/publicadas o ya revisadas que no se tocan: {queuePreview.summary.reviewedUntouched}.</li>
          </ul>
          {pendingQueueChanges > 0 ? (
            <div className="bg-warning-soft rounded-xl p-3 text-xs">
              <p className="mb-2">
                Vista previa: {queuePreview.summary.originalsToRetire} originales cubiertas y{" "}
                {queuePreview.duplicates.filter((d) => d.decision === "retire").length} consolidadas duplicadas saldrían
                de la cola principal (cola: {queuePreview.summary.queueBefore} → {queuePreview.summary.queueAfter}). No se
                borra ni modifica contenido; es reversible y queda auditado.
              </p>
              {can(actor, "cards:edit") && (
                <ActionForm action={applyConsolidationQueueAction} submitLabel="Aplicar a la cola" pendingLabel="Aplicando…">
                  <input type="hidden" name="batchId" value={batch.id} />
                </ActionForm>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">La cola de revisión ya refleja las consolidaciones aceptadas.</p>
          )}
        </Panel>
      )}

      {semantic && (
        <Panel className="mb-5 space-y-3 text-sm">
          <PanelTitle>Segunda pasada: consolidación semántica</PanelTitle>
          <p className="text-muted-foreground text-xs">
            Objetivo: eliminar redundancia y relacionar conocimiento, no alcanzar un número de fichas. Los conceptos
            distintos se conservan como fichas independientes. La similitud (
            {semantic.summary.vectorSource === "hybrid_embeddings" ? "léxica + embeddings" : "léxica; aún sin embeddings"})
            solo genera candidatos; los chequeos de alcance, contexto, fuente, resultados, tipo de respaldo y
            mercado deciden la compatibilidad, la IA la valida y vos aceptás o rechazás cada propuesta.
          </p>
          {consolidationProgress?.semanticRun && (
            <p className="text-xs">
              Última validación IA: <strong>{consolidationProgress.semanticRun.status}</strong> · propuestas{" "}
              {consolidationProgress.semanticRun.completedGroups}/{consolidationProgress.semanticRun.totalGroups} · diferidas
              por presupuesto {consolidationProgress.semanticRun.deferredGroups} · fallidas{" "}
              {consolidationProgress.semanticRun.failedGroups} · costo registrado USD{" "}
              {consolidationProgress.semanticRun.recordedCostUsd.toFixed(3)}
            </p>
          )}

          <div className="rounded-xl border p-3 text-xs">
            <p className="font-semibold">1. Embeddings (detección semántica y búsqueda del coach)</p>
            <p className="text-muted-foreground mt-1">
              Cobertura: {semantic.summary.embeddingCoverage.withEmbeddings}/{semantic.summary.embeddingCoverage.total}{" "}
              fichas. Faltan {semantic.embeddingStep.versionsMissing} · costo estimado USD{" "}
              {semantic.embeddingStep.estimatedCostUsd.toFixed(4)} (~
              {semantic.embeddingStep.estimatedTokens.toLocaleString("es")} tokens). Se reutilizan al aprobar una ficha para
              el coach (no se pagan dos veces).
            </p>
            {semantic.embeddingStep.authorization ? (
              <div className="mt-2 space-y-2">
                <p>
                  Autorizado el {semantic.embeddingStep.authorization.authorizedAt.toISOString().slice(0, 10)} ·{" "}
                  {semantic.embeddingStep.authorization.provider}/{semantic.embeddingStep.authorization.model} ·{" "}
                  {semantic.embeddingStep.authorization.purpose}
                </p>
                <div className="flex flex-wrap gap-2">
                  {can(actor, "cards:edit") &&
                    semantic.embeddingStep.versionsMissing > 0 &&
                    semantic.embeddingStep.providerAvailable && (
                      <ActionForm
                        action={enqueueSemanticEmbeddingsAction}
                        submitLabel={`Calcular embeddings (≈ USD ${semantic.embeddingStep.estimatedCostUsd.toFixed(4)})`}
                        pendingLabel="Encolando…"
                      >
                        <input type="hidden" name="batchId" value={batch.id} />
                      </ActionForm>
                    )}
                  {can(actor, "documents:reprocess") && (
                    <ActionForm action={revokeEmbeddingsAction} submitLabel="Revocar autorización" variant="outline">
                      <input type="hidden" name="batchId" value={batch.id} />
                    </ActionForm>
                  )}
                </div>
              </div>
            ) : semantic.embeddingStep.versionsBlockedConfidential > 0 ? (
              <div className="mt-2 space-y-2">
                <p className="text-warning">
                  {semantic.embeddingStep.versionsBlockedConfidential} fichas derivan de documentos confidenciales. La
                  autorización de extracción del lote no cubre embeddings: se requiere una autorización explícita (también
                  necesaria para que el coach recupere estas fichas una vez aprobadas).
                </p>
                {can(actor, "documents:reprocess") && (
                  <ActionForm action={authorizeEmbeddingsAction} submitLabel="Autorizar embeddings para este lote" variant="outline">
                    <input type="hidden" name="batchId" value={batch.id} />
                    <textarea
                      name="purpose"
                      required
                      minLength={20}
                      rows={2}
                      defaultValue="Embeddings de fichas para detectar redundancia en la consolidación semántica y para la búsqueda del coach sobre fichas aprobadas."
                      className="border-input bg-background w-full rounded-xl border px-3 py-2 text-xs"
                    />
                    <textarea
                      name="scope"
                      required
                      minLength={10}
                      rows={2}
                      defaultValue={`Texto de fichas del lote ${batch.id} (producto y mercado del lote). No otros lotes ni mercados.`}
                      className="border-input bg-background w-full rounded-xl border px-3 py-2 text-xs"
                    />
                    <label className="flex items-center gap-2">
                      <input type="checkbox" name="confirm" required /> Autorizo enviar el texto de estas fichas al proveedor
                      externo de embeddings.
                    </label>
                  </ActionForm>
                )}
              </div>
            ) : null}
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <Stat label="Candidatos nuevos" value={semantic.summary.candidatesNew} />
            <Stat label="Ampliar consolidada" value={semantic.summary.candidatesExtend} />
            <Stat label="Fichas con posible redundancia" value={semantic.summary.cardsInCandidates} />
            <Stat label="Se conservan independientes" value={semantic.summary.remainIndependent} />
          </div>
          <ul className="text-muted-foreground list-inside list-disc text-xs">
            <li>
              Independientes analizadas: {semantic.summary.independentAnalyzed} · excluidas: {semantic.summary.excluded}{" "}
              (conflicto abierto, propuesta abierta o material comercial de otro país; no se modifican).
            </li>
            <li>
              Relacionadas pero distintas (no se fusionan): {semantic.summary.thematicGroups} grupos con{" "}
              {semantic.summary.cardsInThematicGroups} fichas · posibles contradicciones nuevas:{" "}
              {semantic.summary.contradictions} (se registran como conflicto, sin resolverlas).
            </li>
            <li>
              Uso sugerido de independientes:{" "}
              {Object.entries(semantic.summary.usageSuggestions)
                .map(([k, v]) => `${USAGE_SUGGESTION_LABEL[k as keyof typeof USAGE_SUGGESTION_LABEL]} ${v}`)
                .join(" · ")}
              . Ninguna autorización comercial se otorga automáticamente.
            </li>
            <li>
              Validación IA: USD {semantic.estimatedCostUsd.toFixed(2)} para todos los candidatos · entra en el presupuesto:
              USD {semantic.costWithinBudgetUsd.toFixed(2)} · diferidos: {semantic.deferredCandidates} (USD{" "}
              {semantic.deferredCostUsd.toFixed(2)}) · presupuesto restante:{" "}
              {semantic.remainingBudgetUsd == null ? "sin tope" : `USD ${semantic.remainingBudgetUsd.toFixed(2)}`}.
            </li>
          </ul>
          {semantic.candidates.length > 0 && (
            <details className="rounded-xl border p-3">
              <summary className="cursor-pointer text-xs font-semibold">
                Ver candidatos ({semantic.candidates.length}; {semantic.deferredCandidates} diferidos por presupuesto)
              </summary>
              <ul className="mt-2 space-y-2 text-xs">
                {semantic.candidates.map((c) => (
                  <li key={c.key} className="rounded-lg border px-2 py-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Pill tone={c.mode === "extend" ? "info" : "muted"}>
                        {c.mode === "extend" ? "Ampliar consolidada" : "Nueva consolidada"}
                      </Pill>
                      <Pill tone={c.relation === "equivalent" ? "success" : "warning"}>
                        {c.relation === "equivalent" ? "Equivalentes" : "Complementarias"}
                      </Pill>
                      {c.fitsBudget === false && <Pill tone="danger">Diferido por presupuesto</Pill>}
                      <span className="text-muted-foreground">
                        similitud mín. {c.minSimilarity.toFixed(2)} · ≈ USD {(c.estimatedCostUsd ?? 0).toFixed(3)}
                      </span>
                    </div>
                    {c.extendsTitle && <p className="mt-1">→ {c.extendsTitle}</p>}
                    <ul className="text-muted-foreground mt-1 list-inside list-disc">
                      {c.titles.map((t, i) => (
                        <li key={`${c.key}-${i}`}>{t}</li>
                      ))}
                    </ul>
                    {c.warnings.map((w) => (
                      <p key={w} className="text-warning mt-1">
                        {w}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {semantic.thematicGroups.length > 0 && (
            <details className="rounded-xl border p-3">
              <summary className="cursor-pointer text-xs font-semibold">
                Relacionadas pero distintas ({semantic.thematicGroups.length} grupos)
              </summary>
              <ul className="mt-2 space-y-2 text-xs">
                {semantic.thematicGroups.map((g) => (
                  <li key={g.cardIds.join()} className="rounded-lg border px-2 py-1.5">
                    <ul className="list-inside list-disc">
                      {g.titles.map((t, i) => (
                        <li key={`${g.cardIds[i]}`}>{t}</li>
                      ))}
                    </ul>
                    <p className="text-muted-foreground mt-1">No se fusionan: {g.reasons.join("; ")}</p>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {semantic.contradictions.length > 0 && (
            <div className="bg-destructive-soft rounded-xl p-3 text-xs">
              {semantic.contradictions.map((c) => (
                <p key={c.cardIds.join()}>
                  ✖ {c.titles[0]} ↔ {c.titles[1]} — {c.reason}
                </p>
              ))}
            </div>
          )}
          {can(actor, "cards:edit") && semantic.candidates.length > 0 && (
            <div className="bg-warning-soft rounded-xl p-3 text-xs">
              <p className="mb-2 font-semibold">2. Validación IA de candidatos</p>
              {!semantic.aiAvailable ? (
                <p>La IA no está configurada en este entorno.</p>
              ) : semantic.costWithinBudgetUsd === 0 ? (
                <p>Ningún candidato entra en el presupuesto restante. Ampliá el límite del lote para continuar.</p>
              ) : (
                <ActionForm
                  action={enqueueSemanticConsolidationAction}
                  submitLabel={`Validar ${semantic.candidates.length - semantic.deferredCandidates} candidatos con IA (≈ USD ${semantic.costWithinBudgetUsd.toFixed(2)})`}
                  pendingLabel="Encolando…"
                >
                  <input type="hidden" name="batchId" value={batch.id} />
                  {semantic.deferredCandidates > 0 && (
                    <p>
                      {semantic.deferredCandidates} candidatos quedarán diferidos (≈ USD {semantic.deferredCostUsd.toFixed(2)}
                      ); se procesan al ampliar el presupuesto.
                    </p>
                  )}
                </ActionForm>
              )}
            </div>
          )}
        </Panel>
      )}

      {consolidations.length > 0 && (
        <Panel className="mb-5">
          <PanelTitle>Propuestas de consolidación</PanelTitle>
          <ul className="space-y-3">
            {consolidations.map((c) => (
              <li key={c.id} className="rounded-xl border p-3 text-sm">
                <div className="flex justify-between gap-2">
                  <div>
                    <div className="font-semibold">{c.title}</div>
                    {(c.proposal as { pass?: string } | null)?.pass === "semantic_v2" && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Pill tone="info">Segunda pasada</Pill>
                        {(c.proposal as { mode?: string }).mode === "extend" && (
                          <Pill tone="warning">
                            Amplía: {String((c.proposal as { extendsTitle?: string }).extendsTitle ?? "consolidada existente").slice(0, 60)}
                          </Pill>
                        )}
                      </div>
                    )}
                    <p className="text-muted-foreground text-xs">{c.mainConcept}</p>
                    <p className="text-muted-foreground mt-1 text-[11px]">
                      {(c.sourceCardIds as string[] | null)?.length ?? 0} fichas fuente
                      {c.groupId ? " · grupo vinculado" : ""}
                    </p>
                    {c.differences?.length > 0 && (
                      <ul className="text-muted-foreground mt-1 list-inside list-disc text-xs">
                        {c.differences.slice(0, 4).map((d) => (
                          <li key={d}>{d}</li>
                        ))}
                      </ul>
                    )}
                    {c.warnings?.length > 0 && (
                      <p className="text-warning mt-1 text-xs">Advertencias: {c.warnings.join(" · ")}</p>
                    )}
                  </div>
                  <Pill
                    tone={
                      c.status === "accepted" || c.status === "merged"
                        ? "success"
                        : c.status === "rejected"
                          ? "danger"
                          : "warning"
                    }
                  >
                    {c.status === "merged" ? "vinculada a consolidación existente" : c.status}
                  </Pill>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Link
                    href={`/gerente/conocimiento/importar/${batch.id}/propuesta/${c.id}`}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    Revisar detalle
                  </Link>
                  {["proposed", "edited"].includes(c.status) && can(actor, "cards:edit") && (
                    <ActionForm
                      action={reviewConsolidationAction}
                      submitLabel="Aceptar"
                      pendingLabel="Aceptando…"
                      variant="success"
                      className="flex flex-wrap items-center gap-2"
                    >
                      <input type="hidden" name="batchId" value={batch.id} />
                      <input type="hidden" name="proposalId" value={c.id} />
                      <input type="hidden" name="action" value="accept" />
                      <input type="hidden" name="notes" value="Aceptada desde la lista del lote (sin abrir el detalle)." />
                    </ActionForm>
                  )}
                </div>
                <p className="text-muted-foreground mt-2 text-[11px]">
                  Revisá fuentes y citas antes de decidir. Aceptar crea un borrador — no publica ni arma el
                  currículo.
                </p>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {conflicts.length > 0 && (
        <Panel>
          <PanelTitle>Conflictos detectados</PanelTitle>
          <ul className="space-y-3">
            {conflicts.map((c) => (
              <li key={c.id} className="rounded-xl border p-3 text-sm">
                <div className="flex justify-between gap-2">
                  <div>
                    <Pill tone="warning">{c.kind}</Pill>
                    <p className="mt-1 font-medium">{c.summary}</p>
                    <p className="text-muted-foreground mt-1 text-xs">{c.explanation}</p>
                    <p className="mt-2 text-xs">
                      <strong>A:</strong> {c.claimA}
                    </p>
                    <p className="text-xs">
                      <strong>B:</strong> {c.claimB}
                    </p>
                  </div>
                  <Pill tone={c.status === "open" ? "warning" : "muted"}>{c.status}</Pill>
                </div>
                {c.status === "open" && can(actor, "cards:review") && (
                  <ActionForm action={resolveConflictAction} submitLabel="Marcar resuelto" pendingLabel="…" className="mt-2">
                    <input type="hidden" name="batchId" value={batch.id} />
                    <input type="hidden" name="conflictId" value={c.id} />
                    <input type="hidden" name="status" value="resolved" />
                    <input
                      name="resolution"
                      required
                      placeholder="Decisión auditada…"
                      className="border-input bg-background mb-2 w-full rounded-xl border px-3 py-2 text-sm"
                    />
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </Page>
  );
}
