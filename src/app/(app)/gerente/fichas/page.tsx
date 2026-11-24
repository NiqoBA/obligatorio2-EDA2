import { AudienceBadge } from "@/components/audience-badge";
import { AudienceFilterBar } from "@/components/audience-filter-bar";
import { parseAudienceFilter } from "@/lib/audience";
import Link from "next/link";
import { FileCheck2, Search } from "lucide-react";
import { Empty, Page, PageHeader, Panel, Pill } from "@/components/kit";
import { StatusBadge, UsageBadge, ValidityBadge } from "@/components/status-badge";
import { Input } from "@/components/ui/input";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { CARD_STATUS_LABEL, ORIGIN_LABEL, USAGE_LABEL, VALIDITY_LABEL } from "@/lib/labels";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { getDb } from "@/db/client";
import { isPlanMode } from "@/modules/catalog/authoring";
import { cn } from "@/lib/utils";
import { listCards, listCategories } from "@/modules/cards/service";
import { BULK_EXCLUSION_LABEL, previewBulkApproval } from "@/modules/cards/bulk-approve";
import { can } from "@/modules/auth/permissions";
import { assistantScopeHref } from "@/modules/assistant/contracts";
import { listBatchCardIds } from "@/modules/import/batch-service";
import { ActionForm } from "@/components/action-form";
import { bulkApproveAction } from "../../actions";
import { CardDetail } from "../../fichas/card-detail";
import { assistantTaskHref } from "@/modules/assistant/contracts";
import { buttonVariants } from "@/components/ui/button";

type Search = { status?: string; validity?: string; category?: string; q?: string; ficha?: string; v?: string; lote?: string; alcance?: string };
type Row = Awaited<ReturnType<typeof listCards>>[number];

const isPending = (c: Row) =>
  (c.status === "pending_review" || c.status === "draft") && !c.archivedAt && !c.supersededByCardId;

/**
 * Review views. The default ("Requieren decisión") shows ONLY cards that still need a
 * human decision: originals folded into an accepted consolidation are listed apart.
 */
const FILTERS: { key: string; label: string; hint?: string; match: (c: Row) => boolean }[] = [
  { key: "pending", label: "Requieren decisión", match: isPending },
  {
    key: "pending_consolidated",
    label: "Consolidadas pendientes",
    match: (c) => isPending(c) && !!c.isConsolidated,
  },
  {
    key: "pending_independent",
    label: "Independientes pendientes",
    match: (c) => isPending(c) && !c.isConsolidated,
  },
  {
    key: "incorporated",
    label: "Incorporadas en consolidaciones",
    hint: "Originales cubiertas por una ficha consolidada. Se conservan para trazabilidad; no requieren decisión propia.",
    match: (c) => !!c.supersededByCardId,
  },
  { key: "approved", label: CARD_STATUS_LABEL.approved!, match: (c) => c.status === "approved" },
  { key: "expiring_soon", label: VALIDITY_LABEL.expiring_soon!, match: (c) => c.validity === "expiring_soon" },
  { key: "expired", label: VALIDITY_LABEL.expired!, match: (c) => c.validity === "expired" },
  {
    key: "rejected",
    label: "Rechazadas o archivadas",
    match: (c) => c.status === "rejected" || c.status === "archived" || !!c.archivedAt,
  },
  { key: "all", label: "Todas", match: () => true },
];

