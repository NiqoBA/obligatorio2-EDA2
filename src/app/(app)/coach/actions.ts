"use server";

import { revalidatePath } from "next/cache";
import { type ActionState, runAction } from "@/lib/action-result";
import { clientIp, requireActor } from "@/lib/auth/current";
import { deleteConsultChat } from "@/modules/learning/coach-consult";

/** Deletes one of the user's own «Coach» conversations (permanent; confirmed in the UI). */
export async function deleteConsultChatAction(chatId: string): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await deleteConsultChat(actor, String(chatId), { ipAddress: await clientIp() });
    revalidatePath("/coach");
    return "Conversación eliminada.";
  });
}
