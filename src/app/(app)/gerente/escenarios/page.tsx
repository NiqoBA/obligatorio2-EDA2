import { AudienceBadge } from "@/components/audience-badge";
import { AudienceFilterBar } from "@/components/audience-filter-bar";
import { parseAudienceFilter } from "@/lib/audience";
import Link from "next/link";
import { Plus, Settings2 } from "lucide-react";
import { Empty, Page, PageHeader, Panel, Pill } from "@/components/kit";
import { buttonVariants } from "@/components/ui/button";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getPageScope } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { assistantTaskHref } from "@/modules/assistant/contracts";
import { can } from "@/modules/auth/permissions";
import { listScenariosForManager } from "@/modules/roleplay/scenario-service";
import { selectScopeAction } from "../../shell-actions";

type SP = Promise<{ estado?: string; alcance?: string }>;

const STATUS = [
  { key: "todos", label: "Todos" },
  { key: "draft", label: "Borradores" },
  { key: "published", label: "Publicados" },
  { key: "archived", label: "Archivados" },
] as const;
const STATUS_LABEL: Record<string, string> = { draft: "Borrador", published: "Publicado", archived: "Archivado" };

/**
 * Escenarios: find, review and manage existing scenarios. Creating one happens in the Asistente
 * («Crear escenario» opens that task with the product × market of the filter).
 */
export default async function EscenariosPage({ searchParams }: { searchParams: SP }) {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "roleplay:manage")) {
    return (
      <Page>
        <PageHeader title="Escenarios" desc="Sin permiso para gestionar escenarios." />
      </Page>
    );
  }
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const sp = await searchParams;
  // Product × market = the sidebar selection (the filter below changes it, for every screen).
  const selected = scope.current;
  const status = STATUS.some((s) => s.key === sp.estado) ? sp.estado! : "todos";
  // Multi-country product: «Todos / Base / País» filter and badges. Single country: as before.
  const multi = scope.all.filter((x) => x.productId === selected.productId).length > 1;
  const codeOf = (id: string) => scope.all.find((x) => x.marketId === id)?.marketCode;
  const audience = multi ? parseAudienceFilter(sp.alcance) : undefined;
  const all = await listScenariosForManager(actor, { productId: selected.productId, marketId: selected.marketId }, audience);
  const rows = status === "todos" ? all : all.filter((s) => s.status === status);
  const qs = (p: { estado?: string; alcance?: string }) =>
    `/gerente/escenarios?${new URLSearchParams({ estado: status, ...(audience ? { alcance: audience } : {}), ...p }).toString()}`;
  const create = assistantTaskHref("escenario", { producto: selected.productId, mercado: selected.marketId });

  return (
    <Page>
      <PageHeader
        eyebrow={`${selected.productName} · ${selected.marketCode}`}
        title="Escenarios de roleplay"
        desc="Buscá, revisá y gestioná los escenarios. Los nuevos se crean con el Asistente."
        actions={
          <a href={create} className={buttonVariants()} data-create-scenario>
            <Plus className="size-4" aria-hidden /> Crear escenario
          </a>
        }
      />
      {multi && (
        <div className="-mt-3 mb-5">
          <AudienceFilterBar current={audience!} marketLabel={selected.marketName} hrefFor={(f) => qs({ alcance: f })} />
        </div>
      )}

      <form action={selectScopeAction} className="mb-4 flex flex-wrap items-end gap-3" aria-label="Filtros">
        <input type="hidden" name="to" value={qs({})} />
        <label className="text-sm">
          <span className="text-muted-foreground block text-xs">Producto y mercado</span>
          <select name="scope" defaultValue={`${selected.productId}:${selected.marketId}`} className="border-input bg-background mt-1 rounded-xl border px-3 py-2 text-sm">
            {scope.all.map((s) => (
              <option key={`${s.productId}:${s.marketId}`} value={`${s.productId}:${s.marketId}`}>
                {s.productName} · {s.marketName}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          Ver
        </button>
        <span className="text-muted-foreground pb-2 text-xs">También cambia el producto y mercado del menú.</span>
      </form>
      <nav className="mb-4 flex flex-wrap gap-2" aria-label="Estado">
        {STATUS.map((s) => {
          const n = s.key === "todos" ? all.length : all.filter((r) => r.status === s.key).length;
          return (
            <Link
              key={s.key}
              href={qs({ estado: s.key })}
              aria-current={s.key === status ? "page" : undefined}
              className={cn("rounded-full border px-3 py-1 text-sm", s.key === status ? "bg-teal-soft text-teal border-teal font-medium" : "hover:bg-muted")}
            >
              {s.label} <span className="text-muted-foreground text-xs">({n})</span>
            </Link>
          );
        })}
      </nav>

      <Panel>
        {rows.length === 0 ? (
          <Empty
            icon={<Settings2 className="text-muted-foreground size-5" />}
            title={all.length === 0 ? "Sin escenarios" : "Ningún escenario con este estado"}
            desc={all.length === 0 ? `${selected.productName} · ${selected.marketName} todavía no tiene escenarios. Creá el primero con el Asistente.` : "Probá con otro estado."}
            action={
              all.length === 0 ? (
                <a href={create} className={buttonVariants({ size: "sm" })} data-empty-create-scenario>
                  <Plus className="size-4" aria-hidden /> Crear escenario
                </a>
              ) : undefined
            }
          />
        ) : (
          <ul className="space-y-2">
            {rows.map((s) => (
              <li key={s.id}>
                <Link
                  href={`/gerente/escenarios/${s.id}`}
                  className="hover:bg-muted/50 flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-sm"
                  data-scenario={s.id}
                >
                  <span className="min-w-0">
                    <span className="flex items-center gap-2 truncate font-medium">
                      {s.title}
                      {multi && <AudienceBadge scope={s.scope} audienceMarketIds={s.audienceMarketIds} codeOf={codeOf} />}
                    </span>
                    {s.description && <span className="text-muted-foreground block truncate text-xs">{s.description}</span>}
                  </span>
                  <Pill tone={s.status === "published" ? "success" : s.status === "archived" ? "muted" : "warning"}>
                    {STATUS_LABEL[s.status] ?? s.status}
                  </Pill>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </Page>
  );
}
