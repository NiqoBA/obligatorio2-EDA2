import Link from "next/link";
import { notFound } from "next/navigation";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDomainError } from "@/lib/errors";
import { CONTENT_TYPE_LABEL, DIFFICULTY_LABEL } from "@/lib/labels";
import { can } from "@/modules/auth/permissions";
import { CONTENT_TYPES, DIFFICULTIES, getCardDetail, listCategories } from "@/modules/cards/service";
import { EditForm } from "./edit-form";

export default async function EditCardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActorOrRedirect();
  if (!can(actor, "cards:edit")) notFound();
  const detail = await getCardDetail(actor, id).catch((e) => {
    if (isDomainError(e) && ["NOT_FOUND", "FORBIDDEN"].includes(e.code)) notFound();
    throw e;
  });
  const base = detail.versions.find((v) => v.id === detail.card.currentVersionId);
  if (!base || detail.card.archivedAt) notFound();
  const categories = await listCategories(actor);

  return (
    <div className="max-w-3xl space-y-4">
      <Link href={`/cards/${id}`} className="text-muted-foreground text-sm hover:underline">
        ← Volver a la ficha
      </Link>
      <h1 className="text-xl font-semibold">Editar ficha</h1>
      <p className="text-muted-foreground text-sm">
        Se creará la versión {Math.max(...detail.versions.map((v) => v.versionNumber)) + 1} a partir de la v{base.versionNumber}. La
        evidencia se conserva. La versión publicada (si existe) sigue vigente hasta que la nueva sea aprobada por otra persona.
      </p>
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
    </div>
  );
}
