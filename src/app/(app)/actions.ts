"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { type ActionState, runAction } from "@/lib/action-result";
import { clientIp, requireActor } from "@/lib/auth/current";
import {
  approveVersion,
  archiveCard,
  authorizeCommercial,
  editCard,
  invalidateVersion,
  rejectVersion,
  requeueMissingIndexes,
  revalidateVersion,
  submitForReview,
  updateValidityPolicy,
} from "@/modules/cards/service";
import { reprocessVersion } from "@/modules/documents/service";
import { kickJobs } from "@/modules/processing/runner";
import { markReferenceVerified } from "@/modules/references/service";

const str = (fd: FormData, key: string) => String(fd.get(key) ?? "");
const lines = (fd: FormData, key: string) =>
  str(fd, key)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

export async function reprocessAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await reprocessVersion(actor, str(fd, "versionId"), { ipAddress: await clientIp() });
    after(() => kickJobs());
    revalidatePath(`/documents/${str(fd, "documentId")}`);
    return "Reprocesamiento en cola.";
  });
}

export async function approveAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await approveVersion(
      actor,
      str(fd, "versionId"),
      {
        usageClassification: str(fd, "usageClassification") as never,
        contentType: str(fd, "contentType") as never,
        expiresAt: str(fd, "expiresAt") || undefined,
        notes: str(fd, "notes") || undefined,
      },
      { ipAddress: await clientIp() },
    );
    after(() => kickJobs());
    revalidatePath(`/cards/${str(fd, "cardId")}`);
    return "Aprobación científica registrada: versión publicada. La indexación semántica comenzó en segundo plano.";
  });
}

export async function authorizeCommercialAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await authorizeCommercial(
      actor,
      str(fd, "versionId"),
      { notes: str(fd, "notes") || undefined, confirm: (fd.get("confirm") === "on") as true },
      { ipAddress: await clientIp() },
    );
    revalidatePath(`/cards/${str(fd, "cardId")}`);
    return "Autorización comercial registrada.";
  });
}

export async function revalidateAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const { expiresAt } = await revalidateVersion(
      actor,
      str(fd, "versionId"),
      { expiresAt: str(fd, "expiresAt") || undefined, notes: str(fd, "notes") || undefined },
      { ipAddress: await clientIp() },
    );
    revalidatePath(`/cards/${str(fd, "cardId")}`);
    return `Revalidada. Vigente hasta ${expiresAt.toISOString().slice(0, 10)}.`;
  });
}

export async function invalidateAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await invalidateVersion(actor, str(fd, "versionId"), str(fd, "reason"), { ipAddress: await clientIp() });
    revalidatePath(`/cards/${str(fd, "cardId")}`);
    return "Versión invalidada: ya no forma parte del conocimiento oficial.";
  });
}

export async function updatePolicyAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const explicit = fd.get("requiresExplicitExpiry") === "on";
    await updateValidityPolicy(
      actor,
      {
        contentType: str(fd, "contentType") as never,
        requiresExplicitExpiry: explicit,
        validityMonths: explicit || !str(fd, "validityMonths") ? null : Number(str(fd, "validityMonths")),
      },
      { ipAddress: await clientIp() },
    );
    revalidatePath("/admin/policies");
    return "Política actualizada. Aplica a las próximas aprobaciones y revalidaciones.";
  });
}

export async function rejectAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await rejectVersion(actor, str(fd, "versionId"), str(fd, "notes"), { ipAddress: await clientIp() });
    revalidatePath(`/cards/${str(fd, "cardId")}`);
    return "Versión rechazada.";
  });
}

export async function submitAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await submitForReview(actor, str(fd, "versionId"), { ipAddress: await clientIp() });
    revalidatePath(`/cards/${str(fd, "cardId")}`);
    return "Enviada a revisión.";
  });
}

export async function archiveAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await archiveCard(actor, str(fd, "cardId"), str(fd, "notes"), { ipAddress: await clientIp() });
    revalidatePath(`/cards/${str(fd, "cardId")}`);
    return "Ficha archivada y retirada del conocimiento oficial.";
  });
}

export async function editCardAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const cardId = str(fd, "cardId");
  const state = await runAction(async () => {
    const actor = await requireActor();
    await editCard(
      actor,
      cardId,
      {
        baseVersionId: str(fd, "baseVersionId"),
        title: str(fd, "title"),
        categoryId: str(fd, "categoryId") || null,
        mainConcept: str(fd, "mainConcept"),
        introExplanation: str(fd, "introExplanation"),
        advancedExplanation: str(fd, "advancedExplanation"),
        keyPoints: lines(fd, "keyPoints"),
        learningObjectives: lines(fd, "learningObjectives"),
        prerequisites: lines(fd, "prerequisites"),
        limitations: lines(fd, "limitations"),
        difficulty: str(fd, "difficulty") as never,
        contentType: (str(fd, "contentType") || null) as never,
        changeSummary: str(fd, "changeSummary"),
        submitForReview: str(fd, "intent") !== "draft",
      },
      { ipAddress: await clientIp() },
    );
  });
  if (state.error) return state;
  redirect(`/cards/${cardId}`);
}

export async function verifyReferenceAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await markReferenceVerified(actor, str(fd, "referenceId"), { ipAddress: await clientIp() });
    revalidatePath("/references");
    return "Referencia marcada como verificada.";
  });
}

export async function requeueIndexesAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const { queued } = await requeueMissingIndexes(actor, str(fd, "marketId"));
    after(() => kickJobs());
    revalidatePath("/search");
    return queued === 0 ? "Todas las fichas publicadas ya están indexadas." : `${queued} ficha(s) en cola de indexación.`;
  });
}
