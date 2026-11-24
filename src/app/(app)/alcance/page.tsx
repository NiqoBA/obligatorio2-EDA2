import { Loader2 } from "lucide-react";
import { notFound } from "next/navigation";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getPageScope, safeInternalPath } from "@/lib/scope";
import { ScopeHandoff } from "@/components/scope-handoff";
import { switchScopeAction } from "../shell-actions";

type SP = Promise<{ p?: string; m?: string; a?: string }>;

/**
 * `/alcance?p=<producto>&m=<mercado>&a=<ruta interna>`: opens a record of another product × market
 * the user is authorized for (a scenario, batch, chat…). The selection is stored by a server
 * action (validated again there) and the page then opens `a` in that context, with the sidebar
 * showing it. An unauthorized combination does not exist for the user (404).
 */
export default async function ScopeSwitchPage({ searchParams }: { searchParams: SP }) {
  const actor = await requireActorOrRedirect();
  const sp = await searchParams;
  const to = safeInternalPath(sp.a) ?? "/";
  const target = (await getPageScope(actor))?.all.find((s) => s.productId === sp.p && s.marketId === sp.m);
  if (!target) notFound();
  return (
    <div className="text-muted-foreground grid min-h-[60vh] place-items-center text-sm" role="status" data-scope-handoff>
      <p className="flex items-center gap-2">
        <Loader2 className="size-4 animate-spin" aria-hidden /> Abriendo en {target.productName} · {target.marketName}…
      </p>
      <ScopeHandoff productId={target.productId} marketId={target.marketId} to={to} action={switchScopeAction} />
    </div>
  );
}
