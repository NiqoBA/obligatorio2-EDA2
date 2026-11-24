import Link from "next/link";
import { CheckCircle2, Clock, PlayCircle, Stethoscope, Theater } from "lucide-react";
import { DemoBanner } from "@/components/learning/demo-banner";
import { Empty, Page, PageHeader, Panel, PanelTitle, Pill } from "@/components/kit";
import { buttonVariants } from "@/components/ui/button";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { formatDay } from "@/lib/labels";
import { getPageScope } from "@/lib/scope";
import { listPublishedScenarios } from "@/modules/roleplay/scenario-service";
import { listMyRoleplaySessions } from "@/modules/roleplay/session-service";
import { startRoleplayAction } from "@/app/(app)/roleplay-actions";
import { ActionForm } from "@/components/action-form";
import { NotAvailableYet } from "@/components/not-available";
import { contentAvailability } from "@/modules/catalog/availability";

const DIFFICULTY: Record<string, string> = { basic: "Básico", intermediate: "Intermedio", advanced: "Avanzado" };
const MODE: Record<string, string> = { practice: "Práctica", evaluated: "Visita evaluada" };
const STATUS: Record<string, { label: string; tone: "teal" | "muted" | "success" | "warning" }> = {
  active: { label: "En curso", tone: "teal" },
  paused: { label: "Pausada", tone: "warning" },
  completed: { label: "Finalizada", tone: "success" },
  abandoned: { label: "Sin terminar", tone: "muted" },
};

const SYNTHETIC = /^\[SINT[ÉE]TICO\]\s*/i;

function NewPracticeForm({ scenarioId, demo, label, variant }: { scenarioId: string; demo: boolean; label: string; variant: "default" | "outline" }) {
  return (
    <ActionForm action={startRoleplayAction} submitLabel={label} pendingLabel="Preparando la visita…" variant={variant} className="space-y-2">
      <input type="hidden" name="scenarioId" value={scenarioId} />
      <input type="hidden" name="isDemo" value={demo ? "true" : "false"} />
      <input type="hidden" name="mode" value="new" />
    </ActionForm>
  );
}

