import Link from "next/link";
import { notFound } from "next/navigation";
import { BookOpen, MapPin, Package, Quote, Search } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Empty, Page, PageHeader, Panel, PanelTitle, Pill } from "@/components/kit";
import { UsageBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDomainError } from "@/lib/errors";
import { USAGE_LABEL, formatDate, formatDay } from "@/lib/labels";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { can } from "@/modules/auth/permissions";
import { OFFICIAL_USAGE, type OfficialUsage, type SearchResult, searchKnowledge } from "@/modules/retrieval/search";
import { requeueIndexesAction } from "../actions";

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string; usage?: string | string[] }> }) {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "knowledge:search")) notFound();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 1000);
  const requested = (Array.isArray(sp.usage) ? sp.usage : sp.usage ? [sp.usage] : []).filter((u): u is OfficialUsage =>
    (OFFICIAL_USAGE as readonly string[]).includes(u),
  );
  const usage = requested.length > 0 ? requested : [...OFFICIAL_USAGE];

  let results: SearchResult[] | null = null;
  let error: string | null = null;
  if (q.trim().length > 0) {
    try {
      results = await searchKnowledge(actor, {
        query: q,
        productId: scope.current.productId,
        marketId: scope.current.marketId,
        usageClassifications: usage,
      });
    } catch (e) {
      if (isDomainError(e)) error = e.message;
      else if (e instanceof Error && e.name === "ZodError") error = "La consulta debe tener al menos 3 caracteres.";
      else throw e;
    }
  }

  return (
    <Page className="max-w-5xl">
      <PageHeader
        eyebrow="Base de conocimiento aprobada"
        title="Búsqueda semántica"
        desc={`Consultá solo fichas aprobadas, vigentes y no invalidadas de ${scope.current.productName} en ${scope.current.marketName}. El contenido pendiente, rechazado, vencido o de otros productos y mercados nunca aparece acá.`}
      />
      <Panel className="mb-5">
        <form method="get" className="space-y-3">
          <div className="flex gap-2">
            <Input name="q" defaultValue={q} placeholder="Ej.: ¿qué incluye el producto y para quién es?" className="h-10" aria-label="Consulta" />
            <Button type="submit" className="h-10">
              <Search className="size-4" />
              Buscar
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <Package className="text-teal size-3.5" />
              {scope.current.productName}
              <MapPin className="text-teal ml-2 size-3.5" />
              {scope.current.marketName}
            </span>
            {OFFICIAL_USAGE.map((u) => (
              <label key={u} className="flex items-center gap-1.5 text-xs">
                <input type="checkbox" name="usage" value={u} defaultChecked={usage.includes(u)} />
                {USAGE_LABEL[u]}
              </label>
            ))}
          </div>
        </form>
      </Panel>

      {error && <div className="bg-destructive-soft text-destructive mb-5 rounded-xl p-3 text-sm">{error}</div>}
      {!results && !error && (
        <Empty
          icon={<Search className="size-5" />}
          title="Consulta el conocimiento oficial"
          desc="Escribe una pregunta: se buscará por significado entre las fichas aprobadas, con su fuente, versión y referencia."
        />
      )}
      {results && results.length === 0 && (
        <Empty
          icon={<BookOpen className="size-5" />}
          title="Sin resultados en el conocimiento oficial"
          desc={`Puede significar que el tema todavía no tiene fichas aprobadas y vigentes de ${scope.current.productName} en ${scope.current.marketName}. Los resultados de otros productos y mercados nunca aparecen acá.`}
        />
      )}
      {results && results.length > 0 && (
        <ol className="space-y-4">
          {results.map((r) => (
            <li key={r.cardVersionId}>
              <Panel>
                <div className="flex flex-wrap items-center gap-1.5">
                  <UsageBadge value={r.usageClassification} />
                  <Pill tone="muted">v{r.versionNumber}</Pill>
                  <Pill tone="muted">{scope.current.productName}</Pill>
                  <Pill tone="muted">{scope.current.marketName}</Pill>
                  <span className="text-muted-foreground ml-auto text-xs">Similitud {r.score.toFixed(3)}</span>
                </div>
                <Link href={routes.card(r.cardId)} className="hover:text-teal mt-2 block font-semibold">
                  {r.title}
                </Link>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  {r.category ?? "Sin categoría"} · revisada {formatDate(r.reviewedAt)} · vigente hasta {formatDay(r.expiresAt)}
                </p>
                <p className="mt-3 text-sm">{r.mainConcept}</p>
                {r.limitations.length > 0 && <p className="text-muted-foreground mt-2 text-xs">Limitaciones: {r.limitations.join(" · ")}</p>}
                <div className="mt-4 space-y-2">
                  <div className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">Fuente y referencia</div>
                  {r.citations.length === 0 && <p className="text-muted-foreground text-xs">Sin citas registradas.</p>}
                  {r.citations.map((c, i) => (
                    <figure key={i} className="flex gap-2 rounded-lg border p-2.5 text-xs">
                      <Quote className="text-teal size-3.5 shrink-0" />
                      <div>
                        <blockquote className="italic">“{c.quote}”</blockquote>
                        <figcaption className="text-muted-foreground mt-1">
                          {c.documentTitle} · versión del documento {c.documentVersionNumber} · {c.locator} · {c.originalFilename}
                        </figcaption>
                      </div>
                    </figure>
                  ))}
                </div>
              </Panel>
            </li>
          ))}
        </ol>
      )}

      {can(actor, "cards:review") && (
        <Panel className="mt-6 max-w-md">
          <PanelTitle>Mantenimiento del índice</PanelTitle>
          <p className="text-muted-foreground -mt-2 mb-3 text-xs">
            Encola la indexación de fichas publicadas que aún no tienen embeddings del modelo actual.
          </p>
          <ActionForm action={requeueIndexesAction} submitLabel="Reindexar faltantes" variant="outline">
            <input type="hidden" name="marketId" value={scope.current.marketId} />
          </ActionForm>
        </Panel>
      )}
    </Page>
  );
}
