import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Page, PageHeader, Panel, PanelTitle, Pill } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { DomainError } from "@/lib/errors";
import { formatDate } from "@/lib/labels";
import { routes } from "@/lib/routes";
import { can } from "@/modules/auth/permissions";
import { getCurriculumProposalDetail } from "@/modules/learning/curriculum-service";
import { previewCurriculumPublication } from "@/modules/learning/program-service";
import { ActionForm } from "@/components/action-form";
import { Input } from "@/components/ui/input";
import { publishCurriculumProposalAction } from "../../programa-actions";
import { alignRecordScope } from "@/lib/scope";

const DIFFICULTY: Record<string, string> = { basic: "Básico", intermediate: "Intermedio", advanced: "Avanzado" };

/** Read-only review of a curriculum proposal draft. Does not publish or modify the program. */
export default async function CurriculumProposalPage({ params }: { params: Promise<{ proposalId: string }> }) {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "learning:manage")) notFound();
  const { proposalId } = await params;
  let detail;
  try {
    detail = await getCurriculumProposalDetail(actor, proposalId);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const { proposal, phases, gaps, program } = detail;
  const here = (await alignRecordScope(actor, proposal))!.current;
  const publication = await previewCurriculumPublication(actor, proposalId);

  return (
    <Page className="max-w-5xl">
      <Link
        href={routes.program}
        className="text-muted-foreground hover:text-foreground mb-4 inline-flex items-center gap-1.5 text-sm"
      >
        <ArrowLeft className="size-4" />
        Volver a Programa
      </Link>
      <PageHeader
        eyebrow="Borrador de propuesta de currículo"
        title={`Propuesta del ${formatDate(proposal.createdAt)}`}
        desc={
          <span className="flex flex-wrap items-center gap-2">
            <Pill tone="warning">{proposal.status === "draft" ? "Borrador" : proposal.status}</Pill>
            <span className="text-muted-foreground text-xs">
              {detail.objectiveCount} objetivos · {detail.cardCount} fichas vinculadas · {gaps.length} vacíos
              {detail.authorName ? ` · generada por ${detail.authorName}` : ""}
              {program ? ` · programa «${program.title}» (${program.status})` : " · sin programa vinculado"}
            </span>
          </span>
        }
      />

      {(proposal.proposal as { restructuredPhase?: number }).restructuredPhase != null && (
        <Panel className="mb-5 flex flex-wrap items-center justify-between gap-3 text-sm">
          <span>
            Esta propuesta reestructura la <strong>Fase {(proposal.proposal as { restructuredPhase: number }).restructuredPhase}</strong>. Revisá la secuencia
            tal como la vería un representante antes de publicarla.
          </span>
          <Link
            href={`/gerente/programa/propuestas/${proposalId}/presentacion/${(proposal.proposal as { restructuredPhase: number }).restructuredPhase}`}
            className="font-semibold text-[#004AFD] underline-offset-4 hover:underline"
          >
            Ver la presentación propuesta
          </Link>
        </Panel>
      )}

      {publication.publishedAs ? (
        <Panel className="border-success/40 mb-5 text-sm">
          <strong>Publicado como versión {publication.publishedAs.versionNumber ?? "—"} del programa</strong> el{" "}
          {formatDate(publication.publishedAs.at)}.{" "}
          <Link href={routes.program} className="text-teal underline">
            Ver programa
          </Link>
        </Panel>
      ) : publication.canPublish && can(actor, "learning:publish") ? (
        <Panel className="border-teal/40 mb-5 space-y-2 text-sm">
          <PanelTitle>Publicar programa</PanelTitle>
          <ul className="text-muted-foreground list-inside list-disc text-xs">
            {publication.program ? (
              <li>
                Se crea la <strong>versión {publication.nextVersionNumber}</strong> de «{publication.program.title}» con{" "}
                {publication.objectives} objetivos y se publica. La versión actual
                {publication.currentVersionNumber ? ` (${publication.currentVersionNumber})` : ""} queda archivada: no se borra
                y conserva su historial.
              </li>
            ) : (
              <li data-first-program>
                Es el primer programa de <strong>{here.productName}</strong> en {here.marketName}: se crea «Programa {here.productName} · {here.marketName}» con{" "}
                {publication.objectives} objetivos y se publica como versión 1.
              </li>
            )}
            <li>
              Se vinculan {publication.linkableCards} de {publication.cardsInProposal} fichas del borrador (solo las que hoy
              están aprobadas, publicadas y vigentes). El coach las usa como prioridad del objetivo y sigue consultando todo
              el conocimiento aprobado.
            </li>
            <li>
              {publication.activePlansOnCurrentVersion} planes activos siguen en la versión actual con su progreso; los planes
              nuevos usan la versión {publication.nextVersionNumber}. No se aprueban ni modifican fichas.
            </li>
          </ul>
          <details className="text-xs">
            <summary className="bg-teal text-primary-foreground hover:bg-teal/90 inline-flex cursor-pointer list-none items-center rounded-md px-3 py-2 text-sm font-semibold">
              Publicar programa
            </summary>
            <ActionForm
              action={publishCurriculumProposalAction}
              submitLabel={`Confirmar y publicar versión ${publication.nextVersionNumber}`}
              pendingLabel="Publicando…"
              className="mt-2 space-y-2"
            >
              <input type="hidden" name="proposalId" value={proposal.id} />
              <Input name="changelog" placeholder="Nota de la versión (opcional, queda en el historial)" className="bg-card h-8" />
              <label className="flex items-center gap-2">
                <input type="checkbox" name="confirm" required /> Revisé el borrador y quiero publicarlo como programa activo
                de capacitación.
              </label>
            </ActionForm>
          </details>
        </Panel>
      ) : null}

      <Panel className="mb-5 text-sm">
        <p className="text-muted-foreground text-xs">
          Vista de revisión: mirar el borrador no modifica el programa; solo «Publicar programa» lo activa. Los objetivos solo pueden apoyarse en
          fichas aprobadas; los que no tienen ficha vinculada figuran como vacíos.
        </p>
        {detail.sequenceNotes && (
          <div className="mt-3">
            <strong>Notas de secuencia</strong>
            <p className="text-muted-foreground mt-1 whitespace-pre-wrap">{detail.sequenceNotes}</p>
          </div>
        )}
      </Panel>

      {gaps.length > 0 && (
        <Panel className="border-warning/30 mb-5">
          <PanelTitle>Vacíos de contenido ({gaps.length})</PanelTitle>
          <ul className="text-muted-foreground list-inside list-disc text-sm">
            {gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </Panel>
      )}

      {phases.length === 0 ? (
        <Panel className="text-muted-foreground text-sm">Este borrador no tiene objetivos.</Panel>
      ) : (
        <div className="space-y-5">
          {phases.map((ph) => (
            <Panel key={ph.code}>
              <PanelTitle>
                {ph.title} <span className="text-muted-foreground text-xs font-normal">· {ph.objectives.length} objetivos</span>
              </PanelTitle>
              <ul className="space-y-4 text-sm">
                {ph.objectives.map((o) => (
                  <li key={`${ph.code}-${o.code}`} className="rounded-xl border p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong>{o.code}</strong>
                      <span className="font-medium">{o.title}</span>
                      <Pill tone="muted">{DIFFICULTY[o.difficulty] ?? o.difficulty}</Pill>
                      {o.competencyKey && <Pill tone="info">{o.competencyKey}</Pill>}
                      <Pill tone={o.cards.length > 0 ? "success" : "danger"}>
                        {o.cards.length > 0 ? `${o.cards.length} fichas` : "sin respaldo"}
                      </Pill>
                    </div>
                    {o.description && <p className="text-muted-foreground mt-1">{o.description}</p>}
                    {(o.prerequisiteCodes?.length ?? 0) > 0 && (
                      <p className="mt-1 text-xs">Prerrequisitos: {o.prerequisiteCodes.join(", ")}</p>
                    )}
                    {o.cards.length > 0 && (
                      <ul className="mt-2 space-y-0.5 text-xs">
                        {o.cards.map((c) => (
                          <li key={c.cardId}>
                            <Link href={routes.card(c.cardId)} className="text-teal underline">
                              {c.title}
                            </Link>
                            {c.status && c.status !== "approved" && (
                              <span className="text-warning"> · estado actual: {c.status}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {(o.suggestedExercises?.length ?? 0) > 0 && (
                      <div className="mt-2 text-xs">
                        <span className="font-medium">Ejercicios sugeridos:</span>
                        <ul className="text-muted-foreground list-inside list-disc">
                          {o.suggestedExercises.map((x) => (
                            <li key={x}>{x}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          ))}
        </div>
      )}
    </Page>
  );
}
