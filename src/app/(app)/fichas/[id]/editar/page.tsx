import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Page, PageHeader, Panel } from "@/components/kit";
import { routes } from "@/lib/routes";
import { notFound } from "next/navigation";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDomainError } from "@/lib/errors";
import { CONTENT_TYPE_LABEL, DIFFICULTY_LABEL } from "@/lib/labels";
import { can } from "@/modules/auth/permissions";
import { CONTENT_TYPES, DIFFICULTIES, getCardDetail, listCategories } from "@/modules/cards/service";
import { EditForm } from "./edit-form";
import { alignRecordScope } from "@/lib/scope";

export default async function EditCardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActorOrRedirect();
  if (!can(actor, "cards:edit")) notFound();
  const detail = await getCardDetail(actor, id).catch((e) => {
    if (isDomainError(e) && ["NOT_FOUND", "FORBIDDEN"].includes(e.code)) notFound();
    throw e;
  });
  await alignRecordScope(actor, detail.card);
  const base = detail.versions.find((v) => v.id === detail.card.currentVersionId);
  if (!base || detail.card.archivedAt) notFound();
  const categories = await listCategories(actor, detail.card.productId);

  return (
    <Page className="max-w-3xl">
      <Link href={routes.cardReview(id)} className="text-muted-foreground hover:text-foreground mb-4 inline-flex items-center gap-1.5 text-sm">
        <ArrowLeft className="size-4" />
        Volver a la ficha
      </Link>
      <PageHeader
        eyebrow="Edición versionada"
        title="Editar ficha"
        desc={`Se creará la versión ${Math.max(...detail.versions.map((v) => v.versionNumber)) + 1} a partir de la v${base.versionNumber}. Las citas del documento se conservan. La versión publicada (si existe) sigue vigente hasta que la nueva sea aprobada por otra persona.`}
      />
      <Panel>
      <EditForm
        cardId={id}
        base={{
          id: base.id,
          title: base.title,
          categoryId: base.categoryId,
          mainConcept: base.mainConcept,
          introExplanation: base.introExplanation,
          advancedExplanation: base.advancedExplanation,
          keyPoints: base.keyPoints,
          learningObjectives: base.learningObjectives,
          prerequisites: base.prerequisites,
          limitations: base.limitations,
          difficulty: base.difficulty,
          contentType: base.contentType,
        }}
        contentTypes={CONTENT_TYPES.map((t) => ({ value: t, label: CONTENT_TYPE_LABEL[t] ?? t }))}
        categories={categories.map((c) => ({ id: c.id, name: c.name }))}
        difficulties={DIFFICULTIES.map((d) => ({ value: d, label: DIFFICULTY_LABEL[d] ?? d }))}
      />
      </Panel>
    </Page>
  );
}
