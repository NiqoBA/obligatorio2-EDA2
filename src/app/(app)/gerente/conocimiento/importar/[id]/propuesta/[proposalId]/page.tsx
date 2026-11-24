import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import {
  reviewConsolidationAction,
  saveConsolidationProposalAction,
} from "@/app/(app)/import-actions";
import { ActionForm } from "@/components/action-form";
import { Page, PageHeader, Panel, PanelTitle, Pill } from "@/components/kit";
import { buttonVariants } from "@/components/ui/button";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { DomainError } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { can } from "@/modules/auth/permissions";
import { getConsolidationProposalDetail } from "@/modules/import/consolidation-review";
import { alignRecordScope } from "@/lib/scope";

export default async function ConsolidationProposalPage({
  params,
}: {
  params: Promise<{ id: string; proposalId: string }>;
}) {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "documents:read")) notFound();
  const { id: batchId, proposalId } = await params;

  let detail;
  try {
    detail = await getConsolidationProposalDetail(actor, proposalId);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }

  const { proposal, body, sourceCards, documents, conflicts, history, resultingCard, presentation } = detail;
  if (proposal.batchId && proposal.batchId !== batchId) notFound();
  await alignRecordScope(actor, proposal);

  const editable = ["proposed", "edited"].includes(proposal.status) && can(actor, "cards:edit");

  return (
    <Page className="max-w-4xl">
      <Link
        href={routes.importBatch(batchId)}
        className="text-muted-foreground hover:text-foreground mb-4 inline-flex items-center gap-1.5 text-sm"
      >
        <ArrowLeft className="size-4" />
        Volver al lote
      </Link>
      <PageHeader
        eyebrow="Propuesta consolidada"
        title={proposal.title}
        desc={
          <span className="flex flex-wrap items-center gap-2">
            <Pill
              tone={
                proposal.status === "accepted" ? "success" : proposal.status === "rejected" ? "danger" : "warning"
              }
            >
              {proposal.status}
            </Pill>
            {body.needsExtraScientificReview && <Pill tone="warning">Revisión adicional</Pill>}
            {presentation.originalReferencePending && (
              <Pill tone="warning">{presentation.originalReferencePendingLabel}</Pill>
            )}
            <span className="text-muted-foreground text-xs">
              Conocimiento estructurado — no es una lección ni se publica al aceptar.
            </span>
          </span>
        }
      />

      {resultingCard && (
        <Panel className="mb-5">
          <PanelTitle>Ficha consolidada</PanelTitle>
          <p className="text-sm">
            <Link href={routes.card(resultingCard.id)} className="text-teal underline">
              {resultingCard.title}
            </Link>{" "}
            · estado {resultingCard.status} (sin publicación automática)
          </p>
        </Panel>
      )}

      {body.pass === "semantic_v2" && (
        <Panel className="mb-5 space-y-2 text-sm">
          <PanelTitle>Segunda pasada semántica</PanelTitle>
          {body.mode === "extend" && body.extendsCardId ? (
            <p>
              <strong>Amplía una ficha consolidada existente:</strong>{" "}
              <Link href={routes.card(body.extendsCardId)} className="text-teal underline">
                {body.extendsTitle ?? "ficha consolidada"}
              </Link>
              . Al aceptar se crea una <strong>nueva versión</strong> pendiente de revisión; las versiones, evidencias y
              decisiones anteriores se conservan.
            </p>
          ) : (
            <p>Propone una nueva ficha consolidada a partir de fichas independientes.</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            {body.relation && (
              <Pill tone={body.relation === "equivalent" ? "success" : "warning"}>
                {body.relation === "equivalent" ? "Equivalentes" : "Complementarias"}
              </Pill>
            )}
            {body.evidenceNature && <Pill tone="muted">Respaldo: {body.evidenceNature}</Pill>}
            {body.claimStrength && <Pill tone="muted">Afirmación: {body.claimStrength}</Pill>}
            {body.usageSuggestionLabel && (
              <Pill tone="info">Uso sugerido: {body.usageSuggestionLabel} (no autoriza uso comercial)</Pill>
            )}
          </div>
          {(body.deterministicChecks?.warnings?.length ?? 0) > 0 && (
            <ul className="text-warning list-inside list-disc text-xs">
              {body.deterministicChecks!.warnings!.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          {(body.excludedByAi?.length ?? 0) > 0 && (
            <div className="text-xs">
              <strong>Fichas que la validación dejó afuera:</strong>
              <ul className="text-muted-foreground list-inside list-disc">
                {body.excludedByAi!.map((e) => (
                  <li key={e.cardId}>
                    {sourceCards.find((c) => c.cardId === e.cardId)?.title ?? e.cardId}: {e.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(body.resultsBySource?.length ?? 0) > 0 && (
            <div className="text-xs">
              <strong>Resultados por fuente (no se combinan en un único resultado):</strong>
              <ul className="text-muted-foreground list-inside list-disc">
                {(body.resultsBySource as { cardId: string; summary: string; study?: string; population?: string }[]).map((r) => (
                  <li key={r.cardId}>
                    {r.study ? `${r.study} · ` : ""}
                    {r.population ? `${r.population} · ` : ""}
                    {r.summary}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      )}

      <Panel className="mb-5 space-y-3 text-sm">
        <PanelTitle>Organización temática</PanelTitle>
        <p>
          <strong>Temática:</strong> {presentation.theme}
          {presentation.themeSuggested && (
            <span className="text-muted-foreground ml-2 text-xs">(sugerida; aún no clasificada por revisor)</span>
          )}
        </p>
        {presentation.themeIsClaimLike && (
          <p className="text-warning text-xs">
            Esta temática parece una afirmación de resultado. Clasificala con un rótulo corto (p. ej. «Ensayos
            APT/ATEMPT»).
          </p>
        )}
        {presentation.subtheme && (
          <p>
            <strong>Subtema:</strong> {presentation.subtheme}
          </p>
        )}
        <div>
          <strong>Afirmación principal</strong>
          <p className="text-muted-foreground mt-1 whitespace-pre-wrap">{presentation.scientificClaim}</p>
        </div>
      </Panel>

      {editable ? (
        <Panel className="mb-5 space-y-4">
          <PanelTitle>Editar propuesta</PanelTitle>
          <p className="text-muted-foreground text-xs">
            Podés corregir organización y redacción. No agregues afirmaciones que no estén en las fuentes
            listadas abajo. Los cambios se auditan; no conceden aprobación.
          </p>
          <ActionForm action={saveConsolidationProposalAction} submitLabel="Guardar cambios" pendingLabel="Guardando…">
            <input type="hidden" name="batchId" value={batchId} />
            <input type="hidden" name="proposalId" value={proposal.id} />
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Título</span>
              <input
                name="title"
                required
                defaultValue={proposal.title}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Temática (rótulo corto, no un resultado)</span>
              <input
                name="themeLabel"
                defaultValue={body.themeLabel ?? (presentation.themeSuggested ? "" : presentation.theme)}
                placeholder={presentation.themeSuggested ? presentation.theme : undefined}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Subtema</span>
              <input
                name="subthemeLabel"
                defaultValue={body.subthemeLabel ?? ""}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Afirmación principal (concepto principal)</span>
              <input
                name="mainConcept"
                required
                defaultValue={proposal.mainConcept}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 text-sm"
              />
              <span className="text-muted-foreground mt-1 block text-[11px]">
                No se modifica automáticamente. Solo editá si corregís redacción ya respaldada por las citas.
              </span>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Referencia original verificada</span>
              <select
                name="verifiedOriginalReferenceId"
                defaultValue={body.verifiedOriginalReferenceId ?? ""}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 text-sm"
              >
                <option value="">Sin vincular</option>
                {presentation.candidateVerifiedReferences.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.citationText.slice(0, 140)}
                    {r.doi ? ` · DOI ${r.doi}` : ""} · {r.documentTitle}
                  </option>
                ))}
              </select>
              <span className="text-muted-foreground mt-1 block text-[11px]">
                Solo referencias ya verificadas en este producto/mercado. Si no hay ninguna, no pasa nada: es opcional.
                
              </span>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Explicación (intro)</span>
              <textarea
                name="introExplanation"
                required
                rows={5}
                defaultValue={body.introExplanation ?? ""}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Explicación avanzada</span>
              <textarea
                name="advancedExplanation"
                rows={5}
                defaultValue={body.advancedExplanation ?? ""}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Puntos clave (uno por línea)</span>
              <textarea
                name="keyPoints"
                rows={5}
                defaultValue={(body.keyPoints ?? []).join("\n")}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Limitaciones (uno por línea)</span>
              <textarea
                name="limitations"
                rows={4}
                defaultValue={(body.limitations ?? []).join("\n")}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Advertencias</span>
              <textarea
                name="warnings"
                rows={3}
                defaultValue={(body.warnings ?? proposal.warnings ?? []).join("\n")}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Diferencias entre fuentes</span>
              <textarea
                name="differences"
                rows={3}
                defaultValue={(body.differences ?? proposal.differences ?? []).join("\n")}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Poblaciones / contextos</span>
              <textarea
                name="populationsStudied"
                rows={3}
                defaultValue={(body.populationsStudied ?? []).join("\n")}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Observaciones del revisor</span>
              <textarea
                name="editorNotes"
                rows={3}
                defaultValue={body.editorNotes ?? ""}
                className="border-input bg-background w-full rounded-xl border px-3 py-2 text-sm"
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="needsExtraScientificReview"
                value="true"
                defaultChecked={!!body.needsExtraScientificReview}
              />
              Marcar que necesita revisión adicional
            </label>
          </ActionForm>
        </Panel>
      ) : (
        <Panel className="mb-5 space-y-3 text-sm">
          <PanelTitle>Contenido</PanelTitle>
          <div>
            <strong>Explicación</strong>
            <p className="text-muted-foreground mt-1 whitespace-pre-wrap">{body.introExplanation}</p>
          </div>
          {body.advancedExplanation && (
            <div>
              <strong>Avanzado</strong>
              <p className="text-muted-foreground mt-1 whitespace-pre-wrap">{body.advancedExplanation}</p>
            </div>
          )}
          {(body.limitations?.length ?? 0) > 0 && (
            <div>
              <strong>Limitaciones</strong>
              <ul className="text-muted-foreground mt-1 list-inside list-disc">
                {body.limitations!.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </div>
          )}
          {proposal.reviewNotes && (
            <p>
              <strong>Notas de decisión:</strong> {proposal.reviewNotes}
            </p>
          )}
        </Panel>
      )}

      <Panel className="mb-5">
        <PanelTitle>Afirmaciones y respaldo</PanelTitle>
        <p className="text-muted-foreground mb-3 text-xs">
          Cada afirmación se empareja solo con citas ya registradas en las fichas fuente (sin inventar referencias).
        </p>
        <ul className="space-y-3 text-sm">
          {presentation.claimSupport.map((c) => (
            <li key={`${c.kind}:${c.claim}`} className="rounded-xl border px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone={c.kind === "scientific_claim" ? "warning" : "muted"}>
                  {c.kind === "scientific_claim" ? "Afirmación" : "Punto clave"}
                </Pill>
                <Pill
                  tone={
                    c.supportStatus === "supported" ? "success" : c.supportStatus === "partial" ? "warning" : "danger"
                  }
                >
                  {c.supportStatus === "supported"
                    ? "Con cita vinculada"
                    : c.supportStatus === "partial"
                      ? "Respaldo parcial"
                      : "Sin cita directa"}
                </Pill>
              </div>
              <p className="mt-2">{c.claim}</p>
              {c.supportingEvidenceKeys.length > 0 ? (
                <ul className="text-muted-foreground mt-2 space-y-1 text-xs">
                  {c.supportingEvidenceKeys.map((key) => {
                    const e = presentation.evidenceByKey[key];
                    if (!e) return null;
                    return (
                      <li key={key}>
                        «{e.quote.slice(0, 180)}
                        {e.quote.length > 180 ? "…" : ""}» · {e.locator || "sin localizador"}
                        {e.occurrenceCount > 1 ? ` · ${e.occurrenceCount} ocurrencias` : ""}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-muted-foreground mt-2 text-xs">Sin cita textual emparejada en las fuentes.</p>
              )}
            </li>
          ))}
        </ul>
      </Panel>

      <Panel className="mb-5">
        <PanelTitle>Fichas originales relacionadas</PanelTitle>
        {sourceCards.length === 0 ? (
          <p className="text-muted-foreground text-sm">Sin fichas vinculadas.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {sourceCards.map((c) => (
              <li key={c.cardId} className="rounded-xl border px-3 py-2">
                <Link href={routes.card(c.cardId)} className="text-teal font-medium underline">
                  {c.title}
                </Link>
                <p className="text-muted-foreground text-xs">
                  {c.mainConcept} · {c.status}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel className="mb-5">
        <PanelTitle>Documentos fuente</PanelTitle>
        {documents.length === 0 ? (
          <p className="text-muted-foreground text-sm">Sin documentos de origen registrados en las fichas.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {documents.map((d) => (
              <li key={d.versionId} className="rounded-xl border px-3 py-2">
                <Link href={routes.document(d.documentId)} className="text-teal underline">
                  {d.title}
                </Link>
                <span className="text-muted-foreground text-xs">
                  {" "}
                  · v{d.versionNumber} · {d.originalFilename}
                </span>
                <div className="mt-1">
                  <Pill tone={d.tier === "primary_publication" ? "success" : "warning"}>
                    {d.tier === "primary_publication"
                      ? "Fuente primaria / publicación"
                      : d.tier === "secondary_presentation"
                        ? "Fuente secundaria (presentación)"
                        : "Otro tipo de documento"}
                  </Pill>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel className="mb-5">
        <PanelTitle>Citas del documento (deduplicadas)</PanelTitle>
        <p className="text-muted-foreground mb-2 text-xs">
          Citas textuales de las fichas fuente. Duplicados idénticos se agrupan; se conservan los IDs originales para
          trazabilidad.
        </p>
        {presentation.evidence.length === 0 ? (
          <p className="text-muted-foreground text-sm">Las fichas fuente no tienen citas registradas.</p>
        ) : (
          <ul className="space-y-3 text-sm">
            {presentation.evidence.map((e) => (
              <li key={e.key} className="rounded-xl border px-3 py-2">
                <div className="mb-1 flex flex-wrap gap-2">
                  <Pill tone="muted">
                    {e.role === "direct_quote"
                      ? "Cita directa"
                      : e.role === "linked_bibliographic"
                        ? "Fuente citada"
                        : "Fuente externa"}
                  </Pill>
                  {e.occurrenceCount > 1 && <Pill tone="warning">{e.occurrenceCount}× en fuentes</Pill>}
                </div>
                <p className="whitespace-pre-wrap">&ldquo;{e.quote}&rdquo;</p>
                <p className="text-muted-foreground mt-1 text-[11px]">
                  {e.locator || "sin localizador"}
                  {e.pageStart != null
                    ? ` · p. ${e.pageStart}${e.pageEnd && e.pageEnd !== e.pageStart ? `–${e.pageEnd}` : ""}`
                    : ""}
                  {e.sectionTitle ? ` · ${e.sectionTitle}` : ""}
                  {` · citas: ${e.evidenceIds.length} · versiones: ${e.cardVersionIds.length}`}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {presentation.verifiedOriginalReference && (
        <Panel className="mb-5">
          <PanelTitle>Referencia original verificada</PanelTitle>
          <p className="text-sm">{presentation.verifiedOriginalReference.citationText}</p>
          {(presentation.verifiedOriginalReference.doi || presentation.verifiedOriginalReference.year) && (
            <p className="text-muted-foreground text-xs">
              {presentation.verifiedOriginalReference.doi && `DOI ${presentation.verifiedOriginalReference.doi}`}
              {presentation.verifiedOriginalReference.year && ` · ${presentation.verifiedOriginalReference.year}`}
            </p>
          )}
        </Panel>
      )}

      {presentation.linkedBibliography.length > 0 && (
        <Panel className="mb-5">
          <PanelTitle>Fuentes citadas vinculadas</PanelTitle>
          <p className="text-muted-foreground mb-2 text-xs">
            Solo referencias ligadas a citas de las fichas o marcadas como original verificada.
          </p>
          <ul className="space-y-2 text-sm">
            {presentation.linkedBibliography.map((r) => (
              <li key={r.key}>
                {r.citationText}
                {r.doi && <span className="text-muted-foreground text-xs"> · DOI {r.doi}</span>}
                {r.occurrenceCount > 1 && (
                  <span className="text-muted-foreground text-xs"> · {r.occurrenceCount}× deduplicada</span>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {presentation.mentionedBibliography.length > 0 && (
        <Panel className="mb-5">
          <PanelTitle>Fuentes mencionadas en documentos (trazabilidad)</PanelTitle>
          <p className="text-muted-foreground mb-2 text-xs">
            Extraída del documento de origen, pero sin vínculo a una cita de esta propuesta. No se trata como respaldo
            de cada afirmación.
          </p>
          <ul className="space-y-2 text-sm">
            {presentation.mentionedBibliography.slice(0, 30).map((r) => (
              <li key={r.key} className="text-muted-foreground">
                {r.citationText}
                {r.occurrenceCount > 1 && <span className="text-xs"> · {r.occurrenceCount}×</span>}
              </li>
            ))}
          </ul>
          {presentation.mentionedBibliography.length > 30 && (
            <p className="text-muted-foreground mt-2 text-xs">
              +{presentation.mentionedBibliography.length - 30} menciones adicionales (deduplicadas en presentación).
            </p>
          )}
        </Panel>
      )}

      <Panel className="mb-5">
        <PanelTitle>Conflictos relacionados</PanelTitle>
        {conflicts.length === 0 ? (
          <p className="text-muted-foreground text-sm">Ningún conflicto abierto vinculado a estas fuentes.</p>
        ) : (
          <ul className="space-y-3 text-sm">
            {conflicts.map((c) => (
              <li key={c.id} className="rounded-xl border px-3 py-2">
                <Pill tone="warning">{c.kind}</Pill>
                <p className="mt-1 font-medium">{c.summary}</p>
                <p className="text-muted-foreground text-xs">{c.explanation}</p>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel className="mb-5">
        <PanelTitle>Historial de decisiones</PanelTitle>
        {history.length === 0 ? (
          <p className="text-muted-foreground text-sm">Sin eventos auditados todavía.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {history.map((h) => (
              <li key={h.id} className="rounded-lg border px-2 py-1.5">
                <span className="font-medium">{h.action}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {h.actorName || h.actorEmail || "sistema"} ·{" "}
                  {h.createdAt?.toISOString?.() ?? String(h.createdAt)}
                </span>
                {h.metadata && Object.keys(h.metadata).length > 0 && (
                  <pre className="text-muted-foreground mt-1 overflow-x-auto whitespace-pre-wrap">
                    {JSON.stringify(h.metadata)}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {editable && (
        <Panel className="mb-5 space-y-4">
          <PanelTitle>Decisión</PanelTitle>
          <p className="text-muted-foreground text-xs">
            Aceptar crea una ficha consolidada en <strong>pending_review</strong> (borrador). No publica ni
            autoriza mensajes para clientes. El currículo se diseña aparte.
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            <ActionForm action={reviewConsolidationAction} submitLabel="Aceptar propuesta" pendingLabel="Aceptando…">
              <input type="hidden" name="batchId" value={batchId} />
              <input type="hidden" name="proposalId" value={proposal.id} />
              <input type="hidden" name="action" value="accept" />
              <label className="block text-sm">
                <span className="mb-1 block font-medium">Notas (opcional)</span>
                <textarea
                  name="notes"
                  rows={3}
                  placeholder="Observaciones de aceptación…"
                  className="border-input bg-background w-full rounded-xl border px-3 py-2 text-sm"
                />
              </label>
            </ActionForm>
            <ActionForm
              action={reviewConsolidationAction}
              submitLabel="Rechazar"
              pendingLabel="Rechazando…"
              variant="destructive"
            >
              <input type="hidden" name="batchId" value={batchId} />
              <input type="hidden" name="proposalId" value={proposal.id} />
              <input type="hidden" name="action" value="reject" />
              <label className="block text-sm">
                <span className="mb-1 block font-medium">Motivo (obligatorio)</span>
                <textarea
                  name="notes"
                  required
                  minLength={5}
                  rows={3}
                  placeholder="Motivo del rechazo…"
                  className="border-input bg-background w-full rounded-xl border px-3 py-2 text-sm"
                />
              </label>
            </ActionForm>
          </div>
        </Panel>
      )}

      <Link href={routes.importBatch(batchId)} className={buttonVariants({ variant: "outline" })}>
        Volver al lote
      </Link>
    </Page>
  );
}
