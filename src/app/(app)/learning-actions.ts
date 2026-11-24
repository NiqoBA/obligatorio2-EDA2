"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { type ActionState, runAction } from "@/lib/action-result";
import { clientIp, requireActor } from "@/lib/auth/current";
import { DEMO_SESSION_COOKIE } from "@/lib/demo-session";
import {
  answerDiagnosticItem,
  finishDiagnostic,
  startOrResumeDiagnostic,
} from "@/modules/assessment/diagnostic-service";
import { endCoachSession, replyInSession, startCoachSession } from "@/modules/learning/coach-service";
import { createLearningPlan } from "@/modules/learning/plan-service";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const bool = (fd: FormData, k: string) => fd.get(k) === "true" || fd.get(k) === "on" || fd.get(k) === "1";

const cookieOpts = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
};

export async function setDemoSessionAction(formData: FormData): Promise<void> {
  await requireActor();
  const enable = bool(formData, "enable");
  const jar = await cookies();
  if (enable) jar.set(DEMO_SESSION_COOKIE, "1", cookieOpts);
  else jar.delete(DEMO_SESSION_COOKIE);
  const next = str(formData, "next") || "/diagnostico";
  redirect(next);
}

export async function startDiagnosticAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await startOrResumeDiagnostic(
      actor,
      { productId: str(fd, "productId"), marketId: str(fd, "marketId"), isDemo: bool(fd, "isDemo") },
      { ipAddress: await clientIp() },
    );
    revalidatePath("/diagnostico");
    redirect("/diagnostico");
  });
}

export async function answerDiagnosticAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const selected = str(fd, "selectedOptionIds")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    await answerDiagnosticItem(actor, str(fd, "attemptId"), {
      itemId: str(fd, "itemId"),
      selectedOptionIds: selected,
      freeText: str(fd, "freeText") || undefined,
      skip: bool(fd, "skip"),
    });
    revalidatePath("/diagnostico");
  });
}

export async function finishDiagnosticAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await finishDiagnostic(actor, str(fd, "attemptId"), { ipAddress: await clientIp() });
    revalidatePath("/diagnostico");
    revalidatePath("/progreso");
    return "Diagnóstico finalizado.";
  });
}

export async function createPlanAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await createLearningPlan(
      actor,
      {
        productId: str(fd, "productId"),
        marketId: str(fd, "marketId"),
        route: z.enum(["personalized", "from_scratch"]).parse(str(fd, "route")),
        diagnosticAttemptId: str(fd, "diagnosticAttemptId") || undefined,
        isDemo: bool(fd, "isDemo"),
      },
      { ipAddress: await clientIp() },
    );
    revalidatePath("/progreso");
    revalidatePath("/capacitacion");
    redirect("/capacitacion");
  });
}

export async function startCoachAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await startCoachSession(
      actor,
      { planId: str(fd, "planId"), isDemo: bool(fd, "isDemo") },
      { ipAddress: await clientIp() },
    );
    revalidatePath("/capacitacion");
    // Return to where the coach was opened from (full-screen coach keeps the study context).
    const back = str(fd, "returnTo");
    redirect(back.startsWith("/capacitacion") ? back : "/capacitacion/coach");
  });
}

export async function coachReplyAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await replyInSession(actor, str(fd, "sessionId"), { text: str(fd, "text") }, { ipAddress: await clientIp() });
    revalidatePath("/capacitacion");
  });
}

export async function endCoachAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await endCoachSession(actor, str(fd, "sessionId"), { ipAddress: await clientIp() });
    revalidatePath("/capacitacion");
    revalidatePath("/progreso");
    return "Sesión finalizada. Resumen guardado.";
  });
}

export async function markCardStudiedAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const { setCardStudied } = await import("@/modules/learning/study-service");
    const objectiveId = str(fd, "objectiveId");
    const cardId = str(fd, "cardId");
    const studied = str(fd, "studied") === "true";
    await setCardStudied(
      actor,
      { productId: str(fd, "productId"), marketId: str(fd, "marketId"), isDemo: bool(fd, "isDemo") },
      objectiveId,
      cardId,
      studied,
    );
    revalidatePath("/capacitacion");
    revalidatePath(`/capacitacion/objetivos/${objectiveId}`);
    revalidatePath(`/capacitacion/objetivos/${objectiveId}/fichas/${cardId}`);
    return studied ? "Ficha marcada como estudiada." : "Ficha marcada como pendiente de estudio.";
  });
}
