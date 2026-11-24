import Link from "next/link";
import { ArrowUpRight, GraduationCap } from "lucide-react";
import { DemoBanner } from "@/components/learning/demo-banner";
import { ProgramIndex } from "@/components/learning/program-index";
import { SlideCanvas } from "@/components/learning/slide-canvas";
import { Empty, Page, Panel } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { isDomainError } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import type { Slide } from "@/modules/learning/presentation";
import { getTrainingOverview } from "@/modules/learning/study-service";
import { NotAvailableYet } from "@/components/not-available";
import { ActionForm } from "@/components/action-form";
import { createPlanAction } from "../learning-actions";
import { contentAvailability } from "@/modules/catalog/availability";

const BLUE = "#004AFD";
const DESIGN_W = 960;

/** Real slide (same renderer as the viewer thumbnails), scaled to `width`. */
function SlideThumb({ slide, width, selected = false }: { slide: Slide; width: number; selected?: boolean }) {
  const scale = width / DESIGN_W;
  return (
    <div
      className="overflow-hidden rounded-lg bg-white"
      style={{ width, height: (width * 9) / 16, boxShadow: selected ? `0 0 0 2px ${BLUE}` : "0 0 0 1px #e2dfe8" }}
      aria-hidden
    >
      <div style={{ width: DESIGN_W, height: (DESIGN_W * 9) / 16, transform: `scale(${scale})`, transformOrigin: "top left" }}>
        <SlideCanvas slide={slide} thumbnail />
      </div>
    </div>
  );
}

/** «Mi capacitación»: continue where you left off and the program index — studied in the viewer. */
export default async function TrainingPage() {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const isDemo = await isDemoSessionPreferred();
  const data = await getTrainingOverview(actor, {
    productId: scope.current.productId,
    marketId: scope.current.marketId,
    isDemo,
  }).catch((e) => {
    if (isDomainError(e) && e.code === "NOT_FOUND") return null;
    throw e;
  });

  const header = (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-teal text-xs font-semibold tracking-wider uppercase">
          {scope.current.productName} · {scope.current.marketName}
        </p>
        <h1 className="mt-1 text-3xl font-semibold">Mi capacitación</h1>
        <p className="text-muted-foreground mt-1">Estudiá el programa por presentaciones.</p>
      </div>
      <Link href="/progreso" className="inline-flex items-center gap-1 text-sm font-semibold" style={{ color: BLUE }}>
        Mi progreso <ArrowUpRight className="size-4" />
      </Link>
    </div>
  );

  if (!data) {
    const availability = await contentAvailability(actor, scope.current);
    if (!availability.program) {
      return (
        <Page>
          {header}
          <NotAvailableYet
            icon={<GraduationCap className="size-5" />}
            title={`La capacitación de ${scope.current.productName} todavía no está disponible`}
            productName={scope.current.productName}
            marketName={scope.current.marketName}
            availability={availability}
          />
        </Page>
      );
    }
    if (!availability.diagnostic) {
      // Program published but no diagnostic for this product × market: start the program from
      // scratch (there is no diagnostic to personalize it with).
      return (
        <Page>
          {header}
          <DemoBanner enabled={isDemo} nextPath="/capacitacion" />
          <Empty
            icon={<GraduationCap className="size-5" />}
            title={`Empezá la capacitación de ${scope.current.productName}`}
            desc={`${scope.current.productName} en ${scope.current.marketName} todavía no tiene diagnóstico publicado: el programa se recorre completo, desde el principio.`}
            action={
              <ActionForm action={createPlanAction} submitLabel="Empezar desde cero" pendingLabel="Generando plan…">
                <input type="hidden" name="productId" value={scope.current.productId} />
                <input type="hidden" name="marketId" value={scope.current.marketId} />
                <input type="hidden" name="route" value="from_scratch" />
                <input type="hidden" name="isDemo" value={isDemo ? "true" : "false"} />
              </ActionForm>
            }
          />
        </Page>
      );
    }
    return (
      <Page>
        {header}
        <DemoBanner enabled={isDemo} nextPath="/capacitacion" />
        <Empty
          icon={<GraduationCap className="size-5" />}
          title="Sin plan activo"
          desc="Completá el diagnóstico y elegí una ruta personalizada o desde cero para empezar a estudiar."
          action={
            <Link href="/diagnostico" className="text-teal text-sm font-semibold">
              Ir al diagnóstico →
            </Link>
          }
        />
      </Page>
    );
  }

  const c = data.continue;
  const href = c ? routes.trainingPresentation(c.phaseOrder, { slide: c.slideKey }) : null;

  return (
    <Page>
      {header}
      <DemoBanner enabled={isDemo} nextPath="/capacitacion" />
      {data.plan.newerProgramVersionAvailable && (
        <Panel className="border-warning/40 bg-warning-soft mb-5 text-sm">
          Hay una versión nueva del programa de capacitación. Tu plan sigue en la versión anterior y conserva tu progreso. Para estudiar el
          programa nuevo, generá un plan nuevo desde{" "}
          <Link href="/diagnostico" className="text-teal underline">
            Diagnóstico
          </Link>
          .
        </Panel>
      )}

      {c && href ? (
        <section className="bg-card mb-8 grid gap-6 rounded-3xl border p-5 sm:p-7 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center" aria-labelledby="continue-title" data-continue={c.mode}>
          <div className="min-w-0 space-y-3 lg:border-r lg:pr-8">
            <p className="text-teal text-sm font-semibold tracking-wider uppercase">{c.mode === "resume" ? "Continuar capacitación" : "Empezar capacitación"}</p>
            <h2 id="continue-title" className="text-2xl font-semibold sm:text-3xl">
              {c.phaseTitle}
            </h2>
            {c.block && (
              <p className="text-muted-foreground text-lg">
                Bloque {c.block.number} · {c.block.title}
              </p>
            )}
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <span className="h-4 w-1 rounded-full bg-[#A5467C]" aria-hidden />
              Fase {c.phaseOrder} · diapositiva {c.index + 1} de {c.total}
            </p>
            <div className="flex flex-wrap items-center gap-4 pt-2">
              <Link href={href} className="inline-flex items-center rounded-xl px-6 py-3 text-base font-semibold text-white shadow-sm" style={{ background: BLUE }} data-continue-cta>
                {c.mode === "resume" ? "Retomar presentación" : "Empezar presentación"}
              </Link>
              <span className="text-muted-foreground text-sm" data-study-summary>
                Material estudiado: {data.totals.cardsStudied} de {data.totals.cards} fichas
              </span>
            </div>
          </div>
          <Link href={href} className="hidden flex-col items-center gap-3 sm:flex" aria-label="Abrir la diapositiva">
            <SlideThumb slide={c.slides[0]!} width={420} />
            <div className="flex gap-2.5">
              {c.slides.map((s, i) => (
                <SlideThumb key={s.key} slide={s} width={124} selected={i === 0} />
              ))}
            </div>
          </Link>
        </section>
      ) : (
        <Panel className="mb-8 text-sm">Tu plan todavía no tiene material publicado para estudiar.</Panel>
      )}

      <h2 className="mb-3 text-2xl font-semibold">Presentaciones del programa</h2>
      <ProgramIndex phases={data.phases} currentPhase={data.currentPhase} />
    </Page>
  );
}
