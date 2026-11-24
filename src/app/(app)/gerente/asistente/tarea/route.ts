import { NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/auth/current";
import { SCOPE_COOKIE } from "@/lib/scope";
import { ASSISTANT_TASKS, type AssistantTaskKind } from "@/modules/assistant/contracts";
import { canUseAssistant, findTaskBatch } from "@/modules/assistant/service";
import { listAccessibleScopes } from "@/modules/catalog/service";

export const dynamic = "force-dynamic";

const cookieOpts = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" };

/**
 * Entry of the Asistente tasks opened from the management screens:
 *   ?tipo=escenario|producto|material|fichas [&producto=&mercado=] [&lote=]
 *   ?tipo=ir&producto=&mercado=&a=/gerente/...   (open a manager page of that product × market)
 * The product × market (or the batch of origin) is validated against the actor's access and, when
 * valid, becomes the working scope; anything else is dropped. Opening a task creates nothing.
 */
export async function GET(request: Request) {
  // Redirect on the host the browser asked for (the dev server normalizes request.url to localhost,
  // where the session cookie of 127.0.0.1 does not exist). Only the host changes, never the path.
  const url = new URL(request.url);
  const host = request.headers.get("host");
  if (host && /^[A-Za-z0-9.\-]+(:\d+)?$/.test(host)) url.host = host;
  const actor = await getCurrentActor();
  if (!actor || actor.mustChangePassword) return NextResponse.redirect(new URL("/login", url));
  const q = url.searchParams;
  const tipo = q.get("tipo") ?? "";
  const scopes = await listAccessibleScopes(actor);
  let scope = scopes.find((s) => s.productId === q.get("producto") && s.marketId === q.get("mercado")) ?? null;

  if (tipo === "ir") {
    const to = q.get("a") ?? "";
    const safe = /^\/gerente(\/[A-Za-z0-9_\-/]*)?(\?[A-Za-z0-9_=&%\-]*)?$/.test(to) && !to.includes("//") ? to : "/gerente";
    const res = NextResponse.redirect(new URL(safe, url));
    if (scope) res.cookies.set(SCOPE_COOKIE, `${scope.productId}:${scope.marketId}`, cookieOpts);
    return res;
  }

  const kind = (ASSISTANT_TASKS as readonly string[]).includes(tipo) ? (tipo as AssistantTaskKind) : null;
  if (!kind || !canUseAssistant(actor)) return NextResponse.redirect(new URL("/gerente/asistente", url));

  const target = new URLSearchParams({ tarea: kind });
  const lote = q.get("lote");
  if (lote && (kind === "material" || kind === "fichas")) {
    const batch = await findTaskBatch(actor, lote).catch(() => null);
    const batchScope = batch ? scopes.find((s) => s.productId === batch.productId && s.marketId === batch.marketId) : null;
    if (batch && batchScope) {
      scope = batchScope;
      target.set("lote", batch.id);
    }
  }
  // «Agregar producto»: the market is preselected (the product is the new one).
  const mercado = q.get("mercado");
  if (kind === "producto" && mercado && actor.marketIds.includes(mercado)) target.set("mercado", mercado);

  const res = NextResponse.redirect(new URL(`/gerente/asistente?${target.toString()}`, url));
  if (scope && kind !== "producto") res.cookies.set(SCOPE_COOKIE, `${scope.productId}:${scope.marketId}`, cookieOpts);
  return res;
}
