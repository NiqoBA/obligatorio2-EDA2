import Link from "next/link";
import { notFound } from "next/navigation";
import { PresentationViewer } from "@/components/learning/presentation-viewer";
import { Empty, Page } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { isDomainError } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { getPhasePresentation } from "@/modules/learning/study-service";
import { startingSlide } from "../../start";

export const metadata = { title: "Presentación de la fase" };

/** Navigable presentation of one phase of the published program (Representante → Capacitación). */
export default async function PhasePresentationPage({
  params,
  searchParams,
}: {
  params: Promise<{ fase: string }>;
  searchParams: Promise<{ d?: string; objetivo?: string; ficha?: string; detalle?: string }>;
}) {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const isDemo = await isDemoSessionPreferred();
  const { fase } = await params;
  const phaseOrder = Number(fase);
  if (!Number.isInteger(phaseOrder) || phaseOrder < 0 || phaseOrder > 50) notFound();
  const data = await getPhasePresentation(
    actor,
    { productId: scope.current.productId, marketId: scope.current.marketId, isDemo },
    phaseOrder,
  ).catch((e) => {
    if (isDomainError(e) && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) return null;
    throw e;
  });
  if (!data) notFound();
  if (data.blocks.every((b) => b.cards.length === 0)) {
    return (
      <Page>
        <Empty
          icon={null}
          title={`Fase ${data.phase.orderIndex} · ${data.phase.title}`}
          desc="Esta fase todavía no tiene fichas aprobadas vinculadas a sus objetivos."
          action={<Link href={routes.training} className="text-teal text-sm font-semibold">Volver a Capacitación</Link>}
        />
      </Page>
    );
  }
  const start = startingSlide(data.slides, await searchParams, data.savedSlideKey);
  return (
    <PresentationViewer
      presentationKey={data.key}
      mode="phase"
      heading={`Fase ${data.phase.orderIndex} · ${data.phase.title}`}
      basePath={routes.trainingPresentation(data.phase.orderIndex)}
      slides={data.slides}
      blocks={data.blocks}
      initialIndex={start.index}
      details={data.details}
      initialDetail={start.detail}
      resumed={start.resumed}
      nextHref={data.nextPhase ? routes.trainingPresentation(data.nextPhase.orderIndex) : routes.trainingComplementary}
      nextLabel={data.nextPhase ? `Fase ${data.nextPhase.orderIndex} · ${data.nextPhase.title}` : "Material complementario"}
    />
  );
}
