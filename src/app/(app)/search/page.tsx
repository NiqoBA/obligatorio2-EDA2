import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { UsageBadge } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDomainError } from "@/lib/errors";
import { USAGE_LABEL, formatDate, formatDay } from "@/lib/labels";
import { getPageScope } from "@/lib/scope";
import { can } from "@/modules/auth/permissions";
import { OFFICIAL_USAGE, type OfficialUsage, type SearchResult, searchKnowledge } from "@/modules/retrieval/search";
import { requeueIndexesAction } from "../actions";

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; usage?: string | string[] }>;
}) {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "knowledge:search")) notFound();
  const scope = (await getPageScope(actor))!;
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
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Búsqueda semántica</h1>
        <p className="text-muted-foreground max-w-3xl text-sm">
          Busca solo en fichas <strong>aprobadas, vigentes y no invalidadas</strong> de {scope.current.productName} para {scope.current.marketName}.
          El contenido pendiente, rechazado, vencido, invalidado, archivado o de otros mercados nunca aparece aquí. Cada resultado indica su procedencia.
        </p>
      </div>

      <form method="get" className="space-y-3">
        <div className="flex gap-2">
          <Input name="q" defaultValue={q} placeholder="Ej.: ¿qué tipo de muestra requiere la prueba?" className="max-w-xl" />
          <Button type="submit">Buscar</Button>
        </div>
        <fieldset className="flex flex-wrap gap-4 text-sm">
          <legend className="text-muted-foreground mb-1 text-xs">Clasificación de uso</legend>
          {OFFICIAL_USAGE.map((u) => (
            <label key={u} className="flex items-center gap-1.5">
              <input type="checkbox" name="usage" value={u} defaultChecked={usage.includes(u)} />
              {USAGE_LABEL[u]}
            </label>
          ))}
        </fieldset>
      </form>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {results && results.length === 0 && (
        <p className="text-muted-foreground rounded-lg border border-dashed p-8 text-center text-sm">
          Sin resultados en el conocimiento oficial. Esto puede significar que el tema aún no tiene fichas aprobadas.
        </p>
      )}

      {results && results.length > 0 && (
        <ol className="space-y-4">
          {results.map((r) => (
            <li key={r.cardVersionId}>
              <Card>
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                    <Link href={`/cards/${r.cardId}`} className="hover:underline">
                      {r.title}
                    </Link>
                    <UsageBadge value={r.usageClassification} />
                  </CardTitle>
                  <CardDescription>
                    Similitud {r.score.toFixed(3)} · v{r.versionNumber} · {r.category ?? "Sin categoría"} · revisada{" "}
                    {formatDate(r.reviewedAt)} · vigente hasta {formatDay(r.expiresAt)}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  <p>{r.mainConcept}</p>
                  {r.limitations.length > 0 && (
                    <p className="text-muted-foreground text-xs">Limitaciones: {r.limitations.join(" · ")}</p>
                  )}
                  <div className="space-y-2">
                    <p className="text-xs font-medium">Procedencia</p>
                    {r.citations.length === 0 && <p className="text-muted-foreground text-xs">Sin citas registradas.</p>}
                    {r.citations.map((c, i) => (
                      <figure key={i} className="bg-muted/40 rounded-md border p-2 text-xs">
                        <blockquote className="italic">“{c.quote}”</blockquote>
                        <figcaption className="text-muted-foreground mt-1">
                          {c.documentTitle} · v{c.documentVersionNumber} · {c.locator} · {c.originalFilename}
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ol>
      )}

      {can(actor, "cards:review") && (
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle className="text-base">Mantenimiento del índice</CardTitle>
            <CardDescription>Encola la indexación de fichas publicadas que aún no tienen embeddings del modelo actual.</CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={requeueIndexesAction} submitLabel="Reindexar faltantes" variant="outline">
              <input type="hidden" name="marketId" value={scope.current.marketId} />
            </ActionForm>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
