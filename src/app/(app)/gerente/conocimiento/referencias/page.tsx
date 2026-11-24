import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, BookMarked, Quote } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Empty, Page, PageHeader, Panel, Pill } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { formatDate } from "@/lib/labels";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { can } from "@/modules/auth/permissions";
import { listReferences } from "@/modules/references/service";
import { verifyReferenceAction } from "../../../actions";

export default async function ReferencesPage() {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "references:read")) notFound();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const refs = await listReferences(actor, { productId: scope.current.productId, marketId: scope.current.marketId });

  return (
    <Page className="max-w-5xl">
      <Link href={routes.knowledge} className="text-muted-foreground hover:text-foreground mb-4 inline-flex items-center gap-1.5 text-sm">
        <ArrowLeft className="size-4" />
        Conocimiento
      </Link>
      <PageHeader
        eyebrow="Base de conocimiento"
        title="Referencias bibliográficas"
        desc="Referencias citadas en los documentos cargados. Solo se registran si su texto aparece literalmente en el documento; DOI, año y autores se conservan únicamente si están escritos en el fragmento."
      />
      {refs.length === 0 ? (
        <Empty icon={<BookMarked className="size-5" />} title="Sin referencias" desc="No hay referencias registradas para este producto y mercado." />
      ) : (
        <div className="space-y-3">
          {refs.map((r) => (
            <Panel key={r.reference.id} className="p-4">
              <div className="flex gap-2 text-sm">
                <Quote className="text-teal mt-0.5 size-4 shrink-0" />
                <p>{r.reference.citationText}</p>
              </div>
              <div className="text-muted-foreground mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 pl-6 text-xs">
                {r.reference.doi && (
                  <a href={`https://doi.org/${encodeURI(r.reference.doi)}`} target="_blank" rel="noopener noreferrer" className="underline">
                    DOI {r.reference.doi}
                  </a>
                )}
                {r.reference.year && <span>{r.reference.year}</span>}
                <span>
                  Fuente:{" "}
                  <Link href={routes.document(r.documentId)} className="underline">
                    {r.documentTitle}
                  </Link>{" "}
                  v{r.versionNumber} · {r.locator}
                </span>
                {r.reference.isVerified ? (
                  <Pill tone="success">
                    Verificada por {r.verifiedByName} · {formatDate(r.reference.verifiedAt)}
                  </Pill>
                ) : (
                  <Pill tone="warning">Sin verificar</Pill>
                )}
              </div>
              {!r.reference.isVerified && can(actor, "cards:review") && (
                <div className="mt-3 pl-6">
                  <ActionForm action={verifyReferenceAction} submitLabel="Marcar como verificada" variant="outline">
                    <input type="hidden" name="referenceId" value={r.reference.id} />
                  </ActionForm>
                </div>
              )}
            </Panel>
          ))}
        </div>
      )}
    </Page>
  );
}
