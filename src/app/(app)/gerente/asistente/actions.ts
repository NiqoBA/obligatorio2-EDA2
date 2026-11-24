"use server";

import type { AudienceChoice } from "@/modules/assistant/contracts";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { clientIp, requireActor } from "@/lib/auth/current";
import { errorMessage, isDomainError } from "@/lib/errors";
import type { ArtifactView, AssistantMessageDto } from "@/modules/assistant/contracts";
import { getPageScope } from "@/lib/scope";
import {
  confirmPlanChangeFromCard,
  createImportFromTask,
  createProductFromTask,
  discardPlanChangeFromCard,
  getPlanCard,
  openPlanFromTask,
  publishPlanFromCard,
  markImportFile,
  prepareImportBatch,
  retryFailedImportItems,
  saveScenarioDraft,
  startImportFromAssistant,
  updateImportParams,
  updateScenarioProposal,
} from "@/modules/assistant/service";

/** Card actions return the artifact view (or a recoverable error with the domain details). */
export type CardActionResult =
  | { ok: true; artifact: ArtifactView }
  | { ok: false; error: string; code?: string; details?: Record<string, unknown> };

async function run(fn: () => Promise<ArtifactView>): Promise<CardActionResult> {
  try {
    return { ok: true, artifact: await fn() };
  } catch (e) {
    if (isDomainError(e)) return { ok: false, error: e.message, code: e.code, details: e.details };
    if (e instanceof ZodError) return { ok: false, error: "Hay campos con un formato inválido.", code: "VALIDATION" };
    console.error("[assistant action]", errorMessage(e));
    return { ok: false, error: "Ocurrió un error inesperado. Reintentá." };
  }
}

export async function updateScenarioProposalAction(artifactId: string, proposal: unknown, revision: number) {
  return run(async () => updateScenarioProposal(await requireActor(), artifactId, proposal, revision));
}

export async function saveScenarioDraftAction(artifactId: string, audience?: AudienceChoice | null) {
  return run(async () => {
    const view = await saveScenarioDraft(await requireActor(), artifactId, { ipAddress: await clientIp() }, audience ?? null);
    revalidatePath("/gerente/escenarios");
    return view;
  });
}

export async function updateImportParamsAction(
  artifactId: string,
  params: { title?: string; confidentiality?: string | null; audience?: AudienceChoice | null },
) {
  return run(async () => updateImportParams(await requireActor(), artifactId, params));
}

export async function prepareImportBatchAction(artifactId: string) {
  return run(async () => prepareImportBatch(await requireActor(), artifactId, { ipAddress: await clientIp() }));
}

export async function markImportFileAction(artifactId: string, localId: string, action: "uploaded" | "removed") {
  return run(async () => markImportFile(await requireActor(), artifactId, localId, action === "removed" ? "removed" : "uploaded"));
}

export async function startImportAction(artifactId: string, confirmAiCost: boolean) {
  return run(async () => {
    const view = await startImportFromAssistant(await requireActor(), artifactId, { confirmAiCost }, { ipAddress: await clientIp() });
    revalidatePath("/gerente/conocimiento/importar");
    return view;
  });
}

export async function retryFailedImportAction(artifactId: string) {
  return run(async () => retryFailedImportItems(await requireActor(), artifactId, { ipAddress: await clientIp() }));
}

/** Result of a confirmed task: the conversation it was recorded in, its two messages and its card. */
export type TaskActionResult =
  | { ok: true; conversationId: string; title: string; messages: AssistantMessageDto[]; artifacts: ArtifactView[] }
  | { ok: false; error: string; code?: string };

async function runTask(
  fn: (scope: { productId: string; marketId: string } | null) => Promise<Omit<Extract<TaskActionResult, { ok: true }>, "ok">>,
  opts: { allowNoScope?: boolean } = {},
): Promise<TaskActionResult> {
  try {
    const actor = await requireActor();
    const scope = await getPageScope(actor);
    if (!scope && !opts.allowNoScope) return { ok: false, error: "No tenés productos ni mercados asignados." };
    return { ok: true, ...(await fn(scope ? { productId: scope.current.productId, marketId: scope.current.marketId } : null)) };
  } catch (e) {
    if (isDomainError(e)) return { ok: false, error: e.message, code: e.code };
    if (e instanceof ZodError) return { ok: false, error: e.issues.map((i) => i.message).join(" · "), code: "VALIDATION" };
    console.error("[assistant task]", errorMessage(e));
    return { ok: false, error: "Ocurrió un error inesperado. Reintentá." };
  }
}

/** «Agregar producto» confirmed in the task form. */
export async function createProductTaskAction(conversationId: string, input: unknown) {
  return runTask(async (scope) => {
    const r = await createProductFromTask(await requireActor(), String(conversationId), scope, input, { ipAddress: await clientIp() });
    revalidatePath("/", "layout");
    return r;
  }, { allowNoScope: true });
}

/** «Cargar material» / «Generar fichas» confirmed in the task form (creates the batch, not the processing). */
export async function createImportTaskAction(conversationId: string, input: unknown) {
  return runTask(async (scope) => {
    const r = await createImportFromTask(await requireActor(), String(conversationId), scope!, input, { ipAddress: await clientIp() });
    revalidatePath("/gerente/conocimiento/importar");
    return r;
  });
}

/** «Plan de capacitación»: opens the plan card (draft or published) in a conversation. */
export async function openPlanTaskAction(conversationId: string, clientMessageId: string) {
  return runTask(async (scope) => openPlanFromTask(await requireActor(), String(conversationId), scope!, { clientMessageId: String(clientMessageId) }));
}

/** «Esto también cambia» confirmed: applies the data change to the cards the manager kept. */
export async function confirmPlanChangeAction(artifactId: string, changeId: string, cardIds: string[]) {
  return run(async () => confirmPlanChangeFromCard(await requireActor(), artifactId, changeId, cardIds.map(String)));
}

export async function discardPlanChangeAction(artifactId: string, changeId: string) {
  return run(async () => discardPlanChangeFromCard(await requireActor(), artifactId, changeId));
}

/** Fresh plan card (after a background change, e.g. a new integration). */
export async function refreshPlanCardAction(artifactId: string) {
  return run(async () => getPlanCard(await requireActor(), artifactId));
}

/** «Publicar plan»: publishing approves the knowledge the plan uses. */
export async function publishPlanAction(artifactId: string, expiresAt: string | null) {
  return run(async () => {
    const r = await publishPlanFromCard(await requireActor(), artifactId, { expiresAt }, { ipAddress: await clientIp() });
    revalidatePath("/", "layout");
    return r;
  });
}
