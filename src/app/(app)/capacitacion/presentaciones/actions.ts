"use server";

import { revalidatePath } from "next/cache";
import { requireActor } from "@/lib/auth/current";
import { isDemoSessionPreferred } from "@/lib/demo-session";
import { errorMessage, isDomainError } from "@/lib/errors";
import { getPageScope } from "@/lib/scope";
import { getTrainingChat, listTrainingChats, type TrainingChatSummary } from "@/modules/learning/coach-service";
import { savePresentationPosition, setCardStudied } from "@/modules/learning/study-service";

/** Scope, plan and demo mode always come from the server (cookies + permissions), never the client. */
async function serverScope() {
  const actor = await requireActor();
  const scope = await getPageScope(actor);
  if (!scope) throw new Error("Sin producto ni mercado asignado");
  return {
    actor,
    scope: { productId: scope.current.productId, marketId: scope.current.marketId, isDemo: await isDemoSessionPreferred() },
  };
}

export async function savePresentationPositionAction(input: {
  presentationKey: string;
  slideKey: string;
  objectiveId?: string | null;
  cardId?: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const { actor, scope } = await serverScope();
    await savePresentationPosition(actor, scope, input);
    return { ok: true };
  } catch (e) {
    if (!isDomainError(e)) console.error("[presentation position]", errorMessage(e));
    return { ok: false, error: isDomainError(e) ? e.message : "No se pudo guardar la posición" };
  }
}

/** «Marcar como estudiada» from the last slide of a card: same rule as the reader (reading ≠ mastery). */
export async function markPresentationCardAction(
  objectiveId: string,
  cardId: string,
  studied: boolean,
): Promise<{ ok: boolean; studied?: boolean; error?: string }> {
  try {
    const { actor, scope } = await serverScope();
    const r = await setCardStudied(actor, scope, objectiveId, cardId, studied);
    revalidatePath("/capacitacion");
    revalidatePath(`/capacitacion/objetivos/${objectiveId}`);
    return { ok: true, studied: r.studied };
  } catch (e) {
    if (!isDomainError(e)) console.error("[presentation studied]", errorMessage(e));
    return { ok: false, error: isDomainError(e) ? e.message : "No se pudo guardar" };
  }
}

/**
 * Coach beside the presentation: earlier training chats of this product × market (titles only),
 * loaded when the user opens «Conversaciones anteriores». A new chat is created by its first
 * question (POST /api/coach/sessions/:id/messages with `newTraining`), never by opening the panel.
 */
export async function listPresentationCoachChatsAction(): Promise<{ ok: true; chats: TrainingChatSummary[] } | { ok: false; error: string }> {
  try {
    const { actor, scope } = await serverScope();
    return { ok: true, chats: await listTrainingChats(actor, scope) };
  } catch (e) {
    if (!isDomainError(e)) console.error("[presentation coach list]", errorMessage(e));
    return { ok: false, error: isDomainError(e) ? e.message : "No se pudieron cargar las conversaciones" };
  }
}

/** One earlier training chat, loaded only when the user chooses it. */
export async function openPresentationCoachChatAction(
  sessionId: string,
): Promise<{ ok: true; session: Awaited<ReturnType<typeof getTrainingChat>> } | { ok: false; error: string }> {
  try {
    const { actor, scope } = await serverScope();
    return { ok: true, session: await getTrainingChat(actor, String(sessionId), scope) };
  } catch (e) {
    if (!isDomainError(e)) console.error("[presentation coach open]", errorMessage(e));
    return { ok: false, error: isDomainError(e) ? e.message : "No se pudo abrir la conversación" };
  }
}
