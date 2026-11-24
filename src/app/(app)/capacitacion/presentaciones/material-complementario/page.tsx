import Link from "next/link";
import { notFound } from "next/navigation";
import { PresentationViewer } from "@/components/learning/presentation-viewer";
import { Empty, Page } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { isDomainError } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { getComplementaryPresentation } from "@/modules/learning/study-service";
import { startingSlide } from "../start";

export const metadata = { title: "Material complementario" };

/** Independent presentation with the complementary material of the whole program (deduplicated). */
export default async function ComplementaryPresentationPage({
  searchParams,
}: {
  searchParams: Promise<{ d?: string; objetivo?: string; ficha?: string; detalle?: string; fase?: string }>;
}) {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const isDemo = await isDemoSessionPreferred();
  const data = await getComplementaryPresentation(actor, {
    productId: scope.current.productId,
    marketId: scope.current.marketId,
    isDemo,
  }).catch((e) => {
    if (isDomainError(e) && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) return null;
    throw e;
  });
  if (!data) notFound();
  if (data.blocks.length === 0) {
    return (
      <Page>
        <Empty
          icon={null}
          title="Material complementario"
          desc="Todavía no hay fichas complementarias aprobadas para los objetivos de tu programa."
          action={<Link href={routes.training} className="text-teal text-sm font-semibold">Volver a Capacitación</Link>}
        />
      </Page>
    );
  }
  const sp = await searchParams;
  // Index by phase (from Mi capacitación): ?fase=N opens that phase's section of the material.
  const phaseBlock = sp.fase != null ? data.blocks.find((b) => b.code === `Fase ${Number(sp.fase)}`) : undefined;
  const start = startingSlide(data.slides, phaseBlock ? { ...sp, objetivo: phaseBlock.id } : sp, data.savedSlideKey);
  return (
    <PresentationViewer
      presentationKey={data.key}
      mode="complementary"
      heading="Material complementario"
      basePath={routes.trainingComplementary}
      slides={data.slides}
      blocks={data.blocks}
      initialIndex={start.index}
      details={data.details}
      initialDetail={start.detail}
      resumed={start.resumed}
    />
  );
}
