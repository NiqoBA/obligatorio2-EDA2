"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { routes } from "@/lib/routes";
import { type ActionState, runAction } from "@/lib/action-result";
import { clientIp, requireActor } from "@/lib/auth/current";
import { proposeCurriculumFromCards } from "@/modules/learning/curriculum-service";
import { publishProgramVersion } from "@/modules/learning/program-service";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

export async function proposeCurriculumAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const r = await proposeCurriculumFromCards(
      actor,
      {
        productId: str(fd, "productId"),
        marketId: str(fd, "marketId"),
        programId: str(fd, "programId") || undefined,
      },
      { ipAddress: await clientIp() },
    );
    revalidatePath(routes.program);
    // Open the new draft directly (it also stays listed under «Borradores de propuesta de currículo»).
    redirect(routes.curriculumProposal(r.proposalId));
  });
}

export async function publishProgramAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await publishProgramVersion(actor, str(fd, "programId"), str(fd, "versionId"), {
      ipAddress: await clientIp(),
    });
    revalidatePath("/gerente/programa");
    return "Versión del programa publicada. Las sesiones previas conservan su versión.";
  });
}

export async function publishCurriculumProposalAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const { publishCurriculumProposal } = await import("@/modules/learning/program-service");
    const proposalId = str(fd, "proposalId");
    const r = await publishCurriculumProposal(
      actor,
      proposalId,
      { confirm: fd.get("confirm") === "on", changelog: str(fd, "changelog") || undefined },
      { ipAddress: await clientIp() },
    );
    revalidatePath(routes.program);
    revalidatePath(routes.curriculumProposal(proposalId));
    revalidatePath("/capacitacion");
    return `Programa publicado como versión ${r.versionNumber}: ${r.objectives} objetivos, ${r.links} vínculos a fichas aprobadas, ${r.prerequisites} prerrequisitos. La versión anterior quedó archivada con su historial; los planes existentes conservan su progreso.`;
  });
}
