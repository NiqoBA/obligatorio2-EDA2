import Link from "next/link";
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  ClipboardList,
  FileSearch,
  Handshake,
  MessageCircleQuestion,
  Sparkles,
  Stethoscope,
  Target,
  TrendingUp,
} from "lucide-react";
import { Pill, Ring } from "@/components/kit";
import { buttonVariants } from "@/components/ui/button";
import { formatDay } from "@/lib/labels";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import type { ReportTone, RoleplayReportView } from "@/modules/roleplay/report-presenter";

/**
 * Representative-facing roleplay report (presentation only). Reads the view built by
 * presentRoleplayReport — every value comes from the persisted evaluation, nothing is rescored.
 * Long texts live in native <details> accordions (no client JS); evidence links jump to the
 * transcript turn (#turno-N) rendered below the report.
 */

const DOT: Record<ReportTone, string> = {
  success: "bg-success",
  teal: "bg-teal",
  warning: "bg-warning",
  danger: "bg-destructive",
  muted: "bg-muted-foreground/50",
  info: "bg-info",
};

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <section className={cn("bg-card shadow-card rounded-2xl border p-5 sm:p-6", className)}>{children}</section>;
}

function SectionTitle({
  icon,
  children,
  aside,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  aside?: React.ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <span className="text-teal">{icon}</span>
        {children}
      </h2>
      {aside}
    </div>
  );
}

function TurnLink({ turn }: { turn: number | null }) {
  if (turn == null) return null;
  return (
    <a
      href={`#turno-${turn}`}
      className="text-teal text-xs font-medium whitespace-nowrap underline-offset-2 hover:underline"
    >
      Ver en la conversación (turno {turn})
    </a>
  );
}

