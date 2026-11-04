import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui/badge";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { formatDate } from "@/lib/labels";
import { getPageScope } from "@/lib/scope";
import { can } from "@/modules/auth/permissions";
import { listReferences } from "@/modules/references/service";
import { verifyReferenceAction } from "../actions";

export default async function ReferencesPage() {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "references:read")) notFound();
  const scope = (await getPageScope(actor))!;
  const refs = await listReferences(actor, { productId: scope.current.productId, marketId: scope.current.marketId });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Referencias bibliográficas</h1>
        <p className="text-muted-foreground max-w-3xl text-sm">
          Referencias citadas en los documentos cargados. Solo se registran si su texto aparece literalmente en el documento; DOI,
          año y autores se conservan únicamente si están escritos en el fragmento. «Sin verificar» significa que nadie ha
          confirmado todavía la referencia contra la fuente original.
        </p>
      </div>
      {refs.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border border-dashed p-8 text-center text-sm">
          No hay referencias registradas para este producto y mercado.
        </p>
      ) : (
        <ul className="space-y-3">
          {refs.map((r) => (
            <li key={r.reference.id} className="rounded-lg border p-3 text-sm">
              <p>{r.reference.citationText}</p>
              <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                {r.reference.doi && (
                  <a href={`https://doi.org/${encodeURI(r.reference.doi)}`} target="_blank" rel="noopener noreferrer" className="underline">
                    DOI {r.reference.doi}
                  </a>
                )}
                {r.reference.year && <span>{r.reference.year}</span>}
                <span>
                  Fuente:{" "}
                  <Link href={`/documents/${r.documentId}`} className="underline">
                    {r.documentTitle}
                  </Link>{" "}
                  v{r.versionNumber} · {r.locator}
                </span>
                {r.reference.isVerified ? (
                  <Badge variant="secondary">
                    Verificada por {r.verifiedByName} · {formatDate(r.reference.verifiedAt)}
                  </Badge>
                ) : (
                  <Badge variant="outline">Sin verificar</Badge>
                )}
              </div>
              {!r.reference.isVerified && can(actor, "cards:review") && (
                <ActionForm action={verifyReferenceAction} submitLabel="Marcar como verificada" variant="outline" className="mt-2 space-y-2">
                  <input type="hidden" name="referenceId" value={r.reference.id} />
                </ActionForm>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