export default async function RoleplaysPage() {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const demo = await isDemoSessionPreferred();
  const [catalog, mine] = await Promise.all([
    listPublishedScenarios(actor, { productId: scope.current.productId, marketId: scope.current.marketId }),
    listMyRoleplaySessions(actor, { productId: scope.current.productId, marketId: scope.current.marketId, isDemo: demo }),
  ]);
  const open = mine.filter((s) => s.status === "active" || s.status === "paused");
  const finished = mine.filter((s) => s.status === "completed" || s.status === "abandoned");
  // Only scenarios still published for this product × market can be practiced again.
  const publishedIds = new Set(catalog.map((c) => c.id));
  // "Practicar nuevamente" once per scenario: on its most recent finished attempt.
  const latestFinishedId = new Map<string, string>();
  for (const f of finished) if (!latestFinishedId.has(f.scenarioId)) latestFinishedId.set(f.scenarioId, f.id);

  return (
    <Page>
      <PageHeader
        eyebrow={`${scope.current.productName} · ${scope.current.marketCode}`}
        title="Roleplays"
        desc="Practicá conversaciones simuladas con clientes. Cada práctica es independiente y recibe su propio informe."
      />
      <DemoBanner enabled={demo} nextPath="/roleplays" />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel>
          <PanelTitle icon={<Theater className="text-teal size-4" />}>Escenarios disponibles</PanelTitle>
          {catalog.length === 0 ? (
            <NotAvailableYet
              icon={<Theater className="text-muted-foreground size-5" />}
              title={`Todavía no hay escenarios publicados de ${scope.current.productName}`}
              productName={scope.current.productName}
              marketName={scope.current.marketName}
              availability={await contentAvailability(actor, scope.current)}
            />
          ) : (
            <ul className="space-y-3">
              {catalog.map((s) => {
                const resumable = open.find((o) => o.scenarioId === s.id);
                const attempts = mine.filter((m) => m.scenarioId === s.id).length;
                return (
                  <li key={s.id} className="rounded-2xl border p-4">
                    <div className="min-w-0">
                      <h3 className="font-semibold break-words">{s.title.replace(SYNTHETIC, "")}</h3>
                      {s.description && <p className="text-muted-foreground mt-1 text-sm">{s.description}</p>}
                      <p className="text-muted-foreground mt-2 flex items-center gap-1.5 text-xs">
                        <Stethoscope className="size-3.5 shrink-0" aria-hidden />
                        {s.public.physicianDisplayName} · {s.public.specialty} · ~{s.public.estimatedMinutes} min
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1">
                        <Pill tone="muted">{DIFFICULTY[s.difficulty] ?? "Dificultad sin definir"}</Pill>
                        <Pill tone="info">{MODE[s.mode] ?? "Práctica"}</Pill>
                        {SYNTHETIC.test(s.title) && <Pill tone="muted">Escenario sintético</Pill>}
                        {attempts > 0 && <Pill tone="teal">{attempts === 1 ? "1 práctica" : `${attempts} prácticas`}</Pill>}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-start gap-2">
                      {resumable && (
                        <Link href={`/roleplays/${resumable.id}`} className={buttonVariants()}>
                          <PlayCircle className="size-4" /> Continuar práctica en curso
                        </Link>
                      )}
                      <NewPracticeForm
                        scenarioId={s.id}
                        demo={demo}
                        label={attempts > 0 ? "Practicar nuevamente" : "Nueva práctica"}
                        variant={resumable ? "outline" : "default"}
                      />
                    </div>
                    {resumable && (
                      <p className="text-muted-foreground mt-2 text-xs">
                        Una práctica nueva no modifica la que tenés en curso: podés retomarla cuando quieras.
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel>
          <PanelTitle icon={<Clock className="text-teal size-4" />}>Mis prácticas</PanelTitle>
          {mine.length === 0 ? (
            <Empty
              icon={<Theater className="text-muted-foreground size-5" />}
              title="Todavía no practicaste"
              desc="Elegí un escenario disponible y tocá «Nueva práctica»."
            />
          ) : (
            <div className="space-y-5">
              {open.length > 0 && (
                <section aria-labelledby="practicas-en-curso">
                  <h3 id="practicas-en-curso" className="text-muted-foreground mb-2 text-xs font-semibold tracking-wider uppercase">
                    En curso
                  </h3>
                  <ul className="space-y-2">
                    {open.map((s) => (
                      <SessionRow key={s.id} s={s} action={{ href: `/roleplays/${s.id}`, label: "Continuar" }} />
                    ))}
                  </ul>
                </section>
              )}
              {finished.length > 0 && (
                <section aria-labelledby="practicas-finalizadas">
                  <h3 id="practicas-finalizadas" className="text-muted-foreground mb-2 text-xs font-semibold tracking-wider uppercase">
                    Finalizadas
                  </h3>
                  <ul className="space-y-2">
                    {finished.map((s) => (
                      <SessionRow
                        key={s.id}
                        s={s}
                        action={{ href: `/roleplays/${s.id}`, label: s.hasEvaluation ? "Ver resultado" : "Ver conversación" }}
                        again={
                          publishedIds.has(s.scenarioId) && latestFinishedId.get(s.scenarioId) === s.id && !open.some((o) => o.scenarioId === s.scenarioId)
                            ? { scenarioId: s.scenarioId, demo }
                            : null
                        }
                      />
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
          <Link href="/capacitacion" className={buttonVariants({ variant: "link", className: "mt-3 px-0" })}>
            Ir al coach de refuerzo
          </Link>
        </Panel>
      </div>
    </Page>
  );
}

function SessionRow({
  s,
  action,
  again = null,
}: {
  s: Awaited<ReturnType<typeof listMyRoleplaySessions>>[number];
  action: { href: string; label: string };
  again?: { scenarioId: string; demo: boolean } | null;
}) {
  const st = STATUS[s.status] ?? { label: "Sin estado", tone: "muted" as const };
  return (
    <li className="rounded-xl border px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-medium break-words">{s.scenarioTitle.replace(SYNTHETIC, "")}</div>
          <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <Pill tone={st.tone}>{st.label}</Pill>
            <span>
              {s.status === "completed" && s.endedAt ? `Finalizada el ${formatDay(s.endedAt)}` : `Iniciada el ${formatDay(s.startedAt)}`}
            </span>
            {s.hasEvaluation && (
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="text-success size-3.5" aria-hidden />
                {s.overallScore != null ? `Nota ${s.overallScore}/100` : "Informe disponible"}
              </span>
            )}
            {s.isDemo && <span>Demostración</span>}
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <Link href={action.href} className={buttonVariants({ variant: "outline", size: "sm" })}>
            {action.label}
          </Link>
        </div>
      </div>
      {again && (
        <div className="mt-2">
          <NewPracticeForm scenarioId={again.scenarioId} demo={again.demo} label="Practicar nuevamente" variant="outline" />
        </div>
      )}
    </li>
  );
}
