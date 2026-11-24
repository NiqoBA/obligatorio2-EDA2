import Link from "next/link";
import { MessageSquareQuote } from "lucide-react";
import { Empty, Page, PageHeader, Panel, Pill } from "@/components/kit";
import { buttonVariants } from "@/components/ui/button";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { formatDate } from "@/lib/labels";
import { getPageScope } from "@/lib/scope";
import { can } from "@/modules/auth/permissions";
import { listClaimsForManager } from "@/modules/claims/service";

export const metadata = { title: "Mensajes para compartir" };

const STATUS: Record<string, { label: string; tone: "success" | "warning" | "muted" | "danger" }> = {
  approved: { label: "Aprobado", tone: "success" },
  draft: { label: "Borrador", tone: "warning" },
  expired: { label: "Vencido", tone: "muted" },
  revoked: { label: "Revocado", tone: "danger" },
};

/**
 * Commercial messages (claims) of the product × market: the exact text a representative may share,
 * with its allowed context and mandatory limitations. Read-only here; only approved, in-force
 * messages reach representatives and the Coach.
 */
export default async function MensajesPage() {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "cards:read_all")) {
    return (
      <Page>
        <PageHeader title="Mensajes para compartir" desc="Sin permiso para ver los mensajes." />
      </Page>
    );
  }
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const claims = await listClaimsForManager(actor, { productId: scope.current.productId, marketId: scope.current.marketId });

  return (
    <Page>
      <PageHeader
        eyebrow={`${scope.current.productName} · ${scope.current.marketCode}`}
        title="Mensajes para compartir"
        desc="Textos comerciales aprobados que el representante puede compartir tal cual. Solo los aprobados y vigentes llegan a la capacitación y al Coach."
        actions={
          <Link href="/gerente/conocimiento" className={buttonVariants({ variant: "outline" })}>
            Volver a conocimiento
          </Link>
        }
      />
      <Panel>
        {claims.length === 0 ? (
          <Empty
            icon={<MessageSquareQuote className="size-5" />}
            title="Sin mensajes aprobados"
            desc="Este producto y mercado no tiene mensajes comerciales. El Coach responde que no hay un mensaje aprobado para compartir."
          />
        ) : (
          <ul className="space-y-3">
            {claims.map((c) => {
              const st = c.expired ? STATUS.expired! : (STATUS[c.status] ?? { label: c.status, tone: "muted" as const });
              return (
                <li key={c.id} className="rounded-xl border p-3 text-sm" data-claim={c.claimCode}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-muted-foreground font-mono text-xs">{c.claimCode}</span>
                    <Pill tone={st.tone}>{st.label}</Pill>
                  </div>
                  <p className="mt-2 font-medium">«{c.exactText}»</p>
                  {c.allowedContext && <p className="text-muted-foreground mt-1 text-xs">Cuándo usarlo: {c.allowedContext}</p>}
                  {c.mandatoryLimitations && <p className="text-muted-foreground mt-1 text-xs">Limitaciones obligatorias: {c.mandatoryLimitations}</p>}
                  <p className="text-muted-foreground mt-1 text-[11px]">
                    {c.approvedAt ? `Aprobado el ${formatDate(c.approvedAt)}` : "Sin aprobar"}
                    {c.expiresAt ? ` · vence el ${formatDate(c.expiresAt)}` : ""}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </Page>
  );
}
