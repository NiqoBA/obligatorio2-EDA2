import { notFound } from "next/navigation";
import { startRoleplayAction } from "@/app/(app)/roleplay-actions";
import { ActionForm } from "@/components/action-form";
import { Page, PageHeader } from "@/components/kit";
import { RoleplayWorkspace } from "@/components/roleplay/roleplay-client";
import { RoleplayReport } from "@/components/roleplay/roleplay-report";
import { VoiceReport } from "@/components/roleplay/voice-report";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { DomainError } from "@/lib/errors";
import { presentRoleplayReport } from "@/modules/roleplay/report-presenter";
import { getSessionDetail } from "@/modules/roleplay/session-service";
import { buildTimeline, voiceMetrics } from "@/modules/roleplay/voice/report";
import { alignRecordScope } from "@/lib/scope";

export default async function RoleplaySessionPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireActorOrRedirect();
  const { id } = await params;
  let session;
  try {
    session = await getSessionDetail(actor, id);
  } catch (e) {
    if (e instanceof DomainError && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) notFound();
    throw e;
  }

  await alignRecordScope(actor, session);
  const pub = session.scenario.public;
  const showReport = session.status === "completed" && session.evaluation != null;

  if (!showReport) {
    return (
      <Page>
        <PageHeader eyebrow="Visita simulada" title={pub.physicianDisplayName} desc={pub.visitObjective} />
        <RoleplayWorkspace session={session} />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        eyebrow="Visita simulada · finalizada"
        title="Resultado de tu visita"
        desc={pub.visitObjective}
        actions={
          session.scenario.scenarioId && session.isOwn ? (
            <ActionForm action={startRoleplayAction} submitLabel="Practicar nuevamente" pendingLabel="Preparando la visita…" className="space-y-2">
              <input type="hidden" name="scenarioId" value={session.scenario.scenarioId} />
              <input type="hidden" name="isDemo" value={session.isDemo ? "true" : "false"} />
              <input type="hidden" name="mode" value="new" />
            </ActionForm>
          ) : null
        }
      />
      <RoleplayReport
        view={presentRoleplayReport(session.evaluation!)}
        meta={{
          scenarioTitle: session.scenario.title,
          physicianName: pub.physicianDisplayName,
          specialty: pub.specialty,
          date: session.endedAt ?? session.startedAt,
          mode: session.mode,
          isDemo: session.isDemo,
        }}
      />
      {session.messages.some((m) => m.modality === "voice") && (
        <VoiceReport
          timeline={buildTimeline(session.messages, session.evaluation!.dimensionScores)}
          metrics={voiceMetrics(session.messages)}
          communication={session.evaluation!.communication}
          physicianInitials={pub.physicianInitials}
        />
      )}
      <section aria-labelledby="conversacion" className="mt-8">
        <h2 id="conversacion" className="mb-3 text-base font-semibold">
          Conversación completa
        </h2>
        <RoleplayWorkspace session={session} />
      </section>
    </Page>
  );
}
