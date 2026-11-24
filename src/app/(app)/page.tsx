import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ArrowRight,
  CalendarCheck,
  ClipboardCheck,
  FileText,
  MapPin,
  Search,
  Sparkles,
} from "lucide-react";
import {
  Empty,
  Page,
  Panel,
  PanelTitle,
  Pill,
  Ring,
  Stat,
} from "@/components/kit";
import { UsageBadge } from "@/components/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { formatDay } from "@/lib/labels";
import { homeFor } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { getUiView } from "@/lib/ui-view";
import { listHomeCards } from "@/modules/cards/service";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { isDomainError } from "@/lib/errors";
import { getStudyProgram } from "@/modules/learning/study-service";
import { contentAvailability, missingContent } from "@/modules/catalog/availability";

/** Representative home. Only real data is shown; training metrics stay empty until they exist. */
export default async function RepHome() {
  const actor = await requireActorOrRedirect();
  const uiView = await getUiView(actor);
  // Supervisors land here only when they explicitly chose the representative UI view.
  if (uiView === "manager") redirect(homeFor(actor, uiView));
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const isDemo = await isDemoSessionPreferred();
  // Independent reads: published cards and the training state load in parallel.
  const [homeCards, program] = await Promise.all([
    listHomeCards(actor, {
      productId: scope.current.productId,
      marketId: scope.current.marketId,
    }),
    // Real training state (same source as «Mi capacitación»); null when there is no active plan.
    getStudyProgram(actor, {
      productId: scope.current.productId,
      marketId: scope.current.marketId,
      isDemo,
    }).catch((e) => {
      if (isDomainError(e) && e.code === "NOT_FOUND") return null;
      throw e;
    }),
  ]);
  // Without a plan: what this product × market offers decides the next step (never a dead end).
  const availability = program ? null : await contentAvailability(actor, scope.current);
  const next = !availability
    ? null
    : availability.diagnostic
      ? { href: "/diagnostico", label: "Ir al diagnóstico", text: "Hacé el diagnóstico para generar tu plan. Mientras tanto podés consultar el conocimiento oficial aprobado." }
      : availability.program
        ? { href: "/capacitacion", label: "Empezar la capacitación", text: `${scope.current.productName} todavía no tiene diagnóstico: empezá el programa desde el principio.` }
        : { href: null, label: "", text: `La capacitación de ${scope.current.productName} en ${scope.current.marketName} todavía no está disponible: falta ${missingContent(availability).join(", ")}.` };
  const firstName = actor.name.split(" ")[0];
  const objectives = program?.phases.flatMap((p) => p.objectives) ?? [];
  const current =
    objectives.find((o) => o.isCurrent) ??
    objectives.find((o) => o.mastery === "pending");
  const demonstratedPct = program?.totals.objectives
    ? Math.round(
        (program.totals.demonstrated / program.totals.objectives) * 100,
      )
    : 0;

  return (
    <Page>
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="text-muted-foreground mb-1 flex items-center gap-2 text-xs font-semibold">
            <MapPin className="text-teal size-3.5" />
            Mercado: {scope.current.marketName}
          </div>
          <h1 className="text-2xl font-semibold sm:text-3xl">
            Hola, {firstName} 👋
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Tu capacitación actual:{" "}
            <span className="text-foreground font-semibold">
              {scope.current.productName}
            </span>
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            href={routes.search}
            className={buttonVariants({ variant: "outline" })}
          >
            <Search className="size-4" />
            Buscar conocimiento
          </Link>
          {homeCards.items[0] && (
            <Link
              href={routes.card(homeCards.items[0].cardId)}
              className={buttonVariants()}
            >
              <FileText className="size-4" />
              Ver fichas
            </Link>
          )}
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Panel className="bg-navy text-navy-foreground relative overflow-hidden lg:col-span-2">
          <div className="bg-teal/20 absolute -top-10 -right-10 size-48 rounded-full blur-2xl" />
          <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center">
            <div className="bg-card text-card-foreground self-start rounded-full p-1 sm:self-auto">
              <Ring value={demonstratedPct} size={112} label="demostrado" />
            </div>
            {program ? (
              <div className="min-w-0 flex-1">
                <Pill tone="teal">En curso</Pill>
                <div className="text-navy-foreground/70 mt-2 text-xs tracking-wider uppercase">
                  {current
                    ? `Fase ${current.phaseOrder} · objetivo actual`
                    : "Programa completado"}
                </div>
                <div className="font-display mt-1 text-xl font-semibold">
                  {current
                    ? `${current.code} · ${current.title}`
                    : "Completaste todos los objetivos de tu plan"}
                </div>
                <p className="text-navy-foreground/80 mt-1 text-sm">
                  {program.totals.cardsStudied}/{program.totals.cards} fichas
                  estudiadas · {program.totals.demonstrated}/
                  {program.totals.objectives} objetivos demostrados
                </p>
                <Link
                  href={routes.training}
                  className={buttonVariants({
                    variant: "secondary",
                    className: "mt-4",
                  })}
                >
                  Continuar capacitación <ArrowRight className="size-4" />
                </Link>
              </div>
            ) : (
              <div className="flex-1">
                <Pill tone="teal">No iniciado</Pill>
                <div className="text-navy-foreground/70 mt-2 text-xs tracking-wider uppercase">
                  Estado del programa
                </div>
                <div className="font-display mt-1 text-xl font-semibold">
                  Todavía no tenés un plan de capacitación
                </div>
                <p className="text-navy-foreground/80 mt-1 text-sm" data-home-next>
                  {next?.text}
                </p>
                {next?.href && (
                  <Link
                    href={next.href}
                    className={buttonVariants({
                      variant: "secondary",
                      className: "mt-4",
                    })}
                  >
                    {next.label} <ArrowRight className="size-4" />
                  </Link>
                )}
              </div>
            )}
          </div>
        </Panel>
        <Panel>
          <PanelTitle icon={<CalendarCheck className="text-teal size-4" />}>
            Última sesión completada
          </PanelTitle>
          <p className="text-muted-foreground text-sm">
            Aún no hay sesiones de capacitación registradas.
          </p>
          <div className="mt-5 grid grid-cols-2 gap-3 text-center">
            <div className="bg-muted rounded-xl p-3">
              <div className="font-display text-xl font-semibold">0</div>
              <div className="text-muted-foreground text-[11px]">lecciones</div>
            </div>
            <div className="bg-muted rounded-xl p-3">
              <div className="font-display text-xl font-semibold">0</div>
              <div className="text-muted-foreground text-[11px]">
                visitas evaluadas
              </div>
            </div>
          </div>
        </Panel>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Fichas aprobadas"
          value={homeCards.total}
          hint="Conocimiento oficial disponible"
          icon={<FileText className="text-teal size-4" />}
        />
        <Stat
          label="Diagnóstico inicial"
          value="—"
          hint="Módulo pendiente"
          icon={<ClipboardCheck className="text-teal size-4" />}
        />
        <Stat
          label="Fase actual"
          value={current ? `Fase ${current.phaseOrder}` : "—"}
          hint={
            current
              ? current.code
              : program
                ? "Programa completado"
                : "Sin iniciar"
          }
        />
        <Stat label="Último roleplay" value="—" hint="Ver /roleplays" />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <Panel className="lg:col-span-2">
          <PanelTitle
            icon={<FileText className="text-teal size-4" />}
            action={
              <Link
                href={routes.search}
                className="text-teal flex items-center gap-1 text-xs font-semibold"
              >
                <Search className="size-3.5" />
                Buscar
              </Link>
            }
          >
            Conocimiento aprobado
          </PanelTitle>
          {homeCards.total === 0 ? (
            <p className="text-muted-foreground text-sm">
              Todavía no hay fichas aprobadas para {scope.current.productName}{" "}
              en tu mercado.
            </p>
          ) : (
            <ul className="space-y-2">
              {homeCards.items.map((c) => (
                <li key={c.cardId}>
                  <Link
                    href={routes.card(c.cardId)}
                    className="hover:border-teal flex items-center justify-between gap-3 rounded-lg border p-3 text-sm transition"
                  >
                    <span className="truncate font-medium">{c.title}</span>
                    <span className="flex shrink-0 items-center gap-2">
                      <UsageBadge value={c.usageClassification} />
                      <span className="text-muted-foreground hidden text-xs sm:inline">
                        vigente hasta {formatDay(c.expiresAt)}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel>
          <PanelTitle icon={<Sparkles className="text-teal size-4" />}>
            Perfil de competencias
          </PanelTitle>
          <Empty
            icon={<Sparkles className="size-5" />}
            title="Sin datos todavía"
            desc="Tus competencias se calcularán a partir de evaluaciones reales cuando se habiliten el diagnóstico y la capacitación."
          />
        </Panel>
      </div>
    </Page>
  );
}