function Disclosure({
  summary,
  children,
  className,
}: {
  summary: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <details className={cn("group", className)}>
      <summary className="text-teal flex cursor-pointer list-none items-center gap-1 text-xs font-semibold select-none [&::-webkit-details-marker]:hidden">
        <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" aria-hidden />
        {summary}
      </summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

export function RoleplayReport({
  view,
  meta,
}: {
  view: RoleplayReportView;
  meta: {
    scenarioTitle: string | null;
    physicianName: string;
    specialty: string;
    date: Date | string | null;
    mode: string;
    isDemo: boolean;
  };
}) {
  const { outcome, summary, assessment: a, competencies, technical } = view;
  const synthetic = meta.scenarioTitle ? /^\[SINT[ÉE]TICO\]\s*/i.test(meta.scenarioTitle) : false;
  const scenarioTitle = meta.scenarioTitle?.replace(/^\[SINT[ÉE]TICO\]\s*/i, "") ?? null;

  return (
    <div className="space-y-5">
      {/* A. RESULTADO DE LA VISITA */}
      <Card className="bg-navy text-navy-foreground border-navy relative overflow-hidden">
        <div
          className="bg-teal/20 pointer-events-none absolute -top-12 -right-12 size-48 rounded-full blur-2xl"
          aria-hidden
        />
        <div className="relative">
          <dl className="text-navy-foreground/75 flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
            {scenarioTitle && (
              <div className="flex min-w-0 items-center gap-1.5">
                <dt className="sr-only">Escenario</dt>
                <ClipboardList className="size-3.5 shrink-0" aria-hidden />
                <dd className="min-w-0 break-words">
                  {scenarioTitle}
                  {synthetic && <span className="text-navy-foreground/60"> · escenario sintético</span>}
                </dd>
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <dt className="sr-only">Médico</dt>
              <Stethoscope className="size-3.5 shrink-0" aria-hidden />
              <dd>
                {meta.physicianName} · {meta.specialty}
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="sr-only">Fecha</dt>
              <CalendarDays className="size-3.5 shrink-0" aria-hidden />
              <dd>{formatDay(meta.date)}</dd>
            </div>
            <div>
              <dt className="sr-only">Modalidad</dt>
              <dd>
                {meta.mode === "evaluated" ? "Visita evaluada" : "Práctica"}
                {meta.isDemo ? " · demostración" : ""}
              </dd>
            </div>
          </dl>

          <div className="mt-5 flex items-start gap-3">
            <div className="bg-teal text-teal-foreground grid size-10 shrink-0 place-items-center rounded-xl">
              <Handshake className="size-5" aria-hidden />
            </div>
            <div className="min-w-0">
              <p className="text-navy-foreground/70 text-xs font-semibold tracking-wider uppercase">
                Resultado comercial
              </p>
              <p className="font-display mt-0.5 text-xl font-semibold sm:text-2xl">{outcome.label}</p>
              {outcome.aligned && (
                <p className="text-navy-foreground/80 mt-1 flex items-center gap-1.5 text-xs">
                  <CheckCircle2 className="size-3.5 shrink-0" aria-hidden /> Es uno de los resultados esperados para
                  este escenario.
                </p>
              )}
            </div>
          </div>

          {outcome.warning && (
            <p className="mt-4 flex items-start gap-2 rounded-xl bg-white/10 px-4 py-2.5 text-sm" role="note">
              <AlertTriangle className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
              {outcome.warning}
            </p>
          )}
          {outcome.note && (
            <div
              className={cn("mt-4 rounded-xl px-4 py-3 text-sm", outcome.hasNextStep ? "bg-white/10" : "bg-white/5")}
            >
              {outcome.hasNextStep && (
                <p className="text-teal-soft mb-1 text-xs font-semibold tracking-wide uppercase">
                  Siguiente paso acordado
                </p>
              )}
              <p className="leading-relaxed">{outcome.note}</p>
            </div>
          )}

          {summary.short && (
            <div className="mt-4 max-w-3xl text-sm leading-relaxed">
              <p className="text-navy-foreground/90">{summary.short}</p>
              {summary.rest && (
                <details className="group mt-1">
                  <summary className="text-teal-soft cursor-pointer list-none text-xs font-semibold [&::-webkit-details-marker]:hidden">
                    <span className="group-open:hidden">Leer resumen completo</span>
                    <span className="hidden group-open:inline">Ocultar</span>
                  </summary>
                  <p className="text-navy-foreground/90 mt-1">{summary.rest}</p>
                </details>
              )}
            </div>
          )}
          <p className="text-navy-foreground/60 mt-4 text-[11px]">
            El resultado comercial es independiente de la evaluación de tus competencias.
          </p>
        </div>
      </Card>

      {/* B. EVALUACIÓN GENERAL */}
      <Card>
        <SectionTitle icon={<Target className="size-4" />}>Evaluación general</SectionTitle>
        <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
          <div className="flex min-w-0 items-start gap-4">
            {a.complete && a.definitiveScore != null ? (
              <Ring value={Math.round(a.definitiveScore)} size={96} label="nota final" />
            ) : a.recordedScore != null ? (
              <Ring value={Math.round(a.recordedScore)} size={96} label="nota registrada" />
            ) : (
              <div className="bg-muted text-muted-foreground grid size-24 shrink-0 place-items-center rounded-full text-center text-[11px] leading-tight font-medium">
                Sin nota
                <br />
                definitiva
              </div>
            )}
            <div className="min-w-0">
              <Pill tone={a.legacy ? "muted" : a.complete ? "success" : "warning"}>
                {a.legacy
                  ? "Evaluación con formato anterior"
                  : a.complete
                    ? "Evaluación completa"
                    : "Evaluación incompleta"}
              </Pill>
              <p className="mt-2 text-sm">
                Se evaluaron <strong>{a.evaluatedCount}</strong> de {a.totalCount} competencias.
              </p>
              {!a.complete && a.incompleteWhy.length > 0 && (
                <ul className="text-muted-foreground mt-1 space-y-0.5 text-sm">
                  {a.incompleteWhy.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              {a.partialScore != null && (
                <p className="bg-muted/60 mt-3 rounded-lg px-3 py-2 text-xs">
                  <span className="font-semibold">Puntaje parcial: {a.partialScore}/100</span> · calculado solo con las
                  competencias evaluadas{a.scoredWeightPct != null ? ` (${a.scoredWeightPct}% del peso total)` : ""}. No
                  es una nota final ni es comparable con otras visitas.
                </p>
              )}
              {a.legacy && (
                <p className="text-muted-foreground mt-2 text-xs">
                  Evaluación registrada con un formato anterior: se muestra tal como quedó guardada y no es comparable
                  con evaluaciones nuevas.
                </p>
              )}
            </div>
          </div>
          <dl className="space-y-3 text-sm md:border-l md:pl-5">
            <div>
              <dt className="text-muted-foreground text-xs">Cumplimiento</dt>
              <dd className="mt-0.5 flex items-start gap-2 font-medium">
                <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", DOT[a.compliance.tone])} aria-hidden />
                {a.compliance.label}
              </dd>
              <dd className="text-muted-foreground mt-0.5 pl-4 text-xs">{a.compliance.detail}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground text-xs">Preparación para visitas reales</dt>
              <dd className="mt-0.5 flex items-start gap-2 font-medium">
                <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", DOT[a.readiness.tone])} aria-hidden />
                {a.readiness.label}
              </dd>
            </div>
          </dl>
        </div>

        {a.criticalErrors.length > 0 && (
          <div className="border-destructive/30 bg-destructive-soft mt-5 rounded-xl border p-4" role="alert">
            <p className="text-destructive flex items-center gap-2 text-sm font-semibold">
              <AlertTriangle className="size-4" aria-hidden /> Errores críticos detectados
            </p>
            <ul className="mt-2 space-y-2 text-sm">
              {a.criticalErrors.map((c, i) => (
                <li key={i}>
                  <span className="font-semibold">{c.label}:</span> {c.note} <TurnLink turn={c.turnIndex} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      {/* C. COMPETENCIAS */}
      <Card>
        <SectionTitle
          icon={<Sparkles className="size-4" />}
          aside={
            view.notEvaluableCount > 0 ? (
              <span className="text-muted-foreground text-xs">
                {view.notEvaluableCount} no evaluable{view.notEvaluableCount === 1 ? "" : "s"} · ver motivo en cada
                tarjeta
              </span>
            ) : null
          }
        >
          Competencias
        </SectionTitle>
        <ul className="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {competencies.map((c) => (
            <li
              key={c.key}
              className={cn("flex min-w-0 flex-col rounded-xl border p-4", !c.evaluable && "bg-muted/40 border-dashed")}
            >
              <div className="flex items-start justify-between gap-3">
                <h3 className="min-w-0 text-sm leading-snug font-semibold break-words">{c.label}</h3>
                <span
                  className={cn(
                    "shrink-0 text-sm font-semibold tabular-nums",
                    c.evaluable ? "text-foreground" : "text-muted-foreground",
                  )}
                  aria-label={c.score != null ? `Puntaje ${c.score} de 4` : "Sin puntaje"}
                >
                  {c.score != null ? `${c.score}/4` : "—"}
                </span>
              </div>
              <p className="mt-1.5 flex items-center gap-1.5 text-xs font-medium">
                {c.evaluable ? (
                  <span className={cn("size-2 shrink-0 rounded-full", DOT[c.tone])} aria-hidden />
                ) : (
                  <CircleSlash className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                )}
                {c.status}
              </p>
              {c.short && <p className="text-muted-foreground mt-2 line-clamp-3 text-sm leading-snug">{c.short}</p>}
              <Disclosure summary="Ver detalle" className="pt-3">
                <div className="space-y-3 text-sm">
                  {c.met && (
                    <div>
                      <p className="text-xs font-semibold">Lo que se observó</p>
                      <p className="text-muted-foreground mt-0.5">{c.met}</p>
                    </div>
                  )}
                  {c.missing && (
                    <div>
                      <p className="text-xs font-semibold">Qué faltó</p>
                      <p className="text-muted-foreground mt-0.5">{c.missing}</p>
                    </div>
                  )}
                  {!c.evaluable && c.evaluatorReason && (
                    <div>
                      <p className="text-xs font-semibold">Motivo del evaluador</p>
                      <p className="text-muted-foreground mt-0.5">{c.evaluatorReason}</p>
                    </div>
                  )}
                  {c.checks.length > 0 && (
                    <div>
                      <p className="text-xs font-semibold">Afirmaciones verificadas</p>
                      <ul className="mt-1 space-y-2">
                        {c.checks.map((k, i) => (
                          <ScientificCheck key={i} check={k} />
                        ))}
                      </ul>
                    </div>
                  )}
                  {c.evidence.length > 0 && (
                    <div>
                      <p className="text-xs font-semibold">Evidencia en la conversación</p>
                      <ul className="mt-1 space-y-2">
                        {c.evidence.map((e, i) => (
                          <li key={i} className="border-teal/40 border-l-2 pl-3">
                            <q className="text-foreground/90 text-[13px] italic">{e.excerpt}</q>
                            {e.note && <p className="text-muted-foreground mt-0.5 text-xs">{e.note}</p>}
                            <TurnLink turn={e.turnIndex} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <p className="text-muted-foreground text-xs">
                    {c.weightPct != null ? `Peso en la nota: ${c.weightPct}%.` : ""}
                    {c.legacyScore != null ? ` Puntaje registrado en formato anterior: ${c.legacyScore}.` : ""}
                  </p>
                </div>
              </Disclosure>
            </li>
          ))}
        </ul>
      </Card>

      {/* D. FORTALEZAS Y OPORTUNIDADES */}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card>
          <SectionTitle icon={<CheckCircle2 className="size-4" />}>Lo que hiciste bien</SectionTitle>
          <FeedbackList items={view.strengths} empty="El evaluador no registró fortalezas en esta visita." />
          {view.objections.handled.length > 0 && (
            <div className="mt-5 border-t pt-4">
              <p className="text-xs font-semibold">Objeciones del cliente que atendiste</p>
              <ul className="text-muted-foreground mt-2 list-disc space-y-1 pl-5 text-sm">
                {view.objections.handled.map((o) => (
                  <li key={o}>{o}</li>
                ))}
              </ul>
            </div>
          )}
        </Card>
        <Card>
          <SectionTitle icon={<TrendingUp className="size-4" />}>Para mejorar</SectionTitle>
          <FeedbackList items={view.opportunities} empty="El evaluador no registró aspectos a mejorar." />
          {view.objections.pending.length > 0 && (
            <div className="mt-5 border-t pt-4">
              <p className="text-xs font-semibold">Objeciones o dudas que quedaron pendientes</p>
              <ul className="text-muted-foreground mt-2 list-disc space-y-1 pl-5 text-sm">
                {view.objections.pending.map((o) => (
                  <li key={o}>{o}</li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      </div>

      {/* E. PLAN DE MEJORA */}
      {view.plan.length > 0 && (
        <Card>
          <SectionTitle icon={<MessageCircleQuestion className="size-4" />}>Plan de mejora</SectionTitle>
          <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {view.plan.map((p, i) => (
              <li key={i} className="flex min-w-0 flex-col rounded-xl border p-4">
                <div className="flex items-start gap-3">
                  <span className="bg-teal-soft text-teal grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold">
                    {i + 1}
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-sm leading-snug font-semibold break-words">{p.title}</h3>
                    {p.competency && (
                      <p className="text-muted-foreground mt-0.5 text-xs">Competencia: {p.competency}</p>
                    )}
                  </div>
                </div>
                {p.reason && <p className="text-muted-foreground mt-2 text-sm leading-snug">{p.reason}</p>}
                <Link
                  href={routes.trainingCoach({
                    objectiveId: p.objectiveId ?? undefined,
                    q: `Quiero reforzar: ${p.title}`,
                  })}
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "border-teal/40 text-teal hover:bg-teal-soft hover:text-teal mt-3 self-start",
                  })}
                >
                  Practicar con el coach
                </Link>
              </li>
            ))}
          </ol>
        </Card>
      )}

      {/* F. EVIDENCIA Y DETALLE TÉCNICO */}
      <Card className="py-4 sm:py-4">
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 select-none [&::-webkit-details-marker]:hidden">
            <span className="flex items-center gap-2 text-base font-semibold">
              <FileSearch className="text-teal size-4" aria-hidden />
              Evidencia y detalle técnico
            </span>
            <ChevronDown
              className="text-muted-foreground size-4 transition-transform group-open:rotate-180"
              aria-hidden
            />
          </summary>
          <div className="mt-4 grid gap-6 text-sm lg:grid-cols-2">
            {technical.sources && (
              <div>
                <h3 className="text-xs font-semibold">Fuentes disponibles para esta evaluación</h3>
                <dl className="mt-2 grid grid-cols-2 gap-2">
                  {technical.sources.retrieved != null && (
                    <div className="bg-muted/50 col-span-2 rounded-lg p-3">
                      <dt className="text-muted-foreground text-xs">Fragmentos del material consultados</dt>
                      <dd className="font-display text-lg font-semibold">
                        {technical.sources.retrieved}
                        {technical.sources.retrievedLinked ? (
                          <span className="text-muted-foreground ml-1 text-xs font-normal">
                            ({technical.sources.retrievedLinked} de fichas vinculadas al escenario)
                          </span>
                        ) : null}
                      </dd>
                    </div>
                  )}
                  <div className="bg-muted/50 rounded-lg p-3">
                    <dt className="text-muted-foreground text-xs">Fichas vinculadas al escenario</dt>
                    <dd className="font-display text-lg font-semibold">{technical.sources.cards}</dd>
                  </div>
                  <div className="bg-muted/50 rounded-lg p-3">
                    <dt className="text-muted-foreground text-xs">Claims comerciales autorizados</dt>
                    <dd className="font-display text-lg font-semibold">{technical.sources.claims}</dd>
                  </div>
                </dl>
                {technical.sources.limitations.length > 0 && (
                  <ul className="text-muted-foreground mt-3 list-disc space-y-1 pl-5">
                    {technical.sources.limitations.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                )}
                {technical.sources.blockedCompetencies.length > 0 && (
                  <p className="text-muted-foreground mt-2 text-xs">
                    Competencias que requieren fuentes: {technical.sources.blockedCompetencies.join(", ")}.
                  </p>
                )}
                {technical.consultedFragments.length > 0 && (
                  <div className="mt-4">
                    <h3 className="text-xs font-semibold">Fichas aprobadas consultadas por el evaluador</h3>
                    <ul className="mt-2 space-y-1.5">
                      {technical.consultedFragments.map((f) => (
                        <li key={f.cardId}>
                          <Link href={routes.card(f.cardId)} className="text-teal font-medium hover:underline">
                            {f.title}
                          </Link>
                          {f.linkedToScenario && <span className="text-muted-foreground text-xs"> · vinculada al escenario</span>}
                          {f.provenance.length > 0 && (
                            <p className="text-muted-foreground text-xs break-words">{f.provenance.join(" — ")}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
            <div className="space-y-4">
              {technical.scientificChecks.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold">Verificación de exactitud de tus afirmaciones</h3>
                  <ul className="mt-2 space-y-2">
                    {technical.scientificChecks.map((k, i) => (
                      <ScientificCheck key={i} check={k} competency={k.competency} />
                    ))}
                  </ul>
                </div>
              )}
              {technical.promotionalChecks.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold">Afirmaciones promocionales (claims comerciales)</h3>
                  <ul className="mt-2 space-y-2">
                    {technical.promotionalChecks.map((k, i) => (
                      <li key={i} className={cn("border-l-2 pl-3", k.authorized ? "border-success/50" : "border-destructive/50")}>
                        <q className="text-[13px] italic">{k.statement}</q>
                        <p className="mt-0.5 flex items-center gap-1.5 text-xs font-medium">
                          <span className={cn("size-2 rounded-full", k.authorized ? DOT.success : DOT.danger)} aria-hidden />
                          {k.label}
                        </p>
                        {k.reason && <p className="text-muted-foreground text-xs">{k.reason}</p>}
                        <TurnLink turn={k.turnIndex} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {technical.incompleteReasons.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold">Competencias sin resultado y motivo registrado</h3>
                  <ul className="mt-2 space-y-1.5">
                    {technical.incompleteReasons.map((r) => (
                      <li key={r.competency}>
                        <span className="font-medium">{r.competency}:</span>{" "}
                        <span className="text-muted-foreground">{r.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div>
                <h3 className="text-xs font-semibold">Cómo se calcula la nota</h3>
                <p className="text-muted-foreground mt-1">{technical.scoringNote}</p>
              </div>
              {outcome.dependsOn.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold">De qué depende el resultado comercial</h3>
                  <p className="text-muted-foreground mt-1">{outcome.dependsOn.join(", ")}.</p>
                </div>
              )}
            </div>
          </div>
        </details>
      </Card>
    </div>
  );
}

function ScientificCheck({
  check,
  competency,
}: {
  check: {
    statement: string;
    turnIndex: number;
    verdict: string;
    tone: ReportTone;
    reason: string;
    sources: { cardId: string; title: string }[];
    propositions?: {
      text: string;
      verdict: string;
      tone: ReportTone;
      reason: string;
      repeated: boolean;
      sources: { cardId: string; title: string }[];
    }[];
  };
  competency?: string;
}) {
  return (
    <li className="border-teal/40 border-l-2 pl-3">
      <q className="text-foreground/90 text-[13px] italic">{check.statement}</q>
      <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs font-medium">
        <span className={cn("size-2 shrink-0 rounded-full", DOT[check.tone])} aria-hidden />
        {check.verdict}
        {competency && <span className="text-muted-foreground font-normal">· {competency}</span>}
      </p>
      {check.propositions && check.propositions.length > 0 ? (
        <ul className="mt-1 space-y-1">
          {check.propositions.map((p, i) => (
            <li key={i} className="text-xs">
              <span className="flex items-start gap-1.5">
                <span className={cn("mt-1 size-1.5 shrink-0 rounded-full", DOT[p.tone])} aria-hidden />
                <span>
                  <span className="font-medium">{p.verdict}:</span> {p.text}
                  {p.repeated && <span className="text-muted-foreground"> (repetida; no cuenta de nuevo)</span>}
                  {p.reason && <span className="text-muted-foreground"> — {p.reason}</span>}
                  {p.sources.length > 0 && (
                    <span>
                      {" "}
                      ·{" "}
                      {p.sources.map((src, j) => (
                        <span key={src.cardId + j}>
                          {j > 0 && ", "}
                          <Link href={routes.card(src.cardId)} className="text-teal hover:underline">
                            {src.title}
                          </Link>
                        </span>
                      ))}
                    </span>
                  )}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        check.reason && <p className="text-muted-foreground mt-0.5 text-xs">{check.reason}</p>
      )}
      {(!check.propositions || check.propositions.length === 0) && check.sources.length > 0 && (
        <p className="mt-0.5 text-xs">
          Fuente:{" "}
          {check.sources.map((src, i) => (
            <span key={src.cardId + i}>
              {i > 0 && ", "}
              <Link href={routes.card(src.cardId)} className="text-teal hover:underline">
                {src.title}
              </Link>
            </span>
          ))}
        </p>
      )}
      <TurnLink turn={check.turnIndex} />
    </li>
  );
}

function FeedbackList({
  items,
  empty,
}: {
  items: { text: string; competency: string | null; turnIndex: number | null }[];
  empty: string;
}) {
  if (items.length === 0) return <p className="text-muted-foreground text-sm">{empty}</p>;
  const VISIBLE = 4;
  const render = (list: typeof items, offset = 0) => (
    <ul className="space-y-3">
      {list.map((it, i) => (
        <li key={offset + i} className="text-sm leading-snug">
          <p>{it.text}</p>
          {(it.competency || it.turnIndex != null) && (
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {it.competency && <span className="text-muted-foreground text-xs">{it.competency}</span>}
              <TurnLink turn={it.turnIndex} />
            </p>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {render(items.slice(0, VISIBLE))}
      {items.length > VISIBLE && (
        <Disclosure summary={`Ver ${items.length - VISIBLE} más`} className="mt-3">
          {render(items.slice(VISIBLE), VISIBLE)}
        </Disclosure>
      )}
    </>
  );
}
