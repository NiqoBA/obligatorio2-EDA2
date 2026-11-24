import { ClipboardCheck } from "lucide-react";
import { DemoBanner } from "@/components/learning/demo-banner";
import { DiagnosticResults, DiagnosticRunner, DiagnosticWelcome } from "@/components/learning/diagnostic-client";
import { Page, PageHeader, Panel } from "@/components/kit";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getPageScope } from "@/lib/scope";
import { getLatestAttempt, listPublishedDiagnostic } from "@/modules/assessment/diagnostic-service";
import { can } from "@/modules/auth/permissions";
import { NotAvailableYet } from "@/components/not-available";
import { contentAvailability } from "@/modules/catalog/availability";

export default async function DiagnosticPage() {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const isDemo = await isDemoSessionPreferred();
  const blueprint = can(actor, "learning:participate")
    ? await listPublishedDiagnostic(actor, {
        productId: scope.current.productId,
        marketId: scope.current.marketId,
      })
    : null;
  const attempt = blueprint
    ? await getLatestAttempt(actor, {
        productId: scope.current.productId,
        marketId: scope.current.marketId,
        isDemo,
      })
    : null;

  return (
    <Page>
      <PageHeader
        eyebrow={`${scope.current.productName} · ${scope.current.marketName}`}
        title="Diagnóstico inicial"
        desc="Evaluación de conocimientos para personalizar tu ruta de capacitación."
      />
      <DemoBanner enabled={isDemo} nextPath="/diagnostico" />
      {!blueprint ? (
        <NotAvailableYet
          icon={<ClipboardCheck className="size-5" />}
          title={`El diagnóstico de ${scope.current.productName} todavía no está publicado`}
          productName={scope.current.productName}
          marketName={scope.current.marketName}
          availability={await contentAvailability(actor, scope.current)}
        />
      ) : !attempt || (attempt.status === "abandoned") ? (
        <DiagnosticWelcome
          productId={scope.current.productId}
          marketId={scope.current.marketId}
          isDemo={isDemo}
          productName={scope.current.productName}
        />
      ) : attempt.status === "in_progress" ? (
        <DiagnosticRunner attempt={attempt} />
      ) : attempt.status === "completed" ? (
        <DiagnosticResults
          attempt={attempt}
          productId={scope.current.productId}
          marketId={scope.current.marketId}
        />
      ) : (
        <Panel>
          <p className="text-sm">Estado de intento no reconocido.</p>
        </Panel>
      )}
    </Page>
  );
}
