import { AudienceBadge } from "@/components/audience-badge";
import { AudienceFilterBar } from "@/components/audience-filter-bar";
import { parseAudienceFilter } from "@/lib/audience";
import Link from "next/link";
import { AlertTriangle, BookMarked, ChevronRight, Eye, FileText, History, Layers, Library, MessageSquareQuote, Package } from "lucide-react";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Page, PageHeader, Panel, PanelTitle, Pill, Stat } from "@/components/kit";
import { ConfidentialityBadge, StatusBadge } from "@/components/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { APPROVAL_ACTION_LABEL, DOCUMENT_TYPE_LABEL, formatDate } from "@/lib/labels";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { assistantTaskHref } from "@/modules/assistant/contracts";
import { can } from "@/modules/auth/permissions";
import { listCards } from "@/modules/cards/service";
import { listClaimsForManager } from "@/modules/claims/service";
import { listDocuments } from "@/modules/documents/service";
import { knowledgeAttention, listImportBatches } from "@/modules/import/batch-service";
import { listReferences } from "@/modules/references/service";
import { recentDecisions } from "@/modules/supervision/service";

/** Real ingestion stages (statuses of the current document version). */
const STAGES = [
  { key: "uploaded", label: "Documento cargado" },
  { key: "processing", label: "Extracción y generación de fichas" },
  { key: "review", label: "Revisión" },
  { key: "available", label: "Disponible para capacitación" },
] as const;

