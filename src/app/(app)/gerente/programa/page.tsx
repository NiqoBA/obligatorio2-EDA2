import { getDb } from "@/db/client";
import { isPlanMode } from "@/modules/catalog/authoring";
import Link from "next/link";
import { BookOpen, GraduationCap } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { buttonVariants } from "@/components/ui/button";
import { formatDate } from "@/lib/labels";
import { routes } from "@/lib/routes";
import { Empty, Page, PageHeader, Panel, PanelTitle, Pill } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getPageScope } from "@/lib/scope";
import { can } from "@/modules/auth/permissions";
import { listCurriculumProposals } from "@/modules/learning/curriculum-service";
import { getProgramDetail, listPrograms } from "@/modules/learning/program-service";
import { proposeCurriculumAction, publishProgramAction } from "./programa-actions";
import { assistantTaskHref } from "@/modules/assistant/contracts";

export default async function ManagerProgramPage() {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "learning:manage")) {
    return (
      <Page>
        <Empty icon={<GraduationCap className="size-5" />} title="Sin acceso" desc="Se requiere permiso de gestión de capacitación." />
      </Page>
    );
  }
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const planMode = await isPlanMode(getDb(), scope.current.productId);
  const [primary, proposals] = await Promise.all([
    listPrograms(actor, {
      productId: scope.current.productId,
      marketId: scope.current.marketId,
    }).then((programs) => (programs[0] ? getProgramDetail(actor, programs[0].id) : null)),
    listCurriculumProposals(actor, {
      productId: scope.current.productId,
      marketId: scope.current.marketId,
    }),
  ]);

  return (
    <Page>
      <PageHeader
        eyebrow={`${scope.current.productName} · ${scope.current.marketName}`}
        title="Programa de capacitación"
        desc={
          planMode
            ? "Este producto se gestiona por plan: revisalo, pedile cambios al Asistente y publicalo."
            : "Revisá fases, objetivos y propuestas de currículo generadas desde fichas aprobadas."
        }
        actions={
          planMode ? (
            <a href={assistantTaskHref("plan")} className={buttonVariants({ size: "sm" })} data-plan-link>
              Revisar el plan con el Asistente
            </a>
          ) : (
          <ActionForm
            action={proposeCurriculumAction}
            submitLabel="Generar propuesta desde fichas"
            pendingLabel="Analizando fichas…"
          >
            <input type="hidden" name="productId" value={scope.current.productId} />
            <input type="hidden" name="marketId" value={scope.current.marketId} />
            {primary ? <input type="hidden" name="programId" value={primary.program.id} /> : null}
          </ActionForm>
          )
        }
      />
      <Panel className="mb-5">
        <PanelTitle>Borradores de propuesta de currículo ({proposals.length})</PanelTitle>
        {proposals.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Todavía no hay propuestas. Usá «Generar propuesta desde fichas» (arriba a la derecha).
          </p>
        ) : (
          <ul className="space-y-2 text-sm">
            {proposals.map((p, i) => {
              const prop = p.proposal as { gaps?: string[]; objectives?: unknown[]; sequenceNotes?: string };
              return (
                <li
                  key={p.id}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 ${i === 0 ? "border-teal" : ""}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">Propuesta del {formatDate(p.createdAt)}</span>
                      <Pill tone={p.status === "accepted" ? "success" : "warning"}>
                        {p.status === "draft" ? "Borrador" : p.status === "accepted" ? "Publicado" : p.status}
                      </Pill>
                      {i === 0 && <Pill tone="info">Más reciente</Pill>}
                    </div>
                    <p className="text-muted-foreground mt-1 text-xs">
                      {(prop.objectives as unknown[] | undefined)?.length ?? 0} objetivos · {(prop.gaps ?? []).length} vacíos
                      {prop.sequenceNotes ? ` · ${prop.sequenceNotes.slice(0, 140)}${prop.sequenceNotes.length > 140 ? "…" : ""}` : ""}
                    </p>
                  </div>
                  <Link href={routes.curriculumProposal(p.id)} className={buttonVariants({ size: "sm" })}>
                    Abrir borrador
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
      {!primary ? (
        <Empty
          icon={<BookOpen className="size-5" />}
          title={`${scope.current.productName} todavía no tiene programa en ${scope.current.marketName}`}
          desc="El programa se arma desde fichas aprobadas: tocá «Generar propuesta desde fichas» (arriba). Sin fichas aprobadas, cargá material primero."
          action={
            can(actor, "documents:upload") ? (
              <a href={assistantTaskHref("material", { producto: scope.current.productId, mercado: scope.current.marketId })} className={buttonVariants({ size: "sm", variant: "outline" })}>
                Cargar material
              </a>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-5">
          <Panel className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-semibold">{primary.program.title}</div>
              <p className="text-muted-foreground text-sm">{primary.program.description}</p>
            </div>
            <div className="flex items-center gap-2">
              <Pill tone={primary.program.status === "published" ? "success" : "warning"}>
                {primary.program.status}
              </Pill>
              {primary.versions[0] && primary.versions[0].status !== "published" && can(actor, "learning:publish") ? (
                <ActionForm action={publishProgramAction} submitLabel="Publicar versión" pendingLabel="Publicando…">
                  <input type="hidden" name="programId" value={primary.program.id} />
                  <input type="hidden" name="versionId" value={primary.versions[0].id} />
                </ActionForm>
              ) : null}
            </div>
          </Panel>
          {primary.gaps.length > 0 && (
            <Panel className="border-warning/30">
              <PanelTitle>Vacíos de contenido</PanelTitle>
              <ul className="text-muted-foreground list-inside list-disc text-sm">
                {primary.gaps.map((g) => (
                  <li key={g.id}>
                    {g.code} · {g.title} — sin ficha vinculada
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            {primary.phases.map((ph) => (
              <Panel key={ph.id}>
                <PanelTitle>
                  Fase {ph.orderIndex}: {ph.title}{" "}
                  {ph.isTemplate ? <Pill>plantilla</Pill> : null}
                </PanelTitle>
                <ul className="space-y-2 text-sm">
                  {ph.objectives.length === 0 ? (
                    <li className="text-muted-foreground text-xs">Sin objetivos (completar con fichas o propuesta).</li>
                  ) : (
                    ph.objectives.map((o) => (
                      <li key={o.id} className="flex items-start justify-between gap-2">
                        <span>
                          <strong>{o.code}</strong> {o.title}
                        </span>
                        <Pill tone={o.contentBacked ? "success" : "muted"}>
                          {o.contentBacked ? `${o.cardLinks} fichas` : "sin respaldo"}
                        </Pill>
                      </li>
                    ))
                  )}
                </ul>
              </Panel>
            ))}
          </div>
          <Panel>
            <PanelTitle>Progreso individual (vista rápida)</PanelTitle>
            <p className="text-muted-foreground text-sm">
              Consultá representantes en{" "}
              <Link href="/gerente/representantes" className="text-teal underline">
                Representantes
              </Link>
              . La evidencia de aprendizaje queda en sesiones y competency_evidence.
            </p>
          </Panel>
        </div>
      )}
    </Page>
  );
}
