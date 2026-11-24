"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { type ActionState, runAction } from "@/lib/action-result";
import { clientIp, requireActor } from "@/lib/auth/current";
import { DomainError } from "@/lib/errors";
import { getPageScope } from "@/lib/scope";
import {
  archiveScenario,
  createNewDraftVersion,
  publishScenarioVersion,
  updateDraftVersion,
  updateDraftVersionSchema,
} from "@/modules/roleplay/scenario-service";
import {
  finishRoleplaySession,
  pauseForHint,
  pauseRoleplaySession,
  resumeAfterHint,
  resumeRoleplaySession,
  sayInRoleplay,
  startRoleplaySession,
} from "@/modules/roleplay/session-service";

import { updateScenarioVoiceConfig } from "@/modules/roleplay/voice-service";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const bool = (fd: FormData, k: string) => fd.get(k) === "true" || fd.get(k) === "on" || fd.get(k) === "1";
const lines = (fd: FormData, k: string) =>
  str(fd, k)
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

function parsePublic(fd: FormData) {
  return {
    specialty: str(fd, "specialty"),
    physicianDisplayName: str(fd, "physicianDisplayName"),
    physicianInitials: str(fd, "physicianInitials"),
    personalitySummary: str(fd, "personalitySummary"),
    consultationContext: str(fd, "consultationContext"),
    priorProductKnowledge: str(fd, "priorProductKnowledge"),
    initialAttitude: str(fd, "initialAttitude") as
      | "receptive"
      | "neutral"
      | "skeptical"
      | "resistant"
      | "hostile",
    explicitNeeds: lines(fd, "explicitNeeds"),
    visitObjective: str(fd, "visitObjective"),
    estimatedMinutes: Number(str(fd, "estimatedMinutes") || "15"),
    barriersVisible: lines(fd, "barriersVisible"),
  };
}

function parseHidden(fd: FormData) {
  return {
    personalityInternal: str(fd, "personalityInternal"),
    hiddenNeeds: lines(fd, "hiddenNeeds"),
    hiddenObjections: lines(fd, "hiddenObjections"),
    adoptionBarriers: lines(fd, "adoptionBarriers"),
    knowledgeLimits: lines(fd, "knowledgeLimits"),
    acceptableOutcomes: lines(fd, "acceptableOutcomes"),
    systemGuardrails: lines(fd, "systemGuardrails"),
  };
}

// Creating a scenario is an Asistente task («Crear escenario»): there is no form action for it.

export async function updateScenarioDraftAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const scenarioId = str(fd, "scenarioId");
    const versionId = str(fd, "versionId");
    const patch = updateDraftVersionSchema.parse({
      title: str(fd, "title") || undefined,
      description: str(fd, "description") || null,
      mode: (str(fd, "mode") || undefined) as "practice" | "evaluated" | undefined,
      difficulty: (str(fd, "difficulty") || undefined) as "basic" | "intermediate" | "advanced" | undefined,
      publicConfig: parsePublic(fd),
      hiddenConfig: parseHidden(fd),
      approvedCardIds: str(fd, "approvedCardIds")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    });
    await updateDraftVersion(actor, scenarioId, versionId, patch, { ipAddress: await clientIp() });
    revalidatePath(`/gerente/escenarios/${scenarioId}`);
    return "Borrador actualizado.";
  });
}

export async function publishScenarioAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await publishScenarioVersion(actor, str(fd, "scenarioId"), str(fd, "versionId"), {
      ipAddress: await clientIp(),
    });
    revalidatePath("/gerente/escenarios");
    revalidatePath("/roleplays");
    return "Escenario publicado. Los nuevos intentos usarán esta versión.";
  });
}

export async function forkScenarioVersionAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const scenarioId = str(fd, "scenarioId");
    await createNewDraftVersion(actor, scenarioId, str(fd, "fromVersionId") || undefined, {
      ipAddress: await clientIp(),
    });
    revalidatePath(`/gerente/escenarios/${scenarioId}`);
    return "Nueva versión borrador creada.";
  });
}

export async function updateScenarioVoiceAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const scenarioId = str(fd, "scenarioId");
    const config = await updateScenarioVoiceConfig(
      actor,
      scenarioId,
      { enabled: bool(fd, "enabled"), voice: str(fd, "voice") || "marin" },
      { ipAddress: await clientIp() },
    );
    revalidatePath(`/gerente/escenarios/${scenarioId}`);
    revalidatePath("/roleplays");
    return config.enabled ? `Práctica por voz activada (voz ${config.voice}).` : "Práctica por voz desactivada.";
  });
}

export async function archiveScenarioAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await archiveScenario(actor, str(fd, "scenarioId"), { ipAddress: await clientIp() });
    revalidatePath("/gerente/escenarios");
    revalidatePath("/roleplays");
    return "Escenario archivado.";
  });
}

export async function startRoleplayAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    // Visit market = the product × market the representative has selected (validated server-side).
    const scope = await getPageScope(actor);
    if (!scope) throw new DomainError("VALIDATION", "Elegí un producto y mercado antes de iniciar la práctica.");
    const session = await startRoleplaySession(
      actor,
      {
        scenarioId: str(fd, "scenarioId"),
        marketId: scope.current.marketId,
        isDemo: bool(fd, "isDemo"),
        mode: str(fd, "mode") === "new" ? "new" : "resume",
      },
      { ipAddress: await clientIp() },
    );
    revalidatePath("/roleplays");
    redirect(`/roleplays/${session.id}`);
  });
}

export async function sayRoleplayAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const sessionId = str(fd, "sessionId");
    await sayInRoleplay(actor, sessionId, { text: str(fd, "text") }, { ipAddress: await clientIp() });
    revalidatePath(`/roleplays/${sessionId}`);
  });
}

export async function finishRoleplayAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const sessionId = str(fd, "sessionId");
    await finishRoleplaySession(actor, sessionId, { ipAddress: await clientIp() });
    revalidatePath(`/roleplays/${sessionId}`);
    revalidatePath("/progreso");
    revalidatePath("/gerente/evaluaciones");
    return "Visita finalizada. Evaluación disponible.";
  });
}

export async function pauseRoleplayAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const sessionId = str(fd, "sessionId");
    await pauseRoleplaySession(actor, sessionId);
    revalidatePath(`/roleplays/${sessionId}`);
    return "Sesión pausada. Podés retomarla más tarde.";
  });
}

export async function resumeRoleplayAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const sessionId = str(fd, "sessionId");
    await resumeRoleplaySession(actor, sessionId);
    revalidatePath(`/roleplays/${sessionId}`);
  });
}

export async function hintPauseAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const sessionId = str(fd, "sessionId");
    await pauseForHint(actor, sessionId, str(fd, "hint") || "Revisá el objetivo de la visita y las necesidades explícitas.");
    revalidatePath(`/roleplays/${sessionId}`);
    return "Pista (pausa explícita). El cliente no dijo esto.";
  });
}

export async function hintResumeAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const sessionId = str(fd, "sessionId");
    await resumeAfterHint(actor, sessionId);
    revalidatePath(`/roleplays/${sessionId}`);
  });
}
