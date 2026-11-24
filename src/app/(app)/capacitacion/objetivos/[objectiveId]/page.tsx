import { notFound, redirect } from "next/navigation";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { isDomainError } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { locateStudyObjective } from "@/modules/learning/study-service";

/**
 * Old lesson links: the program is studied in the presentation viewer, so a lesson opens its block
 * (for 02+, the pink cover). Validated against the active plan and permissions.
 */
export default async function LessonRedirectPage({ params }: { params: Promise<{ objectiveId: string }> }) {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const { objectiveId } = await params;
  const at = await locateStudyObjective(
    actor,
    { productId: scope.current.productId, marketId: scope.current.marketId, isDemo: await isDemoSessionPreferred() },
    objectiveId,
  ).catch((e) => {
    if (isDomainError(e) && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) return null;
    throw e;
  });
  if (!at) notFound();
  redirect(routes.trainingPresentation(at.phaseOrder, { objectiveId: at.objectiveId }));
}
