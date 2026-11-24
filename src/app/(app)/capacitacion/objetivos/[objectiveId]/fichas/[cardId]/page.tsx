import { notFound, redirect } from "next/navigation";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { isDomainError } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { locateStudyCard } from "@/modules/learning/study-service";

/**
 * Old card-reader links: open the card's slide in the presentation viewer with «Ver detalle y
 * fuentes» already open (the complete card). Validated against the active plan and permissions.
 */
export default async function StudyCardRedirectPage({ params }: { params: Promise<{ objectiveId: string; cardId: string }> }) {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const { objectiveId, cardId } = await params;
  const at = await locateStudyCard(
    actor,
    { productId: scope.current.productId, marketId: scope.current.marketId, isDemo: await isDemoSessionPreferred() },
    cardId,
    objectiveId,
  ).catch((e) => {
    if (isDomainError(e) && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) return null;
    throw e;
  });
  if (!at) notFound();
  redirect(routes.trainingPresentation(at.phaseOrder, { objectiveId: at.objectiveId, cardId, detail: true }));
}
