import { Fragment } from "react";
import { AlertTriangle, Package, Plus } from "lucide-react";
import { PendingSubmit } from "@/components/pending-submit";
import { ScopeSelector } from "@/components/scope-selector";
import { AppShell } from "@/components/shell";
import { buttonVariants } from "@/components/ui/button";
import type { Metadata } from "next";
import { getCurrentActor, requireActorOrRedirect } from "@/lib/auth/current";
import { brandFor } from "@/lib/brand";
import { ROLE_LABEL } from "@/lib/labels";
import { buildNavigation, navigationView } from "@/lib/navigation";
import { currentPath, getPageScope } from "@/lib/scope";
import { canSwitchUiView, getUiView, UI_VIEW_LABEL } from "@/lib/ui-view";
import { getAiStatus } from "@/modules/ai/registry";
import { assistantTaskHref } from "@/modules/assistant/contracts";
import { can } from "@/modules/auth/permissions";
import { logoutAction, selectScopeAction, selectUiViewAction } from "./shell-actions";

/** Tab title and icon follow the account's brand (server setting), not the request. */
export async function generateMetadata(): Promise<Metadata> {
  const actor = await getCurrentActor();
  const brand = brandFor(actor);
  return brand.key === "vacademy"
    ? { title: brand.title, description: "Capacitación comercial con IA", icons: { icon: "/brand/vacademy.svg" } }
    : { title: brand.title };
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireActorOrRedirect();
  const brand = brandFor(actor);
  const scope = await getPageScope(actor);
  const uiView = await getUiView(actor);
  const ai = getAiStatus();
  const roleLabel =
    canSwitchUiView(actor) && uiView === "representative"
      ? `${ROLE_LABEL[actor.role]} · vista ${UI_VIEW_LABEL.representative}`
      : ROLE_LABEL[actor.role];

  const roleSwitcher = canSwitchUiView(actor) ? (
    <form action={selectUiViewAction} className="bg-sidebar-accent rounded-xl p-1">
      <div className="text-sidebar-foreground/60 px-2 pt-1 pb-1 text-[10px] font-semibold tracking-wider uppercase">
        Vista de interfaz
      </div>
      <div className="grid grid-cols-2 gap-1">
        {(
          [
            ["representative", "Representante"],
            ["manager", "Gerente"],
          ] as const
        ).map(([value, label]) => (
          <PendingSubmit
            key={value}
            name="view"
            value={value}
            className={
              uiView === value
                ? "bg-sidebar-primary text-sidebar-primary-foreground cursor-pointer rounded-lg px-2 py-1.5 text-xs font-semibold"
                : "text-sidebar-foreground hover:bg-sidebar-border cursor-pointer rounded-lg px-2 py-1.5 text-xs font-semibold"
            }
          >
            {label}
          </PendingSubmit>
        ))}
      </div>
      <p className="text-sidebar-foreground/60 px-2 pt-1.5 pb-1 text-[10px] leading-snug">
        Solo cambia el menú y el inicio. Tus permisos reales no se modifican.
      </p>
    </form>
  ) : null;

  const view = navigationView(actor, uiView);
  // «Agregar producto» (Asistente task) for the roles that can add products, in the manager view.
  const canAddProduct = view === "manager" && can(actor, "catalog:manage") && actor.marketIds.length > 0;
  const addProductHref = canAddProduct ? assistantTaskHref("producto", scope ? { mercado: scope.current.marketId } : {}) : null;
  const option = (s: NonNullable<typeof scope>["current"]) => ({
    productId: s.productId,
    productName: s.productName,
    marketId: s.marketId,
    marketCode: s.marketCode,
    marketName: s.marketName,
  });
  const scopeSwitcher = (
    <ScopeSelector
      // A representative with several countries picks the market of the visit here (it is what the
      // roleplay session and the evaluator record); managers keep «Producto · mercado».
      heading={
        view === "representative" && new Set((scope?.all ?? []).map((x) => x.marketId)).size > 1 ? "Producto · mercado de la visita" : "Producto · mercado"
      }
      options={scope ? scope.all.map(option) : []}
      current={scope ? option(scope.current) : null}
      stale={!!scope?.stale}
      addProductHref={addProductHref}
      action={selectScopeAction}
    />
  );
  // Without any product × market only the screens that do not depend on one stay reachable: the
  // Asistente (to add the first product), Administración and the account.
  const path = scope ? "" : await currentPath();
  const scopeFree =
    (canAddProduct && path.startsWith("/gerente/asistente")) || (can(actor, "users:manage") && path.startsWith("/admin")) || path.startsWith("/account");

  return (
    <AppShell
      brand={{ key: brand.key, name: brand.name, tagline: brand.tagline, logo: brand.logo, logoUrl: brand.logoUrl ?? null }}
      sections={buildNavigation(actor, uiView)}
      user={{ name: actor.name, roleLabel, scopeLabel: scope?.current.marketName ?? null }}
      scopeSwitcher={
        <>
          {roleSwitcher}
          {scopeSwitcher}
        </>
      }
      logoutAction={logoutAction}
    >
      {(!ai.chat.available || !ai.embeddings.available) && can(actor, "documents:upload") && (
        <div className="mx-auto w-full max-w-7xl px-4 pt-4 sm:px-8">
          <div className="bg-warning-soft flex items-start gap-2 rounded-xl px-4 py-2.5 text-xs">
            <AlertTriangle className="text-warning size-4 shrink-0" />
            Funciones de IA no disponibles:{" "}
            {[!ai.chat.available && "extracción de fichas", !ai.embeddings.available && "búsqueda semántica / indexación"]
              .filter(Boolean)
              .join(" y ")}
            . Configura OPENAI_API_KEY en el servidor.
          </div>
        </div>
      )}
      {scope ? (
        // Keyed by the scope: switching product × market remounts the page, so no client state
        // (chat drafts, open panels, filters) of the previous product survives into the new one.
        <Fragment key={`${scope.current.productId}:${scope.current.marketId}`}>{children}</Fragment>
      ) : scopeFree ? (
        children
      ) : (
        <NoScope hasMarkets={actor.marketIds.length > 0} addProductHref={addProductHref} />
      )}
    </AppShell>
  );
}

/** Clear empty state when the user has no product × market at all. */
function NoScope({ hasMarkets, addProductHref }: { hasMarkets: boolean; addProductHref: string | null }) {
  return (
    <div className="mx-auto max-w-2xl px-4 py-12" data-no-scope>
      <div className="bg-card shadow-card rounded-2xl border p-6 text-center">
        <div className="bg-muted mx-auto mb-3 grid size-11 place-items-center rounded-xl">
          <Package className="text-muted-foreground size-5" aria-hidden />
        </div>
        <h1 className="font-display text-lg font-semibold">Todavía no tenés productos disponibles</h1>
        <p className="text-muted-foreground mx-auto mt-2 max-w-md text-sm">
          {!hasMarkets
            ? "Tu usuario no tiene mercados asignados. Pedile a un administrador que te asigne a un mercado."
            : addProductHref
              ? "Ningún producto del catálogo está disponible en tus mercados. Agregá uno con el Asistente para empezar a cargar material y crear escenarios."
              : "Ningún producto está disponible todavía en tus mercados. Cuando tu gerente habilite uno, vas a poder elegirlo en el menú."}
        </p>
        {addProductHref && (
          <a href={addProductHref} className={`${buttonVariants()} mt-4`} data-add-product>
            <Plus className="size-4" aria-hidden /> Agregar producto
          </a>
        )}
      </div>
    </div>
  );
}