/** Two-pane review screen (mockup layout) backed by real cards, versions and workflow. */
export default async function CardsReviewPage({ searchParams }: { searchParams: Promise<Search> }) {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  // Plan mode: the manager never reviews or approves loose cards; publishing the plan approves them.
  if (await isPlanMode(getDb(), scope.current.productId)) {
    return (
      <Page>
        <PageHeader eyebrow={`${scope.current.productName} · ${scope.current.marketName}`} title="Fichas" desc="Este producto se gestiona por plan de capacitación." />
        <Panel>
          <p className="text-sm">
            Acá no se revisan fichas una por una: el conocimiento se integra solo desde los documentos que subís y se aprueba al publicar el plan. Revisá el plan y pedile los cambios
            al Asistente.
          </p>
          <a href={assistantTaskHref("plan")} className={cn(buttonVariants({ size: "sm" }), "mt-3")} data-plan-link>
            Ver el plan de capacitación
          </a>
        </Panel>
      </Page>
    );
  }
  const sp = await searchParams;
  // Multi-country product: «Todos / Base / País» filter and badges. Single country: screen as before.
  const productCountries = scope.all.filter((x) => x.productId === scope.current.productId);
  const multi = productCountries.length > 1;
  const codeOf = (id: string) => scope.all.find((x) => x.marketId === id)?.marketCode;
  const audience = multi ? parseAudienceFilter(sp.alcance) : undefined;
  const base = { productId: scope.current.productId, marketId: scope.current.marketId, audience };

  // Independent reads in parallel (were sequential).
  const [allCards, categories, bulk, batchCards] = await Promise.all([
    listCards(actor, base),
    listCategories(actor, scope.current.productId),
    can(actor, "cards:review") ? previewBulkApproval(actor, base) : null,
    // «Revisar fichas» from a batch (Asistente / Lotes de carga): only that batch's cards.
    sp.lote ? listBatchCardIds(actor, sp.lote).catch(() => null) : null,
  ]);
  const lote = batchCards && batchCards.batch.productId === base.productId && batchCards.batch.marketId === base.marketId ? batchCards : null;
  const inLote = (c: Row) => !lote || lote.cardIds.has(c.cardId);
  const all = allCards.filter(inLote);
  const requested = sp.status ?? sp.validity;
  // Legacy links (?status=pending_review) land on the decision queue.
  const normalized = requested === "pending_review" || requested === "draft" ? "pending" : requested;
  const filterKey = FILTERS.some((f) => f.key === normalized) ? normalized! : sp.q ? "all" : "pending";
  const filter = FILTERS.find((f) => f.key === filterKey)!;
  const categoryId = categories.some((c) => c.id === sp.category) ? sp.category : undefined;
  const searched =
    categoryId || sp.q ? (await listCards(actor, { ...base, categoryId, q: sp.q?.slice(0, 200) || undefined })).filter(inLote) : all;
  const list = searched.filter(filter.match);
  const count = (f: (typeof FILTERS)[number]) => all.filter(f.match).length;
  const selectedId = list.some((c) => c.cardId === sp.ficha) ? sp.ficha! : list[0]?.cardId;
  const qs = (extra: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ q: sp.q, category: categoryId, lote: lote?.batch.id, alcance: audience, ...extra })) if (v) p.set(k, v);
    return `${routes.cardsReview}?${p.toString()}`;
  };
  const filterParam = (f: (typeof FILTERS)[number]) => ({ status: f.key });
  const consolidatedTotal = all.filter((c) => c.isConsolidated).length;
  const incorporatedTotal = count(FILTERS[3]!);

  return (
    <Page>
      <PageHeader
        eyebrow="Control de calidad"
        title="Revisión de fichas"
        desc={`Fichas de ${scope.current.productName} · ${scope.current.marketName}. Solo las versiones aprobadas y vigentes son conocimiento oficial; el uso comercial requiere una autorización separada.`}
      />
      {multi && (
        <div className="-mt-3 mb-5">
          <AudienceFilterBar current={audience!} marketLabel={scope.current.marketName} hrefFor={(f) => qs({ ...filterParam(filter), alcance: f })} />
        </div>
      )}
      {lote && (
        <Panel className="mb-4 flex flex-wrap items-center justify-between gap-2 text-sm" data-batch-filter>
          <span>
            Fichas del lote <strong>{lote.batch.title}</strong> ({all.length})
          </span>
          <span className="flex flex-wrap gap-3 text-xs">
            <Link href={`/gerente/conocimiento/importar/${lote.batch.id}`} className="text-teal font-semibold">
              Ver procesamiento
            </Link>
            <Link href={routes.cardsReview} className="text-teal font-semibold">
              Ver todas las fichas
            </Link>
          </span>
        </Panel>
      )}
      {batchCards && !lote && (
        <Panel className="mb-4 text-sm" data-batch-filter>
          El lote <strong>{batchCards.batch.title}</strong> es de otro producto o mercado.{" "}
          <a
            href={assistantScopeHref({ producto: batchCards.batch.productId, mercado: batchCards.batch.marketId }, `/gerente/fichas?lote=${batchCards.batch.id}`)}
            className="text-teal font-semibold"
          >
            Cambiar y ver sus fichas
          </a>
        </Panel>
      )}
      {bulk && bulk.total > 0 && filterKey === "pending" && !lote && (
        <Panel className="mb-4 space-y-2 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>Aprobar en bloque las que requieren decisión</strong>
            <span className="text-muted-foreground text-xs">
              {bulk.eligible.length} elegibles de {bulk.total} pendientes
            </span>
          </div>
          <p className="text-muted-foreground text-xs">
            Aprobar = validación de contenido: cada ficha queda publicada como conocimiento oficial (vigencia según su tipo) y
            disponible para el coach. Uso asignado: «Capacitación»; «Interno operativo» para SOP y material comercial
            ({bulk.commercialAsInternal} fichas). Nunca autoriza mensajes para clientes.
            {bulk.selfApprovals > 0 &&
              ` Incluye ${bulk.selfApprovals} fichas redactadas por vos: se aprueban como excepción a la separación de funciones y queda auditado.`}{" "}
            Se omiten las críticas, para decisión individual:{" "}
            {Object.entries(bulk.byReason)
              .map(([k, v]) => `${BULK_EXCLUSION_LABEL[k as keyof typeof BULK_EXCLUSION_LABEL]} (${v})`)
              .join(" · ") || "ninguna"}
            .
          </p>
          {bulk.eligible.length > 0 && (
            <details className="text-xs">
              <summary className="bg-success text-primary-foreground hover:bg-success/90 inline-flex cursor-pointer list-none items-center rounded-md px-3 py-2 text-sm font-semibold">
                Aprobar todas las fichas elegibles ({bulk.eligible.length})
              </summary>
              <ActionForm
                action={bulkApproveAction}
                submitLabel={`Aprobar ${bulk.eligible.length} fichas`}
                pendingLabel="Aprobando…"
                variant="success"
                className="mt-2 space-y-2"
              >
                <input type="hidden" name="productId" value={scope.current.productId} />
                <input type="hidden" name="marketId" value={scope.current.marketId} />
                <label className="block">
                  Escribí la cantidad de fichas a aprobar ({bulk.eligible.length}) para confirmar:
                  <Input name="confirmCount" required inputMode="numeric" className="bg-card mt-1 h-8 w-32" />
                </label>
                <Input name="notes" placeholder="Nota de revisión (opcional, queda auditada)" className="bg-card h-8" />
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="confirm" required /> Revisé el contenido y apruebo estas fichas como
                  conocimiento oficial.
                </label>
              </ActionForm>
            </details>
          )}
        </Panel>
      )}
      {(consolidatedTotal > 0 || incorporatedTotal > 0) && (
        <Panel className="mb-4 text-sm">
          <strong>Efecto de la consolidación:</strong> {consolidatedTotal} fichas consolidadas · {incorporatedTotal}{" "}
          fichas incorporadas fuera de la cola · {count(FILTERS[0]!)} fichas requieren decisión (
          {count(FILTERS[1]!)} consolidadas + {count(FILTERS[2]!)} independientes).
        </Panel>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Link
            key={f.key}
            href={qs(filterParam(f))}
            className={cn(
              "rounded-full border px-3.5 py-1.5 text-xs font-semibold transition",
              filterKey === f.key ? "border-navy bg-navy text-navy-foreground" : "bg-card hover:border-teal",
            )}
          >
            {f.label} ({count(f)})
          </Link>
        ))}
      </div>
      {filter.hint && <p className="text-muted-foreground mb-3 text-xs">{filter.hint}</p>}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-2 text-xs">
          <span className="text-muted-foreground">Clasificación de uso:</span>
          {Object.keys(USAGE_LABEL).map((u) => (
            <UsageBadge key={u} value={u} />
          ))}
        </div>
        <form method="get" className="flex gap-2">
          <input type="hidden" name="status" value={filter.key} />
          <select name="category" defaultValue={categoryId ?? ""} className="border-input bg-card h-9 rounded-md border px-2 text-xs" aria-label="Categoría">
            <option value="">Todas las categorías</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <Input name="q" defaultValue={sp.q ?? ""} placeholder="Buscar por título…" className="bg-card h-9 w-44" />
          <button type="submit" aria-label="Filtrar" className="bg-card hover:border-teal grid size-9 cursor-pointer place-items-center rounded-md border">
            <Search className="size-4" />
          </button>
        </form>
      </div>

      {all.length === 0 ? (
        <Empty
          icon={<FileCheck2 className="size-5" />}
          title={`Todavía no hay fichas de ${scope.current.productName}`}
          desc={`Las propuestas aparecen acá cuando se procesa material de ${scope.current.productName} · ${scope.current.marketName}.`}
          action={
            can(actor, "documents:upload") ? (
              <a href={assistantTaskHref("fichas", { producto: scope.current.productId, mercado: scope.current.marketId })} className={buttonVariants({ size: "sm" })}>
                Generar fichas
              </a>
            ) : (
              <Link href={routes.knowledge} className="text-teal text-sm font-semibold">
                Ir a Conocimiento →
              </Link>
            )
          }
        />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
          <div className="space-y-2">
            {list.length === 0 && <Panel className="text-muted-foreground text-sm">No hay fichas con este filtro.</Panel>}
            {list.map((c) => (
              <Link
                key={c.cardId}
                href={qs({ ...filterParam(filter), ficha: c.cardId })}
                scroll={false}
                className={cn(
                  "bg-card hover:border-teal block w-full rounded-xl border p-4 text-left transition",
                  selectedId === c.cardId && "border-teal ring-teal/20 ring-2",
                )}
              >
                <div className="flex flex-wrap gap-1">
                  {multi && <AudienceBadge scope={c.scope} audienceMarketIds={c.audienceMarketIds} codeOf={codeOf} />}
                  <UsageBadge value={c.usageClassification} />
                  <StatusBadge kind="card" value={c.status} />
                  <ValidityBadge value={c.validity} />
                  {c.isConsolidated && <Pill tone="info">Consolidada</Pill>}
                  {c.supersededByCardId && (
                    <Pill tone="muted">{c.supersededReason === "duplicate_consolidation" ? "Duplicada" : "Incorporada"}</Pill>
                  )}
                </div>
                <div className="mt-2 text-sm font-semibold">{c.title}</div>
                <div className="text-muted-foreground mt-1 text-xs">
                  v{c.versionNumber} · {ORIGIN_LABEL[c.origin]} · {c.category ?? "Sin categoría"}
                  {c.publishedVersionId && c.publishedVersionId !== c.versionId && (
                    <Pill tone="info" className="ml-1">
                      hay versión publicada
                    </Pill>
                  )}
                </div>
              </Link>
            ))}
          </div>
          <div className="min-w-0">
            {selectedId ? (
              <CardDetail actor={actor} cardId={selectedId} versionId={selectedId === sp.ficha ? sp.v : undefined} embedded />
            ) : (
              <Panel className="text-muted-foreground text-sm">Selecciona una ficha.</Panel>
            )}
          </div>
        </div>
      )}
    </Page>
  );
}
