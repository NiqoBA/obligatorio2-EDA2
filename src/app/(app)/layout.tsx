import Link from "next/link";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { ROLE_LABEL } from "@/lib/labels";
import { getPageScope } from "@/lib/scope";
import { getAiStatus } from "@/modules/ai/registry";
import { can } from "@/modules/auth/permissions";
import { logoutAction, selectScopeAction } from "./shell-actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  const ai = getAiStatus();

  const nav = [
    { href: "/", label: "Inicio", show: true },
    { href: "/documents", label: "Documentos", show: can(actor, "documents:read") },
    { href: "/cards", label: "Fichas", show: true },
    { href: "/references", label: "Referencias", show: can(actor, "references:read") },
    { href: "/search", label: "Búsqueda", show: can(actor, "knowledge:search") },
    { href: "/admin/users", label: "Administración", show: can(actor, "users:manage") },
  ].filter((n) => n.show);

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="border-b">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <Link href="/" className="font-semibold">
            SouthGenetics Training AI
          </Link>
          <nav className="flex flex-wrap gap-1 text-sm">
            {nav.map((n) => (
              <Link key={n.href} href={n.href} className="hover:bg-muted rounded-md px-2 py-1">
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex flex-wrap items-center gap-3 text-sm">
            {scope && scope.all.length > 1 ? (
              <form action={selectScopeAction} className="flex items-center gap-2">
                <select
                  name="scope"
                  defaultValue={`${scope.current.productId}:${scope.current.marketId}`}
                  className="border-input h-8 rounded-md border bg-transparent px-2"
                  aria-label="Producto y mercado"
                >
                  {scope.all.map((s) => (
                    <option key={`${s.productId}:${s.marketId}`} value={`${s.productId}:${s.marketId}`}>
                      {s.productName} · {s.marketName}
                    </option>
                  ))}
                </select>
                <Button type="submit" size="sm" variant="outline">
                  Cambiar
                </Button>
              </form>
            ) : scope ? (
              <span className="text-muted-foreground">
                {scope.current.productName} · {scope.current.marketName}
              </span>
            ) : null}
            <Link href="/account/password" className="text-muted-foreground hover:underline" title="Cambiar contraseña">
              {actor.name} · {ROLE_LABEL[actor.role]}
            </Link>
            <form action={logoutAction}>
              <Button type="submit" size="sm" variant="ghost">
                Salir
              </Button>
            </form>
          </div>
        </div>
      </header>
      {(!ai.chat.available || !ai.embeddings.available) && can(actor, "documents:upload") && (
        <div className="mx-auto w-full max-w-6xl px-4 pt-4">
          <Alert>
            <AlertDescription>
              Funciones de IA no disponibles:{" "}
              {[!ai.chat.available && "extracción de fichas", !ai.embeddings.available && "búsqueda semántica / indexación"]
                .filter(Boolean)
                .join(" y ")}
              . Configura OPENAI_API_KEY en el servidor.
            </AlertDescription>
          </Alert>
        </div>
      )}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
        {scope ? (
          children
        ) : (
          <Alert>
            <AlertDescription>
              Tu usuario no tiene mercados ni productos asignados. Pide a un administrador que te asigne a un mercado.
            </AlertDescription>
          </Alert>
        )}
      </main>
    </div>
  );
}
