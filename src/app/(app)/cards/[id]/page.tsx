import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
import { StatusBadge, UsageBadge, ValidityBadge } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { requireActorOrRedirect } from "@/lib/auth/current";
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
import { can } from "@/modules/auth/permissions";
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
} from "../../actions";

const selectClass = "border-input h-8 w-full rounded-lg border bg-transparent px-2.5 text-sm";

export default async function CardDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ v?: string }>;
}) {
  const { id } = await params;
  const { v } = await searchParams;
  const actor = await requireActorOrRedirect();
  const detail = await getCardDetail(actor, id).catch((e) => {
    if (isDomainError(e) && ["NOT_FOUND", "FORBIDDEN"].includes(e.code)) notFound();
    throw e;
  });
  const { card, versions, history, index, fullAccess } = detail;
  const policies = await listValidityPolicies(actor);
  const policyHint = policies
    .map((p) => `${CONTENT_TYPE_LABEL[p.contentType]}: ${p.requiresExplicitExpiry ? "vencimiento explícito" : `${p.validityMonths} meses`}`)
    .join(" · ");

  const defaultVersionId = fullAccess ? card.currentVersionId : card.publishedVersionId;
  const shown = versions.find((x) => x.id === v) ?? versions.find((x) => x.id === defaultVersionId) ?? versions[0];
  if (!shown) notFound();
  const isCurrent = shown.id === card.currentVersionId;
  const isPublished = shown.id === card.publishedVersionId;
  const ownVersion = !!shown.authorId && shown.authorId === actor.userId;
  const inForce = shown.validity === "in_force" || shown.validity === "expiring_soon";
  const canReview = can(actor, "cards:review") && isCurrent && shown.status === "pending_review" && !card.archivedAt;
  const showCommercial =
    fullAccess && isPublished && inForce && shown.usageClassification !== "commercial_authorized" && can(actor, "commercial_approve") && !card.archivedAt;
  const showValidityActions = fullAccess && isPublished && shown.status === "approved" && can(actor, "cards:review") && !card.archivedAt;
  const indexing = index?.lastJob && ["queued", "running"].includes(index.lastJob.status);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link href="/cards" className="text-muted-foreground text-sm hover:underline">
          ← Fichas
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold">{shown.title}</h1>
          <StatusBadge kind="card" value={shown.status} />
          {shown.status === "approved" && <ValidityBadge value={shown.validity} />}
          <UsageBadge value={shown.usageClassification} />
        </div>
        <p className="text-muted-foreground text-sm">
          Versión {shown.versionNumber}
          {isPublished && " · publicada"}
          {isCurrent && !isPublished && fullAccess && " · versión de trabajo"} · {ORIGIN_LABEL[shown.origin]}
          {shown.authorName && ` por ${shown.authorName}`} · {shown.category ?? "Sin categoría"} · {DIFFICULTY_LABEL[shown.difficulty]}
          {shown.contentType && ` · ${CONTENT_TYPE_LABEL[shown.contentType]}`}
        </p>
        {card.archivedAt && (
          <Alert>
            <AlertDescription>Ficha archivada el {formatDate(card.archivedAt)}. No forma parte del conocimiento oficial.</AlertDescription>
          </Alert>
        )}
        {shown.status === "approved" && !inForce && (
          <Alert variant="destructive">
            <AlertDescription>
              {shown.invalidatedAt
                ? `Invalidada el ${formatDate(shown.invalidatedAt)} por ${shown.invalidatedByName ?? "—"}: ${shown.invalidationReason}`
                : `Vencida el ${formatDay(shown.expiresAt)}.`}{" "}
              No aparece en consultas oficiales; su historial se conserva.
            </AlertDescription>
          </Alert>
        )}
        {fullAccess && card.publishedVersionId && !isPublished && (
          <Alert>
            <AlertDescription>
              Esta no es la versión publicada.{" "}
              <Link href={`/cards/${card.id}?v=${card.publishedVersionId}`} className="underline">
                Ver versión publicada
              </Link>
            </AlertDescription>
          </Alert>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-6">
          <Section title="Concepto principal">{shown.mainConcept}</Section>
          <Section title="Explicación introductoria">{shown.introExplanation}</Section>
          <Section title="Explicación avanzada">{shown.advancedExplanation}</Section>
          <ListSection title="Puntos clave" items={shown.keyPoints} />
          <ListSection title="Objetivos de aprendizaje" items={shown.learningObjectives} />
          <ListSection title="Prerrequisitos" items={shown.prerequisites} />
          <ListSection title="Limitaciones y advertencias" items={shown.limitations} />

          <section className="space-y-2">
            <h2 className="font-medium">Evidencia y referencias ({shown.evidence.length})</h2>
            {shown.evidence.length === 0 && <p className="text-muted-foreground text-sm">Sin evidencia registrada.</p>}
            {shown.evidence.map((e) => (
              <figure key={e.id} className="bg-muted/40 rounded-lg border p-3 text-sm">
                <blockquote className="border-l-2 pl-3 italic">“{e.quote}”</blockquote>
                <figcaption className="text-muted-foreground mt-2 text-xs">
                  {fullAccess && e.documentId ? (
                    <Link href={`/documents/${e.documentId}`} className="underline">
                      {e.documentTitle}
                    </Link>
                  ) : (
                    e.documentTitle
                  )}{" "}
                  · v{e.documentVersionNumber} · {e.locator} · {e.originalFilename}
                </figcaption>
              </figure>
            ))}
          </section>
        </div>

        <aside className="space-y-4">
          {canReview && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Aprobación científica</CardTitle>
                <CardDescription>
                  Publica esta versión como conocimiento oficial por el período de vigencia de su tipo de contenido. La autorización
                  comercial es un paso posterior y separado.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                {ownVersion ? (
                  <Alert>
                    <AlertDescription>Redactaste esta versión: debe aprobarla otra persona (separación de funciones).</AlertDescription>
                  </Alert>
                ) : (
                  <ActionForm action={approveAction} submitLabel="Aprobar y publicar">
                    <input type="hidden" name="versionId" value={shown.id} />
                    <input type="hidden" name="cardId" value={card.id} />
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
                      <p className="text-muted-foreground text-xs">Vigencia: {policyHint}</p>
                    </div>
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
                <ActionForm action={rejectAction} submitLabel="Rechazar" variant="destructive">
                  <input type="hidden" name="versionId" value={shown.id} />
                  <input type="hidden" name="cardId" value={card.id} />
                  <div className="space-y-1.5">
                    <Label htmlFor="reject-notes">Motivo del rechazo</Label>
                    <Textarea id="reject-notes" name="notes" rows={3} required minLength={10} maxLength={2000} />
                  </div>
                </ActionForm>
              </CardContent>
            </Card>
          )}

          {showCommercial && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Autorización comercial</CardTitle>
                <CardDescription>
                  Habilita el uso de esta versión en mensajes promocionales. Decisión separada de la aprobación científica.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {ownVersion ? (
                  <Alert>
                    <AlertDescription>Redactaste esta versión: otra persona debe autorizarla.</AlertDescription>
                  </Alert>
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
              </CardContent>
            </Card>
          )}

          {fullAccess && isPublished && shown.status === "approved" && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Vigencia</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-sm">
                <div className="space-y-1">
                  <p>
                    {shown.contentType ? CONTENT_TYPE_LABEL[shown.contentType] : "—"} · vence {formatDay(shown.expiresAt)}
                  </p>
                  {shown.lastRevalidatedAt && (
                    <p className="text-muted-foreground text-xs">
                      Revalidada por {shown.lastRevalidatedByName} · {formatDate(shown.lastRevalidatedAt)}
                    </p>
                  )}
                </div>
                {showValidityActions && !shown.invalidatedAt && (
                  <>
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
                        placeholder="Cambio crítico que obliga a retirarla (p. ej. nueva guía, error detectado)"
                        aria-label="Motivo de la invalidación"
                      />
                    </ActionForm>
                  </>
                )}
              </CardContent>
            </Card>
          )}

          {fullAccess && can(actor, "cards:edit") && isCurrent && !card.archivedAt && (
            <Card>
              <CardContent className="space-y-3 pt-4">
                <Link href={`/cards/${card.id}/edit`} className={buttonVariants({ variant: "outline" })}>
                  Editar (crea una nueva versión)
                </Link>
                {shown.status === "draft" && (
                  <ActionForm action={submitAction} submitLabel="Enviar a revisión" variant="secondary">
                    <input type="hidden" name="versionId" value={shown.id} />
                    <input type="hidden" name="cardId" value={card.id} />
                  </ActionForm>
                )}
              </CardContent>
            </Card>
          )}

          {(shown.reviewedAt || shown.reviewNotes) && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Revisión registrada</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-sm">
                <p>
                  Aprobación científica: {shown.reviewerName ?? "—"} · {formatDate(shown.reviewedAt)}
                </p>
                {shown.reviewNotes && <p className="text-muted-foreground">{shown.reviewNotes}</p>}
                {shown.commercialAuthorizedAt && (
                  <p>
                    Autorización comercial: {shown.commercialAuthorizedByName} · {formatDate(shown.commercialAuthorizedAt)}
                  </p>
                )}
              </CardContent>
            </Card>
          )}

          {fullAccess && index && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Índice semántico</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-sm">
                <AutoRefresh active={!!indexing} />
                <p>
                  {index.indexed
                    ? `Indexada (${index.model})`
                    : index.model
                      ? "No indexada todavía"
                      : "No indexada: embeddings no configurados"}
                </p>
                {index.lastJob?.lastError && <p className="text-destructive text-xs">{index.lastJob.lastError}</p>}
              </CardContent>
            </Card>
          )}

          {fullAccess && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Versiones</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1 text-sm">
                  {versions.map((x) => (
                    <li key={x.id} className="flex items-center justify-between gap-2">
                      <Link href={`/cards/${card.id}?v=${x.id}`} className={x.id === shown.id ? "font-semibold" : "hover:underline"}>
                        v{x.versionNumber}
                      </Link>
                      <StatusBadge kind="card" value={x.status} />
                    </li>
                  ))}
                </ul>
                {shown.changeSummary && <p className="text-muted-foreground mt-3 text-xs">Cambio: {shown.changeSummary}</p>}
              </CardContent>
            </Card>
          )}

          {history.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Historial de decisiones</CardTitle>
              </CardHeader>
              <CardContent>
                <ol className="space-y-2 text-xs">
                  {history.map(({ record, actorName }) => (
                    <li key={record.id}>
                      <span className="font-medium">{APPROVAL_ACTION_LABEL[record.action]}</span> · v
                      {versions.find((x) => x.id === record.cardVersionId)?.versionNumber} · {actorName} · {formatDate(record.createdAt)}
                      {record.notes && <span className="text-muted-foreground block">{record.notes}</span>}
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          )}

          {fullAccess && can(actor, "cards:archive") && !card.archivedAt && card.publishedVersionId && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Archivar</CardTitle>
                <CardDescription>Retira la ficha definitivamente. Se conserva el historial.</CardDescription>
              </CardHeader>
              <CardContent>
                <ActionForm action={archiveAction} submitLabel="Archivar ficha" variant="destructive">
                  <input type="hidden" name="cardId" value={card.id} />
                  <Textarea name="notes" rows={2} required minLength={10} placeholder="Motivo" aria-label="Motivo del archivo" />
                </ActionForm>
              </CardContent>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1">
      <h2 className="font-medium">{title}</h2>
      <p className="text-sm leading-relaxed whitespace-pre-line">{children}</p>
    </section>
  );
}

function ListSection({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <section className="space-y-1">
      <h2 className="font-medium">{title}</h2>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {items.map((i, idx) => (
          <li key={idx}>{i}</li>
        ))}
      </ul>
    </section>
  );
}