export default async function KnowledgePage({ searchParams }: { searchParams: Promise<{ alcance?: string }> }) {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const s = { productId: scope.current.productId, marketId: scope.current.marketId };
  // Multi-country product: «Todos / Base / País» filter (documents and cards) and badges.
  const multi = scope.all.filter((x) => x.productId === s.productId).length > 1;
  const codeOf = (id: string) => scope.all.find((x) => x.marketId === id)?.marketCode;
  const audience = multi ? parseAudienceFilter((await searchParams).alcance) : undefined;
  const [docs, cards, decisions, refs, attention, batches, claims] = await Promise.all([
    listDocuments(actor, { ...s, audience }),
    listCards(actor, { ...s, audience }),
    recentDecisions(actor, s, 6),
    listReferences(actor, s),
    knowledgeAttention(actor, s),
    listImportBatches(actor, s),
    can(actor, "cards:read_all") ? listClaimsForManager(actor, s) : Promise.resolve([]),
  ]);
  const ctx = { producto: s.productId, mercado: s.marketId };
  const openConflicts = attention.conflicts.reduce((n, c) => n + c.count, 0);
  const approvedClaims = claims.filter((c) => c.shareable).length;
  const inProgress = docs.some((d) => d.currentVersion && ["uploaded", "processing"].includes(d.currentVersion.status));
  const pending = cards.filter((c) => c.status === "pending_review" && !c.supersededByCardId && !c.archivedAt).length;
  const published = cards.filter((c) => c.publishedVersionId && !c.archivedAt && ["in_force", "expiring_soon"].includes(c.validity)).length;
  const stageCount = {
    uploaded: docs.filter((d) => d.currentVersion?.status === "uploaded").length,
    processing: docs.filter((d) => d.currentVersion?.status === "processing").length,
    review: pending,
    available: published,
  };

  return (
    <Page>
      <PageHeader
        eyebrow="Base de conocimiento"
        title="Gestión de conocimiento"
        desc={`${scope.current.productName} · ${scope.current.marketName}. Controla qué contenido llega a la capacitación: nada se publica sin revisión humana.`}
        actions={
          <div className="flex flex-wrap gap-2">
            {can(actor, "catalog:manage") && (
              <a href={assistantTaskHref("producto", { mercado: s.marketId })} className={buttonVariants({ variant: "outline" })} data-task="producto">
                Agregar producto
              </a>
            )}
            {can(actor, "documents:upload") && (
              <>
                <a href={assistantTaskHref("fichas", ctx)} className={buttonVariants({ variant: "outline" })} data-task="fichas">
                  Generar fichas
                </a>
                <a href={assistantTaskHref("material", ctx)} className={buttonVariants()} data-task="material">
                  Cargar material
                </a>
              </>
            )}
          </div>
        }
      />
      {multi && (
        <div className="-mt-3 mb-5">
          <AudienceFilterBar current={audience!} marketLabel={scope.current.marketName} hrefFor={(f) => `${routes.knowledge}?alcance=${f}`} />
        </div>
      )}

      <nav className="mb-5 grid gap-3 sm:grid-cols-3" aria-label="Secciones de conocimiento">
        {[
          { href: routes.importBatches, icon: Layers, title: "Lotes de carga", hint: `${batches.length} ${batches.length === 1 ? "lote" : "lotes"}` },
          { href: routes.cardsReview, icon: BookMarked, title: "Fichas", hint: `${pending} pendientes de revisión · ${published} vigentes` },
          { href: "/gerente/conocimiento/mensajes", icon: MessageSquareQuote, title: "Mensajes para compartir", hint: `${approvedClaims} ${approvedClaims === 1 ? "aprobado" : "aprobados"}` },
        ].map((n) => (
          <Link key={n.href} href={n.href} className="bg-card shadow-card hover:border-teal flex items-start gap-3 rounded-2xl border p-4" data-section={n.title}>
            <n.icon className="text-teal mt-0.5 size-5 shrink-0" aria-hidden />
            <span>
              <span className="block text-sm font-semibold">{n.title}</span>
              <span className="text-muted-foreground block text-xs">{n.hint}</span>
            </span>
          </Link>
        ))}
      </nav>

      {(pending > 0 || attention.batches.length > 0 || openConflicts > 0) && (
        <Panel className="mb-5" data-attention>
          <PanelTitle icon={<AlertTriangle className="text-warning size-4" />}>Requiere atención</PanelTitle>
          <ul className="space-y-2 text-sm">
            {pending > 0 && (
              <li className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {pending} {pending === 1 ? "ficha pendiente" : "fichas pendientes"} de revisión
                </span>
                <Link href={`${routes.cardsReview}?status=pending`} className={buttonVariants({ size: "sm", variant: "outline" })}>
                  Revisar fichas
                </Link>
              </li>
            )}
            {attention.batches.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Lote <strong>{b.title}</strong>
                  {b.status === "failed" ? " · el procesamiento falló" : ""}
                  {b.failedCount > 0 ? ` · ${b.failedCount} con error` : ""}
                  {b.needsAttentionCount > 0 ? ` · ${b.needsAttentionCount} requieren atención` : ""}
                </span>
                <Link href={routes.importBatch(b.id)} className={buttonVariants({ size: "sm", variant: "outline" })}>
                  Ver procesamiento
                </Link>
              </li>
            ))}
            {attention.conflicts.map((c) => (
              <li key={c.batchId ?? "sin-lote"} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {c.count} {c.count === 1 ? "conflicto" : "conflictos"} por resolver{c.title ? <> en el lote <strong>{c.title}</strong></> : ""}
                </span>
                {c.batchId && (
                  <Link href={routes.importBatch(c.batchId)} className={buttonVariants({ size: "sm", variant: "outline" })}>
                    Resolver
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel className="mb-5">
        <PanelTitle>Flujo de contenido</PanelTitle>
        <div className="flex flex-wrap items-center gap-2">
          {STAGES.map((st, i) => (
            <div key={st.key} className="flex items-center gap-2">
              <div className="bg-muted/40 flex items-center gap-2 rounded-xl border px-3 py-2">
                <span className="bg-navy text-navy-foreground grid size-6 place-items-center rounded-full text-[11px] font-semibold">{i + 1}</span>
                <span className="text-sm font-medium">{st.label}</span>
                <span className="text-muted-foreground text-xs">({stageCount[st.key]})</span>
              </div>
              {i < STAGES.length - 1 && <ChevronRight className="text-muted-foreground size-4" />}
            </div>
          ))}
        </div>
        <p className="text-muted-foreground mt-3 text-xs">
          Etapas reales del procesamiento: los documentos avanzan solos; las fichas solo pasan a «Disponible» tras la aprobación.
        </p>
        <div className="mt-2">
          <AutoRefresh active={inProgress} />
        </div>
      </Panel>

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Producto" value={scope.current.productName} hint={scope.current.marketName} icon={<Package className="text-teal size-4" />} />
        <Stat label="Documentos cargados" value={docs.length} icon={<FileText className="text-teal size-4" />} />
        <Stat label="Fichas generadas" value={cards.length} hint={`${published} vigentes`} icon={<BookMarked className="text-teal size-4" />} />
        <Stat label="Pendientes de revisión" value={pending} icon={<Eye className="text-teal size-4" />} />
      </div>

      <Panel>
        <PanelTitle>Documentos</PanelTitle>
        {docs.length === 0 ? (
          <Empty
            icon={<Library className="size-5" />}
            title="Aún no hay documentos"
            desc={`Cargá material aprobado de ${scope.current.productName} para ${scope.current.marketName} desde el Asistente para generar propuestas de fichas.`}
            action={
              can(actor, "documents:upload") ? (
                <a href={assistantTaskHref("material", { producto: scope.current.productId, mercado: scope.current.marketId })} className={buttonVariants({ size: "sm" })} data-empty-load-material>
                  Cargar material
                </a>
              ) : undefined
            }
          />
        ) : (
          <div className="-mx-5 overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="text-muted-foreground border-b text-left text-xs">
                  {["Nombre", "Tipo", "Confidencialidad", "Fecha", "Estado", "Fichas", "Acciones"].map((h) => (
                    <th key={h} className="px-5 pb-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id} className="border-b last:border-0">
                    <td className="max-w-72 px-5 py-3">
                      <Link href={routes.document(d.id)} className="flex items-center gap-2 font-medium hover:underline">
                        <FileText className="text-teal size-4 shrink-0" />
                        <span className="truncate">{d.title}</span>
                        {multi && <AudienceBadge scope={d.scope} audienceMarketIds={d.audienceMarketIds} codeOf={codeOf} />}
                      </Link>
                      {d.currentVersion && (
                        <span className="text-muted-foreground block truncate pl-6 text-xs">
                          v{d.currentVersion.versionNumber} · {d.currentVersion.originalFilename}
                        </span>
                      )}
                    </td>
                    <td className="px-5">{DOCUMENT_TYPE_LABEL[d.documentType]}</td>
                    <td className="px-5">
                      <ConfidentialityBadge value={d.confidentiality} />
                    </td>
                    <td className="text-muted-foreground px-5 text-xs">{formatDate(d.createdAt)}</td>
                    <td className="px-5">{d.currentVersion && <StatusBadge kind="version" value={d.currentVersion.status} />}</td>
                    <td className="px-5">{d.proposedCards}</td>
                    <td className="px-5">
                      <div className="flex gap-1">
                        <Link href={routes.document(d.id)} className={buttonVariants({ size: "sm", variant: "outline" })}>
                          Ver procesamiento
                        </Link>
                        {d.proposedCards > 0 && (
                          <Link href={`${routes.cardsReview}?status=pending`} className={buttonVariants({ size: "sm", variant: "ghost" })}>
                            Revisar fichas
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Panel>
          <PanelTitle icon={<History className="text-teal size-4" />}>Historial de aprobaciones</PanelTitle>
          {decisions.length === 0 ? (
            <p className="text-muted-foreground text-sm">Todavía no hay decisiones registradas.</p>
          ) : (
            <ul className="space-y-3 text-sm">
              {decisions.map((h) => (
                <li key={h.id} className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={routes.cardReview(h.cardId)} className="block truncate font-medium hover:underline">
                      {h.title} · v{h.versionNumber}
                    </Link>
                    <div className="text-muted-foreground text-xs">
                      {h.actorName} · {formatDate(h.createdAt)}
                    </div>
                  </div>
                  <Pill tone={h.action === "rejected" || h.action === "invalidated" ? "danger" : h.action === "submitted" ? "info" : "success"}>
                    {APPROVAL_ACTION_LABEL[h.action]}
                  </Pill>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel>
          <PanelTitle
            icon={<BookMarked className="text-teal size-4" />}
            action={
              <Link href={routes.references} className="text-teal text-xs font-semibold">
                Ver todas
              </Link>
            }
          >
            Fuentes utilizadas
          </PanelTitle>
          {refs.length === 0 ? (
            <p className="text-muted-foreground text-sm">Las referencias citadas en los documentos aparecerán aquí.</p>
          ) : (
            <ul className="text-muted-foreground space-y-2 text-xs">
              {refs.slice(0, 6).map((r) => (
                <li key={r.reference.id} className="border-teal border-l-2 pl-2">
                  {r.reference.citationText}
                  {!r.reference.isVerified && <span className="text-warning ml-1">(sin verificar)</span>}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </Page>
  );
}
