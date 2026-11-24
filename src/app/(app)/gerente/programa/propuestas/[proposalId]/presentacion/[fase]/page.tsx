import { notFound } from "next/navigation";
import { PresentationViewer } from "@/components/learning/presentation-viewer";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDomainError } from "@/lib/errors";
import { getProposalComplementaryPresentation, getProposalPhasePresentation } from "@/modules/learning/study-service";
import { startingSlide } from "@/app/(app)/capacitacion/presentaciones/start";
import { alignRecordScope } from "@/lib/scope";

export const metadata = { title: "Vista previa de la propuesta" };

/** Manager preview of a draft proposal phase, in the representatives' viewer (read-only). */
export default async function ProposalPhasePreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ proposalId: string; fase: string }>;
  searchParams: Promise<{ d?: string; ficha?: string; detalle?: string }>;
}) {
  const actor = await requireActorOrRedirect();
  const { proposalId, fase } = await params;
  // «complementario» = the plan's complementary material section (plan mode).
  const complementary = fase === "complementario";
  const phaseOrder = complementary ? -1 : Number(fase);
  if (!complementary && (!Number.isInteger(phaseOrder) || phaseOrder < 0 || phaseOrder > 50)) notFound();
  const data = await (complementary ? getProposalComplementaryPresentation(actor, proposalId) : getProposalPhasePresentation(actor, proposalId, phaseOrder)).catch((e) => {
    if (isDomainError(e) && ["NOT_FOUND", "FORBIDDEN"].includes(e.code)) return null;
    throw e;
  });
  if (!data) notFound();
  await alignRecordScope(actor, data.scope);
  const start = startingSlide(data.slides, await searchParams, null);
  return (
    <PresentationViewer
      presentationKey={data.key}
      mode="preview"
      readOnly
      heading={complementary ? "Vista previa · Material complementario" : `Vista previa · Fase ${phaseOrder} · ${data.phaseTitle}`}
      basePath={`/gerente/programa/propuestas/${proposalId}/presentacion/${complementary ? "complementario" : phaseOrder}`}
      slides={data.slides}
      blocks={data.blocks}
      initialIndex={start.index}
      details={data.details}
      initialDetail={start.detail}
      resumed={false}
    />
  );
}
