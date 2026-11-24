import Link from "next/link";
import { notFound } from "next/navigation";
import {
  BadgeCheck,
  Ban,
  CalendarClock,
  FileSearch,
  History,
  Info,
  Layers,
  Pencil,
  Quote,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
import { Panel, PanelTitle, Pill, Section } from "@/components/kit";
import { StatusBadge, USAGE_TONE, UsageBadge, ValidityBadge } from "@/components/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { isDomainError } from "@/lib/errors";
import {
  APPROVAL_ACTION_LABEL,
  CONTENT_TYPE_LABEL,
  DIFFICULTY_LABEL,
  ORIGIN_LABEL,
  USAGE_LABEL,
  formatDate,
  formatDay,
} from "@/lib/labels";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { type Actor, can } from "@/modules/auth/permissions";
import { CONTENT_TYPES, getCardDetail, listValidityPolicies } from "@/modules/cards/service";
import { APPROVABLE_USAGE } from "@/modules/cards/workflow";
import {
  approveAction,
  archiveAction,
  authorizeCommercialAction,
  invalidateAction,
  rejectAction,
  revalidateAction,
  submitAction,
} from "../actions";
import { restoreCardToQueueAction } from "../import-actions";
import { alignRecordScope } from "@/lib/scope";

const selectClass = "border-input bg-background h-9 w-full rounded-md border px-2.5 text-sm";
const BORDER: Record<string, string> = {
  scientific_educational: "border-l-teal",
  internal_operational: "border-l-navy",
  commercial_authorized: "border-l-info",
  pending_review: "border-l-warning",
};

/**
 * Card detail with the full, real review workflow (scientific approval,
 * rejection, separate commercial authorization, validity, versions, history).
 * Every action posts to the existing server actions; permissions are
 * re-checked there. Rendering choices below only hide what the user can't do.
 */
export async function CardDetail({
  actor,
  cardId,
  versionId,
  embedded = false,
}: {
  actor: Actor;
  cardId: string;
  versionId?: string;
  embedded?: boolean;
}) {
  const detail = await getCardDetail(actor, cardId).catch((e) => {
    if (isDomainError(e) && ["NOT_FOUND", "FORBIDDEN"].includes(e.code)) notFound();
    throw e;
  });
  const { card, versions, history, index, fullAccess, consolidation } = detail;
  // A card is shown in its own product × market (the sidebar switches to it, or 404 without access).
  await alignRecordScope(actor, card);
  const incorporated = !!card.supersededByCardId;
  const policies = await listValidityPolicies(actor);
  const policyHint = policies
    .map((p) => `${CONTENT_TYPE_LABEL[p.contentType]}: ${p.requiresExplicitExpiry ? "fecha explícita" : `${p.validityMonths} meses`}`)
    .join(" · ");

  const defaultVersionId = fullAccess ? card.currentVersionId : card.publishedVersionId;
  const shown = versions.find((x) => x.id === versionId) ?? versions.find((x) => x.id === defaultVersionId) ?? versions[0];
  if (!shown) notFound();
  const isCurrent = shown.id === card.currentVersionId;
  const isPublished = shown.id === card.publishedVersionId;
  const ownVersion = !!shown.authorId && shown.authorId === actor.userId;
  const inForce = shown.validity === "in_force" || shown.validity === "expiring_soon";
  const canReview =
    can(actor, "cards:review") && isCurrent && shown.status === "pending_review" && !card.archivedAt && !incorporated;
  const showCommercial =
    fullAccess &&
    isPublished &&
    inForce &&
    shown.usageClassification !== "commercial_authorized" &&
    can(actor, "commercial_approve") &&
    !card.archivedAt;
  const showValidity = fullAccess && isPublished && shown.status === "approved";
  const canValidityActions = showValidity && can(actor, "cards:review") && !card.archivedAt && !shown.invalidatedAt;
  const indexing = !!index?.lastJob && ["queued", "running"].includes(index.lastJob.status);
  const firstEvidence = shown.evidence[0];
  const versionHref = (vId: string) => (embedded ? `${routes.cardReview(card.id)}&v=${vId}` : routes.card(card.id, vId));

  return (
    <div className="space-y-5">
      <Panel className={cn("border-l-4", BORDER[shown.usageClassification] ?? "border-l-muted")}>
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap gap-1.5">
              <UsageBadge value={shown.usageClassification} />
              <StatusBadge kind="card" value={shown.status} />
              {shown.status === "approved" && <ValidityBadge value={shown.validity} />}
              {shown.contentType && <Pill tone="muted">{CONTENT_TYPE_LABEL[shown.contentType]}</Pill>}
            </div>
            <h2 className="mt-3 text-xl font-semibold">{shown.title}</h2>
            <p className="text-muted-foreground mt-1 text-xs">
              Versión {shown.versionNumber}
              {isPublished && " · publicada"}
              {isCurrent && !isPublished && fullAccess && " · versión de trabajo"} · {ORIGIN_LABEL[shown.origin]}
              {shown.authorName && ` por ${shown.authorName}`} · {shown.category ?? "Sin categoría"} ·{" "}
              {DIFFICULTY_LABEL[shown.difficulty]}
            </p>
          </div>
          {fullAccess && can(actor, "cards:edit") && isCurrent && !card.archivedAt && !incorporated && (
            <Link href={routes.cardEdit(card.id)} className={buttonVariants({ variant: "outline", size: "sm" })}>
              <Pencil className="size-4" />
              Editar
            </Link>
          )}
        </div>

        {card.archivedAt && (
          <Notice tone="muted">Ficha archivada el {formatDate(card.archivedAt)}. No forma parte del conocimiento oficial.</Notice>
        )}
        {shown.status === "approved" && !inForce && (
          <Notice tone="danger">
            {shown.invalidatedAt
              ? `Invalidada el ${formatDate(shown.invalidatedAt)} por ${shown.invalidatedByName ?? "—"}: ${shown.invalidationReason}`
              : `Vencida el ${formatDay(shown.expiresAt)}.`}{" "}
            No aparece en consultas oficiales; su historial se conserva.
          </Notice>
        )}
        {fullAccess && card.publishedVersionId && !isPublished && (
          <Notice tone="info">
            Esta no es la versión publicada.{" "}
            <Link href={versionHref(card.publishedVersionId)} className="font-semibold underline">
              Ver versión publicada
            </Link>
          </Notice>
        )}
        {shown.usageClassification === "commercial_authorized" && (
          <Notice tone="info" icon={<ShieldCheck className="text-info size-4 shrink-0" />}>
            Uso comercial autorizado por {shown.commercialAuthorizedByName ?? "—"} el {formatDate(shown.commercialAuthorizedAt)}.
          </Notice>
        )}
        {shown.usageClassification === "internal_operational" && (
          <Notice tone="navy">Contenido de uso interno: no compartir con profesionales de la salud.</Notice>
        )}

        {firstEvidence && (
          <div className="bg-muted/60 mt-5 rounded-xl p-3 text-xs">
            <div className="flex items-center gap-1.5 font-semibold">
              <FileSearch className="text-teal size-3.5" />
              Origen
            </div>
            <div className="text-muted-foreground mt-1">
              Extraída de{" "}
              {fullAccess && firstEvidence.documentId ? (
                <Link href={routes.document(firstEvidence.documentId)} className="text-foreground font-medium underline">
                  {firstEvidence.documentTitle}
                </Link>
              ) : (
                <span className="text-foreground font-medium">{firstEvidence.documentTitle}</span>
              )}{" "}
              · v{firstEvidence.documentVersionNumber} · {firstEvidence.locator}
            </div>
          </div>
        )}

        <Section title="Concepto principal">
          <p>{shown.mainConcept}</p>
        </Section>
        <Section title="Explicación introductoria">
          <p className="whitespace-pre-line">{shown.introExplanation}</p>
        </Section>
        <Section title="Explicación avanzada">
          <p className="text-muted-foreground whitespace-pre-line">{shown.advancedExplanation}</p>
        </Section>
        <DotList title="Puntos clave" items={shown.keyPoints} />
        <DotList title="Objetivos de aprendizaje" items={shown.learningObjectives} />
        <DotList title="Prerrequisitos" items={shown.prerequisites} />
        <DotList title="Limitaciones y advertencias" items={shown.limitations} tone="warning" />
        <Section title={`Citas del documento (${shown.evidence.length})`}>
          {shown.evidence.length === 0 ? (
            <p className="text-muted-foreground">Sin citas registradas.</p>
          ) : (
            <div className="space-y-2">
              {shown.evidence.map((e) => (
                <figure key={e.id} className="flex gap-2 rounded-lg border p-2.5 text-xs">
                  <Quote className="text-teal size-3.5 shrink-0" />
                  <div>
                    <blockquote className="italic">“{e.quote}”</blockquote>
                    <figcaption className="text-muted-foreground mt-1">
                      {e.documentTitle} · v{e.documentVersionNumber} · {e.locator} · {e.originalFilename}
                    </figcaption>
                  </div>
                </figure>
              ))}
            </div>
          )}
        </Section>
      </Panel>

      {consolidation && (consolidation.supersededBy || consolidation.incorporated.length > 0 || consolidation.sourceProposal) && (
        <Panel>
          <PanelTitle icon={<Layers className="text-teal size-4" />}>Consolidación</PanelTitle>
          {consolidation.supersededBy && (
            <div className="space-y-3 text-sm">
              <p>
                {consolidation.supersededReason === "duplicate_consolidation"
                  ? "Consolidación duplicada (mismas fichas fuente) de "
                  : "Incorporada en la ficha consolidada "}
                <Link href={routes.card(consolidation.supersededBy.cardId)} className="text-teal font-medium underline">
                  {consolidation.supersededBy.title}
                </Link>
                {consolidation.supersededAt && ` · ${formatDate(consolidation.supersededAt)}`}.
              </p>
              <p className="text-muted-foreground text-xs">
                Salió de la cola principal de revisión. Su contenido, versiones, citas e historial se conservan sin
                cambios. Si necesita una decisión propia, devolvela a la cola.
              </p>
              {can(actor, "cards:edit") && (
                <ActionForm action={restoreCardToQueueAction} submitLabel="Devolver a la cola de revisión" variant="outline">
                  <input type="hidden" name="cardId" value={card.id} />
                  <Input name="reason" required minLength={5} placeholder="Motivo (queda auditado)" />
                </ActionForm>
              )}
            </div>
          )}
          {consolidation.sourceProposal && (
            <p className="text-muted-foreground text-sm">
              Ficha consolidada a partir de {consolidation.sourceProposal.sourceCardIds?.length ?? 0} fichas originales
              {consolidation.sourceProposal.batchId && (
                <>
                  {" · "}
                  <Link
                    href={`/gerente/conocimiento/importar/${consolidation.sourceProposal.batchId}/propuesta/${consolidation.sourceProposal.id}`}
                    className="text-teal underline"
                  >
                    ver propuesta y citas
                  </Link>
                </>
              )}
              .
            </p>
          )}
          {consolidation.incorporated.length > 0 && (
            <div className="mt-3">
              <p className="text-sm font-medium">Fichas incorporadas ({consolidation.incorporated.length})</p>
              <ul className="mt-1 space-y-1 text-xs">
                {consolidation.incorporated.map((o) => (
                  <li key={o.cardId}>
                    <Link href={routes.card(o.cardId)} className="text-teal underline">
                      {o.title ?? o.cardId}
                    </Link>
                    <span className="text-muted-foreground">
                      {o.reason === "duplicate_consolidation" ? " · consolidación duplicada" : " · original"}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground mt-1 text-[11px]">
                Si esta ficha consolidada se rechaza o archiva, las incorporadas vuelven automáticamente a la cola.
              </p>
            </div>
          )}
        </Panel>
      )}

      {(canReview || showCommercial || showValidity || (fullAccess && shown.status === "draft" && isCurrent && !incorporated)) && (
        <div className="grid gap-5 xl:grid-cols-2">
          {canReview && (
            <Panel>
              <PanelTitle icon={<BadgeCheck className="text-success size-4" />}>Aprobación de contenido</PanelTitle>
              <p className="text-muted-foreground -mt-2 mb-4 text-xs">
                Publica esta versión como conocimiento oficial por el período de vigencia de su tipo de contenido. La autorización
                comercial es un paso posterior y separado.
              </p>
              {ownVersion ? (
                <Notice tone="warning">Redactaste esta versión: debe aprobarla otra persona (separación de funciones).</Notice>
              ) : (
                <ActionForm action={approveAction} submitLabel="Aprobar y publicar" variant="success">
                  <input type="hidden" name="versionId" value={shown.id} />
                  <input type="hidden" name="cardId" value={card.id} />
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="usageClassification">Clasificación de uso</Label>
                      <select id="usageClassification" name="usageClassification" required defaultValue="" className={selectClass}>
                        <option value="" disabled>
                          Selecciona…
                        </option>
                        {APPROVABLE_USAGE.map((u) => (
                          <option key={u} value={u}>
                            {USAGE_LABEL[u]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="contentType">Tipo de contenido</Label>
                      <select id="contentType" name="contentType" required defaultValue={shown.contentType ?? ""} className={selectClass}>
                        <option value="" disabled>
                          Selecciona…
                        </option>
                        {CONTENT_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {CONTENT_TYPE_LABEL[t]}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <p className="text-muted-foreground text-xs">Vigencia: {policyHint}</p>
                  <div className="space-y-1.5">
                    <Label htmlFor="expiresAt">Vencimiento explícito (obligatorio para precios; opcional para acortar)</Label>
                    <Input id="expiresAt" name="expiresAt" type="date" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="approve-notes">Observaciones (opcional)</Label>
                    <Textarea id="approve-notes" name="notes" rows={2} maxLength={2000} />
                  </div>
                </ActionForm>
              )}
            </Panel>
          )}

          {canReview && (
            <Panel>
              <PanelTitle icon={<Ban className="text-destructive size-4" />}>Rechazar</PanelTitle>
              <ActionForm action={rejectAction} submitLabel="Rechazar versión" variant="destructive">
                <input type="hidden" name="versionId" value={shown.id} />
                <input type="hidden" name="cardId" value={card.id} />
                <div className="space-y-1.5">
                  <Label htmlFor="reject-notes">Observaciones para el equipo de contenido (motivo)</Label>
                  <Textarea id="reject-notes" name="notes" rows={4} required minLength={10} maxLength={2000} />
                </div>
              </ActionForm>
            </Panel>
          )}

          {fullAccess && shown.status === "draft" && isCurrent && !incorporated && can(actor, "cards:edit") && (
            <Panel>
              <PanelTitle icon={<Sparkles className="text-teal size-4" />}>Borrador</PanelTitle>
              <ActionForm action={submitAction} submitLabel="Enviar a revisión" variant="secondary">
                <input type="hidden" name="versionId" value={shown.id} />
                <input type="hidden" name="cardId" value={card.id} />
              </ActionForm>
            </Panel>
          )}

          {showCommercial && (
            <Panel>
              <PanelTitle icon={<ShieldCheck className="text-info size-4" />}>Autorización comercial</PanelTitle>
              <p className="text-muted-foreground -mt-2 mb-4 text-xs">
                Habilita el uso de esta versión en mensajes para clientes. Decisión separada de la aprobación de contenido.
              </p>
              {ownVersion ? (
                <Notice tone="warning">Redactaste esta versión: otra persona debe autorizarla.</Notice>
              ) : (
                <ActionForm action={authorizeCommercialAction} submitLabel="Autorizar uso comercial">
                  <input type="hidden" name="versionId" value={shown.id} />
                  <input type="hidden" name="cardId" value={card.id} />
                  <label className="flex items-start gap-2 text-xs">
                    <input type="checkbox" name="confirm" required className="mt-0.5" />
                    Confirmo que el contenido de esta versión puede usarse en mensajes promocionales.
                  </label>
                  <Textarea name="notes" rows={2} maxLength={2000} placeholder="Observaciones (opcional)" aria-label="Observaciones" />
                </ActionForm>
              )}
            </Panel>
          )}

          {showValidity && (
            <Panel>
              <PanelTitle icon={<CalendarClock className="text-teal size-4" />}>Vigencia</PanelTitle>
              <div className="space-y-1 text-sm">
                <p>
                  {shown.contentType ? CONTENT_TYPE_LABEL[shown.contentType] : "—"} · vence{" "}
                  <span className="font-semibold">{formatDay(shown.expiresAt)}</span>
                </p>
                {shown.lastRevalidatedAt && (
                  <p className="text-muted-foreground text-xs">
                    Revalidada por {shown.lastRevalidatedByName} · {formatDate(shown.lastRevalidatedAt)}
                  </p>
                )}
              </div>
              {canValidityActions && (
                <div className="mt-4 space-y-4">
                  {ownVersion ? (
                    <p className="text-muted-foreground text-xs">Redactaste esta versión: otra persona debe revalidarla.</p>
                  ) : (
                    <ActionForm action={revalidateAction} submitLabel="Revalidar" variant="outline">
                      <input type="hidden" name="versionId" value={shown.id} />
                      <input type="hidden" name="cardId" value={card.id} />
                      <Label htmlFor="revalidate-exp" className="text-xs">
                        Nuevo vencimiento explícito (opcional; obligatorio para precios)
                      </Label>
                      <Input id="revalidate-exp" name="expiresAt" type="date" />
                    </ActionForm>
                  )}
                  <ActionForm action={invalidateAction} submitLabel="Invalidar ahora" variant="destructive">
                    <input type="hidden" name="versionId" value={shown.id} />
                    <input type="hidden" name="cardId" value={card.id} />
                    <Textarea
                      name="reason"
                      rows={2}
                      required
                      minLength={10}
                      placeholder="Cambio crítico que obliga a retirarla (p. ej. información desactualizada, error detectado)"
                      aria-label="Motivo de la invalidación"
                    />
                  </ActionForm>
                </div>
              )}
            </Panel>
          )}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-3">
        {(shown.reviewedAt || shown.reviewNotes) && (
          <Panel>
            <PanelTitle icon={<BadgeCheck className="text-teal size-4" />}>Revisión registrada</PanelTitle>
            <div className="space-y-1 text-sm">
              <p>
                Aprobación de contenido: {shown.reviewerName ?? "—"} · {formatDate(shown.reviewedAt)}
              </p>
              {shown.reviewNotes && <p className="text-muted-foreground">{shown.reviewNotes}</p>}
              {shown.commercialAuthorizedAt && (
                <p>
                  Autorización comercial: {shown.commercialAuthorizedByName} · {formatDate(shown.commercialAuthorizedAt)}
                </p>
              )}
            </div>
          </Panel>
        )}
        {fullAccess && (
          <Panel>
            <PanelTitle icon={<Layers className="text-teal size-4" />}>Versiones</PanelTitle>
            <ul className="space-y-1.5 text-sm">
              {versions.map((x) => (
                <li key={x.id} className="flex items-center justify-between gap-2">
                  <Link href={versionHref(x.id)} className={x.id === shown.id ? "font-semibold" : "hover:underline"}>
                    v{x.versionNumber}
                  </Link>
                  <StatusBadge kind="card" value={x.status} />
                </li>
              ))}
            </ul>
            {shown.changeSummary && <p className="text-muted-foreground mt-3 text-xs">Cambio: {shown.changeSummary}</p>}
            {index && (
              <div className="mt-3 border-t pt-3 text-xs">
                <AutoRefresh active={indexing} />
                <span className="text-muted-foreground">Índice semántico: </span>
                {index.indexed ? `indexada (${index.model})` : index.model ? "no indexada todavía" : "embeddings no configurados"}
                {index.lastJob?.lastError && <p className="text-destructive mt-1">{index.lastJob.lastError}</p>}
              </div>
            )}
          </Panel>
        )}
        {history.length > 0 && (
          <Panel>
            <PanelTitle icon={<History className="text-teal size-4" />}>Historial de decisiones</PanelTitle>
            <ol className="space-y-2.5 text-xs">
              {history.map(({ record, actorName }) => (
                <li key={record.id} className="border-teal border-l-2 pl-3">
                  <span className="font-semibold">{APPROVAL_ACTION_LABEL[record.action]}</span> · v
                  {versions.find((x) => x.id === record.cardVersionId)?.versionNumber} · {actorName}
                  <span className="text-muted-foreground block">{formatDate(record.createdAt)}</span>
                  {record.notes && <span className="text-muted-foreground block">{record.notes}</span>}
                </li>
              ))}
            </ol>
          </Panel>
        )}
      </div>

      {fullAccess && can(actor, "cards:archive") && !card.archivedAt && card.publishedVersionId && (
        <Panel>
          <PanelTitle>Archivar</PanelTitle>
          <p className="text-muted-foreground -mt-2 mb-3 text-xs">Retira la ficha definitivamente del conocimiento oficial. Se conserva el historial.</p>
          <ActionForm action={archiveAction} submitLabel="Archivar ficha" variant="outline">
            <input type="hidden" name="cardId" value={card.id} />
            <Textarea name="notes" rows={2} required minLength={10} placeholder="Motivo" aria-label="Motivo del archivo" />
          </ActionForm>
        </Panel>
      )}
    </div>
  );
}

function Notice({
  tone,
  children,
  icon,
}: {
  tone: "info" | "warning" | "danger" | "navy" | "muted";
  children: React.ReactNode;
  icon?: React.ReactNode;
}) {
  const bg = { info: "bg-info-soft", warning: "bg-warning-soft", danger: "bg-destructive-soft", navy: "bg-navy-soft", muted: "bg-muted" }[tone];
  return (
    <div className={cn("mt-4 flex gap-2 rounded-xl p-3 text-xs", bg)}>
      {icon ?? <Info className="size-4 shrink-0 opacity-70" />}
      <div>{children}</div>
    </div>
  );
}

function DotList({ title, items, tone = "teal" }: { title: string; items: string[]; tone?: "teal" | "warning" }) {
  if (items.length === 0) return null;
  return (
    <Section title={title}>
      <ul className="space-y-1.5">
        {items.map((k, i) => (
          <li key={i} className="flex gap-2">
            <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", tone === "teal" ? "bg-teal" : "bg-warning")} />
            {k}
          </li>
        ))}
      </ul>
    </Section>
  );
}

export { USAGE_TONE };
