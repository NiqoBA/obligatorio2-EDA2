import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { EditScenarioDraftForm } from "@/components/roleplay/scenario-form";
import { Page, PageHeader, Panel, PanelTitle, Pill } from "@/components/kit";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import {
  archiveScenarioAction,
  forkScenarioVersionAction,
  publishScenarioAction,
  startRoleplayAction,
  updateScenarioVoiceAction,
} from "@/app/(app)/roleplay-actions";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { DomainError } from "@/lib/errors";
import { can } from "@/modules/auth/permissions";
import { getScenarioForManager } from "@/modules/roleplay/scenario-service";
import { voiceOffer } from "@/modules/roleplay/session-service";
import { VOICE_OPTIONS } from "@/modules/roleplay/voice/instructions";
import { alignRecordScope } from "@/lib/scope";

export default async function EscenarioDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "roleplay:manage")) notFound();
  const { id } = await params;
  let detail;
  try {
    detail = await getScenarioForManager(actor, id);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }

  const { scenario, versions } = detail;
  await alignRecordScope(actor, scenario);
  const draft = versions.find((v) => v.status === "draft") ?? versions[0]!;
  const published = versions.find((v) => v.id === scenario.publishedVersionId);

  return (
    <Page>
      <PageHeader
        eyebrow={scenario.slug}
        title={scenario.title}
        desc={scenario.description ?? "Sin descripción"}
        actions={
          <div className="flex flex-wrap gap-2">
            <Pill tone={scenario.status === "published" ? "success" : "warning"}>{scenario.status}</Pill>
          </div>
        }
      />

      <Link href="/gerente/escenarios" className="text-muted-foreground hover:text-foreground mb-3 inline-flex items-center gap-1.5 text-sm">
        <ArrowLeft className="size-4" aria-hidden /> Escenarios
      </Link>
      <div className="mb-5 flex flex-wrap items-start gap-2">
        {draft.status === "draft" && can(actor, "roleplay:publish") && (
          <ActionForm action={publishScenarioAction} submitLabel="Publicar esta versión" pendingLabel="Publicando…">
            <input type="hidden" name="scenarioId" value={scenario.id} />
            <input type="hidden" name="versionId" value={draft.id} />
          </ActionForm>
        )}
        <ActionForm action={forkScenarioVersionAction} submitLabel="Nueva versión borrador" pendingLabel="Creando…">
          <input type="hidden" name="scenarioId" value={scenario.id} />
          <input type="hidden" name="fromVersionId" value={(published ?? draft).id} />
        </ActionForm>
        {published && scenario.status !== "archived" ? (
          // Same flow as a representative, in demo mode: the attempt never counts in team metrics.
          <ActionForm action={startRoleplayAction} submitLabel="Probar como representante" pendingLabel="Preparando la visita…" variant="outline">
            <input type="hidden" name="scenarioId" value={scenario.id} />
            <input type="hidden" name="isDemo" value="true" />
            <input type="hidden" name="mode" value="new" />
          </ActionForm>
        ) : (
          <p className="text-muted-foreground self-center text-xs">Publicá una versión para probarla como representante.</p>
        )}
        <ActionForm
          action={archiveScenarioAction}
          submitLabel="Archivar"
          pendingLabel="Archivando…"
          variant="destructive"
        >
          <input type="hidden" name="scenarioId" value={scenario.id} />
        </ActionForm>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
        {draft.status === "draft" ? (
          <EditScenarioDraftForm
            scenarioId={scenario.id}
            versionId={draft.id}
            title={scenario.title}
            description={scenario.description}
            mode={draft.mode}
            difficulty={draft.difficulty}
            publicConfig={draft.publicConfig}
            hiddenConfig={draft.hiddenConfig}
            approvedCardIds={draft.approvedCardIds ?? []}
          />
        ) : (
          <Panel>
            <PanelTitle>Versión publicada (inmutable para nuevos intentos)</PanelTitle>
            <p className="text-muted-foreground text-sm">
              Creá una nueva versión borrador para editar. Los intentos en curso conservan la versión con la que
              empezaron.
            </p>
            <pre className="bg-muted mt-3 max-h-96 overflow-auto rounded-xl p-3 text-[11px]">
              {JSON.stringify({ public: draft.publicConfig, rubric: draft.rubric }, null, 2)}
            </pre>
          </Panel>
        )}

        <aside className="space-y-5">
        <Panel>
          <PanelTitle>Práctica por voz</PanelTitle>
          {(() => {
            const mode = (published ?? draft).mode;
            const offer = voiceOffer(scenario.voiceConfig ?? null, mode);
            return (
              <ActionForm action={updateScenarioVoiceAction} submitLabel="Guardar voz" pendingLabel="Guardando…" className="space-y-3">
                <input type="hidden" name="scenarioId" value={scenario.id} />
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="enabled" defaultChecked={!!scenario.voiceConfig?.enabled} disabled={mode !== "practice"} />
                  Ofrecer «Practicar por voz»
                </label>
                <label className="block text-sm">
                  <span className="text-muted-foreground mb-1 block text-xs">Voz del cliente</span>
                  <select name="voice" defaultValue={scenario.voiceConfig?.voice ?? "marin"} className="border-input bg-background w-full rounded-lg border px-2 py-1.5 text-sm">
                    {VOICE_OPTIONS.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="text-muted-foreground text-xs">
                  {mode !== "practice"
                    ? "Solo disponible en escenarios de práctica."
                    : offer.enabled && !offer.available
                      ? "Activada para el escenario, pero este entorno todavía no habilita la voz (ROLEPLAY_VOICE_ENABLED)."
                      : "El representante elige chat o voz al empezar. No se guarda audio, solo la transcripción."}
                </p>
              </ActionForm>
            );
          })()}
        </Panel>
        <Panel>
          <PanelTitle>Historial de versiones</PanelTitle>
          <ul className="space-y-2 text-sm">
            {versions.map((v) => (
              <li key={v.id} className="rounded-xl border px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">v{v.versionNumber}</span>
                  <Pill tone={v.status === "published" ? "success" : v.status === "archived" ? "muted" : "warning"}>
                    {v.status}
                  </Pill>
                </div>
                <p className="text-muted-foreground mt-1 text-xs">{v.changelog}</p>
              </li>
            ))}
          </ul>
        </Panel>
        </aside>
      </div>
    </Page>
  );
}
