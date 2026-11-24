import Link from "next/link";
import { PackagePlus } from "lucide-react";
import { Empty, Page, PageHeader, Panel, Pill } from "@/components/kit";
import { buttonVariants } from "@/components/ui/button";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getPageScope } from "@/lib/scope";
import { assistantTaskHref, BATCH_STATUS_LABEL } from "@/modules/assistant/contracts";
import { can } from "@/modules/auth/permissions";
import { listImportBatches } from "@/modules/import/batch-service";

/**
 * «Lotes de carga»: follow, retry and review existing batches. New material is loaded in the
 * Asistente («Cargar material»), which creates the batch.
 */
export default async function ImportarPage() {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "documents:read")) {
    return (
      <Page>
        <PageHeader title="Lotes de carga" desc="Sin permiso para ver los lotes." />
      </Page>
    );
  }
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const batches = await listImportBatches(actor, {
    productId: scope.current.productId,
    marketId: scope.current.marketId,
  });
  const attention = (b: (typeof batches)[number]) => b.status === "failed" || b.failedCount > 0 || b.needsAttentionCount > 0;

  return (
    <Page>
      <PageHeader
        eyebrow={`${scope.current.productName} · ${scope.current.marketCode}`}
        title="Lotes de carga"
        desc="Seguimiento del procesamiento de cada lote: estado, errores, reintentos, consolidación y fichas generadas."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/gerente/conocimiento" className={buttonVariants({ variant: "outline" })}>
              Volver a conocimiento
            </Link>
            {can(actor, "documents:upload") && (
              <a
                href={assistantTaskHref("material", { producto: scope.current.productId, mercado: scope.current.marketId })}
                className={buttonVariants()}
                data-load-material
              >
                Cargar material
              </a>
            )}
          </div>
        }
      />

      <Panel>
        {batches.length === 0 ? (
          <Empty
            icon={<PackagePlus className="size-5" />}
            title="Sin lotes"
            desc={`${scope.current.productName} · ${scope.current.marketName} todavía no tiene material cargado. Cargalo desde el Asistente para crear el primer lote.`}
            action={
              can(actor, "documents:upload") ? (
                <a href={assistantTaskHref("material", { producto: scope.current.productId, mercado: scope.current.marketId })} className={buttonVariants({ size: "sm" })}>
                  Cargar material
                </a>
              ) : undefined
            }
          />
        ) : (
          <ul className="space-y-2">
            {batches.map((b) => (
              <li key={b.id}>
                <Link
                  href={`/gerente/conocimiento/importar/${b.id}`}
                  className="hover:bg-muted/50 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-sm"
                  data-batch={b.id}
                >
                  <span className="min-w-0">
                    <span className="font-medium">{b.title}</span>
                    <span className="text-muted-foreground ml-2 text-xs">
                      {b.completedCount}/{b.itemCount} procesados
                      {b.failedCount > 0 && ` · ${b.failedCount} con error`}
                      {b.needsAttentionCount > 0 && ` · ${b.needsAttentionCount} requieren atención`}
                    </span>
                  </span>
                  <span className="flex gap-1">
                    {attention(b) && <Pill tone="danger">Requiere atención</Pill>}
                    <Pill tone={b.status === "completed" ? "success" : b.status === "failed" ? "danger" : "muted"}>
                      {BATCH_STATUS_LABEL[b.status] ?? b.status}
                    </Pill>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </Page>
  );
}
