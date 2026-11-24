import Link from "next/link";
import {
  ArrowLeft,
  BookOpen,
  MessageCircleQuestion,
  Target,
} from "lucide-react";
import { CoachStart, CoachWorkspace } from "@/components/learning/coach-client";
import { DemoBanner } from "@/components/learning/demo-banner";
import { Empty, Page, Pill } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { getActiveCoachSession } from "@/modules/learning/coach-service";
import { getActivePlan } from "@/modules/learning/plan-service";
import { getStudyLesson } from "@/modules/learning/study-service";
import { NotAvailableYet } from "@/components/not-available";
import { contentAvailability } from "@/modules/catalog/availability";

type SP = Promise<{ objetivo?: string; ficha?: string; q?: string }>;

/**
 * Full-screen coach consultant. Optional study context (objective / card) comes from the
 * lesson or card that opened it; it is validated server-side and invalid ids are ignored.
 */
export default async function CoachPage({
  searchParams,
}: {
  searchParams: SP;
}) {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const isDemo = await isDemoSessionPreferred();
  const sp = await searchParams;
  const s = {
    productId: scope.current.productId,
    marketId: scope.current.marketId,
    isDemo,
  };

  // Plan and lesson share the per-request plan lookup; the lesson frame skips the similarity
  // search and the card comes from the lesson's own validated material (no full card load).
  const [plan, lesson] = await Promise.all([
    getActivePlan(actor, s),
    sp.objetivo
      ? getStudyLesson(actor, s, sp.objetivo, { complementary: false }).catch(() => null)
      : null,
  ]);
  if (!plan) {
    const availability = await contentAvailability(actor, scope.current);
    if (!availability.program) {
      return (
        <Page>
          <NotAvailableYet
            icon={<MessageCircleQuestion className="size-5" />}
            title={`El Coach de capacitación de ${scope.current.productName} todavía no está disponible`}
            productName={scope.current.productName}
            marketName={scope.current.marketName}
            availability={availability}
          />
        </Page>
      );
    }
    return (
      <Page>
        <DemoBanner enabled={isDemo} nextPath="/capacitacion/coach" />
        <Empty
          icon={<MessageCircleQuestion className="size-5" />}
          title="Sin plan activo"
          desc="Para consultar al coach necesitás un plan de capacitación."
          action={
            <Link
              href="/diagnostico"
              className="text-teal text-sm font-semibold"
            >
              Ir al diagnóstico →
            </Link>
          }
        />
      </Page>
    );
  }

  const card =
    lesson && sp.ficha
      ? (lesson.cards.find((c) => c.cardId === sp.ficha) ?? null)
      : null;
  const context = lesson
    ? { objectiveId: lesson.objective.id, cardId: card?.cardId }
    : undefined;
  // Back to the very slide that was being read (the program is studied in the presentation viewer).
  const back = card
    ? {
        href: routes.trainingPresentation(lesson!.phase.orderIndex, { objectiveId: lesson!.objective.id, cardId: card.cardId }),
        label: "Volver a la presentación",
      }
    : lesson
      ? {
          href: routes.trainingPresentation(lesson.phase.orderIndex, { objectiveId: lesson.objective.id }),
          label: "Volver a la presentación",
        }
      : { href: routes.training, label: "Volver a Mi capacitación" };
  const self = routes.trainingCoach({
    objectiveId: context?.objectiveId,
    cardId: context?.cardId,
    q: sp.q,
  });
  const session = await getActiveCoachSession(actor, { ...s, planId: plan.id });

  return (
    // Viewport-tall column (minus the mobile top bar): header + context stay, the chat fills the rest.
    <Page className="flex h-[calc(100dvh-49px)] max-w-5xl flex-col py-4 sm:py-5 lg:h-dvh">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Link
          href={back.href}
          className="text-muted-foreground hover:text-foreground inline-flex min-h-9 items-center gap-1.5 text-sm font-medium"
        >
          <ArrowLeft className="size-4" />
          {back.label}
        </Link>
        <div className="flex items-center gap-4">
          {!isDemo && (
            <div className="[&>form]:mb-0">
              <DemoBanner enabled={false} nextPath={self} />
            </div>
          )}
          <h1 className="text-base font-semibold">Coach de capacitación</h1>
        </div>
      </div>
      {isDemo && <DemoBanner enabled nextPath={self} />}
      {lesson && (
        <div
          className="bg-card mb-3 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-xs"
          aria-label="Contexto de la consulta"
        >
          <span className="text-muted-foreground">Consultando sobre:</span>
          <Pill tone="muted">Fase {lesson.phase.orderIndex}</Pill>
          <Pill tone="teal" className="min-w-0 rounded-lg whitespace-normal">
            <Target aria-hidden className="size-3" />
            {lesson.objective.code} · {lesson.objective.title}
          </Pill>
          {card && (
            <Pill tone="navy" className="min-w-0 rounded-lg whitespace-normal">
              <BookOpen aria-hidden className="size-3" />
              {card.title}
            </Pill>
          )}
          {!lesson.isCurrent && (
            <span className="text-muted-foreground">
              Modo consulta: no cuenta como evaluación de tu objetivo actual.
            </span>
          )}
        </div>
      )}
      {session ? (
        <CoachWorkspace
          session={session as never}
          variant="full"
          context={context}
          initialText={sp.q ?? ""}
        />
      ) : (
        <CoachStart planId={plan.id} isDemo={isDemo} returnTo={self} />
      )}
    </Page>
  );
}
