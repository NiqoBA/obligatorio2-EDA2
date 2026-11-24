import Link from "next/link";
import { ClipboardCheck, Lightbulb, LineChart, ListTodo } from "lucide-react";
import { DemoBanner } from "@/components/learning/demo-banner";
import { Bar, Empty, Page, PageHeader, Panel, PanelTitle, Pill, Ring } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { getPageScope } from "@/lib/scope";
import { getLatestAttempt } from "@/modules/assessment/diagnostic-service";
import { getProgressSummary } from "@/modules/learning/plan-service";

const MASTERY_LABEL: Record<string, string> = {
  not_assessed: "No evaluado",
  needs_foundation: "Necesita bases",
  developing: "En desarrollo",
  proficient: "Competente",
  advanced: "Avanzado",
};

export default async function ProgressPage() {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const isDemo = await isDemoSessionPreferred();
  const [{ plan, mastery }, attempt] = await Promise.all([
    getProgressSummary(actor, {
      productId: scope.current.productId,
      marketId: scope.current.marketId,
      isDemo,
    }),
    getLatestAttempt(actor, {
      productId: scope.current.productId,
      marketId: scope.current.marketId,
      isDemo,
    }),
  ]);
  const completed = plan?.objectives.filter((o) => o.state === "completed").length ?? 0;
  const total = plan?.objectives.length ?? 0;
  const pct = total ? Math.round((completed / total) * 100) : 0;
  const sci = mastery.filter((m) => m.kind === "scientific");
  const com = mastery.filter((m) => m.kind === "commercial");
  const weak = mastery.filter((m) => m.state === "needs_foundation" || m.state === "developing");

  return (
    <Page>
      <PageHeader
        eyebrow={`${scope.current.productName} · ${scope.current.marketName}`}
        title="Mi progreso"
        desc="Avance basado en evidencia verificable del diagnóstico y del coach."
      />
      <DemoBanner enabled={isDemo} nextPath="/progreso" />
      <div className="grid gap-5 lg:grid-cols-3">
        <Panel className="flex items-center gap-5">
          <Ring value={pct} size={110} label="programa" />
          <div className="space-y-1 text-sm">
            <div>
              <span className="font-semibold">{completed}</span> objetivos completados
              {total ? ` de ${total}` : ""}
            </div>
            <div>
              Diagnóstico:{" "}
              <span className="font-semibold">
                {attempt?.status === "completed"
                  ? attempt.results?.overall == null
                    ? "completado"
                    : `${attempt.results.overall}%`
                  : attempt?.status === "in_progress"
                    ? "en curso"
                    : "pendiente"}
              </span>
            </div>
            <div>
              Ruta: <span className="font-semibold">{plan ? (plan.route === "from_scratch" ? "desde cero" : "personalizada") : "—"}</span>
            </div>
          </div>
        </Panel>
        <Panel className="lg:col-span-2">
          <PanelTitle icon={<LineChart className="text-teal size-4" />}>Evolución</PanelTitle>
          {!attempt || attempt.status !== "completed" ? (
            <Empty
              icon={<LineChart className="size-5" />}
              title="Sin resultados registrados"
              desc="Completá el diagnóstico para ver la línea de base por competencia."
            />
          ) : (
            <div className="space-y-3">
              {(attempt.results?.byCompetency ?? []).map((c) => (
                <div key={c.competencyId} className="space-y-1">
                  <div className="flex justify-between text-sm">
                    <span>{c.label ?? c.key}</span>
                    <span className="text-muted-foreground text-xs">
                      {c.score == null ? "No evaluado" : `${c.score}%`}
                    </span>
                  </div>
                  <Bar value={c.score ?? 0} />
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>
      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Panel>
          <PanelTitle>Competencias de producto</PanelTitle>
          {sci.length === 0 ? (
            <p className="text-muted-foreground text-sm">Aún sin evaluación oficial en este alcance.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {sci.map((m) => (
                <li key={m.competencyId} className="flex justify-between gap-2">
                  <span>{m.label}</span>
                  <Pill>{MASTERY_LABEL[m.state] ?? m.state}</Pill>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel>
          <PanelTitle>Competencias comerciales</PanelTitle>
          {com.length === 0 ? (
            <p className="text-muted-foreground text-sm">Aún sin evaluación oficial en este alcance.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {com.map((m) => (
                <li key={m.competencyId} className="flex justify-between gap-2">
                  <span>{m.label}</span>
                  <Pill>{MASTERY_LABEL[m.state] ?? m.state}</Pill>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <Panel>
          <PanelTitle icon={<ClipboardCheck className="text-teal size-4" />}>Evaluaciones</PanelTitle>
          {attempt?.status === "completed" ? (
            <p className="text-sm">
              Diagnóstico finalizado
              {attempt.isDemo ? " (demo)" : ""}.{" "}
              <Link href="/diagnostico" className="text-teal underline">
                Ver detalle
              </Link>
            </p>
          ) : (
            <Empty
              icon={<ClipboardCheck className="size-5" />}
              title="Sin resultados aún"
              desc="El diagnóstico inicial es el primer hito."
            />
          )}
        </Panel>
        <Panel>
          <PanelTitle icon={<Lightbulb className="text-teal size-4" />}>Recomendaciones</PanelTitle>
          {weak.length === 0 ? (
            <p className="text-muted-foreground text-sm">Sin brechas destacadas todavía.</p>
          ) : (
            <ul className="text-sm list-inside list-disc">
              {weak.slice(0, 5).map((m) => (
                <li key={m.competencyId}>
                  Reforzar {m.label} ({MASTERY_LABEL[m.state]})
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel>
          <PanelTitle icon={<ListTodo className="text-teal size-4" />}>Plan de mejora</PanelTitle>
          {!plan ? (
            <p className="text-muted-foreground text-sm">
              Generá un plan desde el{" "}
              <Link href="/diagnostico" className="text-teal underline">
                diagnóstico
              </Link>
              .
            </p>
          ) : (
            <div className="space-y-2 text-sm">
              <p>
                Próximo: <strong>{plan.currentObjective?.title ?? "—"}</strong>
              </p>
              <Link href="/capacitacion" className="text-teal underline">
                Continuar con el coach
              </Link>
            </div>
          )}
        </Panel>
      </div>
    </Page>
  );
}
