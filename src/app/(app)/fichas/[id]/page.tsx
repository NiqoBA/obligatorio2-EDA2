import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Page } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { getPageScope } from "@/lib/scope";
import { locateStudyCard } from "@/modules/learning/study-service";
import { isSupervisor } from "@/lib/navigation";
import { getUiView } from "@/lib/ui-view";
import { presentationReturnPath, routes } from "@/lib/routes";
import { CardDetail } from "../card-detail";

/** Card page: representatives see the published version read-only; supervisors get the review workflow. */
export default async function CardPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ v?: string; volver?: string }>;
}) {
  const [{ id }, { v, volver }] = await Promise.all([params, searchParams]);
  const returnTo = presentationReturnPath(volver);
  const actor = await requireActorOrRedirect();
  // Representatives study program material in the presentation viewer: a card linked to their
  // plan opens its slide with the full detail. Anything else stays a consultation result here.
  // The representative view (also a supervisor previewing it) studies in the viewer; the manager
  // view keeps the review screen.
  if ((await getUiView(actor)) === "representative" && !volver && !v) {
    const scope = await getPageScope(actor);
    const at = scope
      ? await locateStudyCard(actor, { productId: scope.current.productId, marketId: scope.current.marketId, isDemo: await isDemoSessionPreferred() }, id).catch(() => null)
      : null;
    if (at) redirect(routes.trainingPresentation(at.phaseOrder, { objectiveId: at.objectiveId, cardId: id, detail: true }));
  }
  const back = returnTo
    ? { href: returnTo, label: "Volver a la presentación" }
    : isSupervisor(actor)
      ? { href: routes.cardsReview, label: "Revisión de fichas" }
      : { href: routes.search, label: "Búsqueda" };
  return (
    <Page className="max-w-5xl">
      <Link href={back.href} className="text-muted-foreground hover:text-foreground mb-4 inline-flex items-center gap-1.5 text-sm">
        <ArrowLeft className="size-4" />
        {back.label}
      </Link>
      <CardDetail actor={actor} cardId={id} versionId={v} />
      {returnTo && (
        <Link href={returnTo} className="mt-6 inline-flex items-center gap-1.5 text-sm font-semibold text-[#004AFD]" data-return>
          <ArrowLeft className="size-4" /> Volver a la presentación
        </Link>
      )}
    </Page>
  );
}
