import Link from "next/link";
import { ClipboardList } from "lucide-react";
import { Empty, Page, PageHeader, Panel, PanelTitle, Pill } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getPageScope } from "@/lib/scope";
import { can } from "@/modules/auth/permissions";
import { complianceView, readinessView } from "@/modules/roleplay/report-presenter";
import { listTeamEvaluations } from "@/modules/roleplay/session-service";

export default async function EvaluacionesPage() {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "roleplay:review")) {
    return (
      <Page>
        <PageHeader title="Evaluaciones" desc="Sin permiso de revisión." />
      </Page>
    );
  }
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const rows = await listTeamEvaluations(actor, {
    productId: scope.current.productId,
    marketId: scope.current.marketId,
  });

  return (
    <Page>
      <PageHeader
        eyebrow={`${scope.current.productName} · ${scope.current.marketCode}`}
        title="Evaluaciones de roleplay"
        desc="Resultados oficiales (no demo). La certificación final la define el supervisor; la preparación es provisional."
      />
      <Panel>
        <PanelTitle icon={<ClipboardList className="text-teal size-4" />}>Intentos completados</PanelTitle>
        {rows.length === 0 ? (
          <Empty
            icon={<ClipboardList className="text-muted-foreground size-5" />}
            title="Sin evaluaciones oficiales"
            desc={`Cuando los representantes finalicen visitas no-demo de ${scope.current.productName} · ${scope.current.marketName} van a aparecer acá.`}
          />
        ) : (
          <ul className="space-y-2">
            {rows.map((r) => (
              <li key={r.sessionId}>
                <Link
                  href={`/roleplays/${r.sessionId}`}
                  className="hover:bg-muted/50 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-sm"
                >
                  <span className="font-mono text-xs">{r.userId.slice(0, 8)}…</span>
                  <div className="flex flex-wrap gap-1">
                    <Pill tone="muted">{r.mode === "evaluated" ? "Evaluada" : "Práctica"}</Pill>
                    <Pill tone={complianceView(r.complianceGate).tone}>{complianceView(r.complianceGate).label}</Pill>
                    <Pill tone="teal">{r.overallScore != null ? `Nota ${r.overallScore}/100` : "Sin nota definitiva"}</Pill>
                    <Pill tone="muted">{readinessView(r.readinessProvisional).label}</Pill>
                  </div>
                  <span className="text-muted-foreground text-xs">
                    {r.endedAt ? new Date(r.endedAt).toLocaleString("es-MX") : ""}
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
