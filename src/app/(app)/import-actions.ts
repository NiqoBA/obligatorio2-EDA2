"use server";

import { revalidatePath } from "next/cache";
import { type ActionState, runAction } from "@/lib/action-result";
import { clientIp, requireActor } from "@/lib/auth/current";
import {
  cancelImportBatch,
  updateBatchItemMetadata,
} from "@/modules/import/batch-service";
import {
  authorizeBatchExternalAi,
  enqueueBatchAiReprocess,
  estimateBatchAiReprocess,
} from "@/modules/import/ai-reprocess";
import { enqueueBatchConsolidation, reviewConsolidationProposal } from "@/modules/import/consolidate";
import { enqueueConflictScan, resolveConflict } from "@/modules/import/conflicts";
import { proposeCurriculumFromCards } from "@/modules/learning/curriculum-service";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const bool = (fd: FormData, k: string) => fd.get(k) === "true" || fd.get(k) === "on" || fd.get(k) === "1";

// Creating a batch, adding files and starting its processing happen in the Asistente («Cargar
// material» / «Generar fichas»), which uses the import service directly. This file keeps only the
// management of existing batches.

export async function cancelBatchAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    await cancelImportBatch(actor, batchId, { ipAddress: await clientIp() });
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    return "Lote cancelado.";
  });
}

export async function updateItemMetaAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await updateBatchItemMetadata(actor, str(fd, "itemId"), {
      title: str(fd, "title") || undefined,
      documentType: str(fd, "documentType") || undefined,
      confidentiality: str(fd, "confidentiality") || undefined,
    });
    revalidatePath(`/gerente/conocimiento/importar/${str(fd, "batchId")}`);
    return "Metadatos actualizados.";
  });
}

export async function consolidateBatchAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    await enqueueBatchConsolidation(actor, batchId, { ipAddress: await clientIp() });
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    return "Consolidación incremental en cola.";
  });
}

export async function retryFailedConsolidationAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    const { enqueueFailedConsolidationGroups } = await import("@/modules/import/consolidate");
    await enqueueFailedConsolidationGroups(actor, batchId, { ipAddress: await clientIp() });
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    return "Reintento de grupos fallidos en cola.";
  });
}

export async function conflictScanAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    await enqueueConflictScan(actor, batchId, { ipAddress: await clientIp() });
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    return "Análisis de conflictos en cola.";
  });
}

export async function reviewConsolidationAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    const proposalId = str(fd, "proposalId");
    const action = str(fd, "action") === "accept" ? "accept" : "reject";
    const result = await reviewConsolidationProposal(
      actor,
      proposalId,
      action,
      str(fd, "notes") || undefined,
      { ipAddress: await clientIp() },
    );
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    revalidatePath(`/gerente/conocimiento/importar/${batchId}/propuesta/${proposalId}`);
    if (action === "accept" && "cardId" in result && result.cardId) {
      revalidatePath(`/fichas/${result.cardId}`);
      revalidatePath("/gerente/fichas");
      const retired = "retiredFromQueue" in result ? result.retiredFromQueue : 0;
      const queueNote =
        retired > 0 ? ` ${retired} fichas originales cubiertas salieron de la cola de revisión (conservadas y trazables).` : "";
      if (result.status === "merged") {
        return `Propuesta idéntica a una consolidación ya aceptada: se vinculó a la ficha existente sin duplicarla.${queueNote}`;
      }
      return `Propuesta aceptada: ficha consolidada creada como borrador pendiente de revisión de contenido (sin publicar).${queueNote}`;
    }
    return action === "reject"
      ? "Propuesta rechazada (motivo auditado)."
      : "Decisión registrada (sin publicación automática).";
  });
}

export async function saveConsolidationProposalAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    const proposalId = str(fd, "proposalId");
    const { parseProposalEditForm, updateConsolidationProposal } = await import(
      "@/modules/import/consolidation-review"
    );
    await updateConsolidationProposal(actor, proposalId, parseProposalEditForm(fd), {
      ipAddress: await clientIp(),
    });
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    revalidatePath(`/gerente/conocimiento/importar/${batchId}/propuesta/${proposalId}`);
    return "Propuesta actualizada (sin aceptar ni publicar).";
  });
}

export async function resolveConflictAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await resolveConflict(
      actor,
      str(fd, "conflictId"),
      {
        status: str(fd, "status") === "dismissed" ? "dismissed" : "resolved",
        resolution: str(fd, "resolution"),
      },
      { ipAddress: await clientIp() },
    );
    revalidatePath(`/gerente/conocimiento/importar/${str(fd, "batchId")}`);
    return "Conflicto actualizado.";
  });
}

export async function proposeCurriculumFromBatchAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    await proposeCurriculumFromCards(
      actor,
      { productId: str(fd, "productId"), marketId: str(fd, "marketId") },
      { ipAddress: await clientIp() },
    );
    revalidatePath("/gerente/programa");
    revalidatePath(`/gerente/conocimiento/importar/${str(fd, "batchId")}`);
    return "Propuesta de capacitación generada (pendiente de revisión en Programa).";
  });
}

export async function authorizeBatchAiAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    if (!bool(fd, "acknowledgeExternalTransfer")) {
      const { DomainError } = await import("@/lib/errors");
      throw new DomainError("VALIDATION", "Debés confirmar el envío de contenido confidencial a OpenAI.");
    }
    await authorizeBatchExternalAi(
      actor,
      {
        batchId,
        purpose: str(fd, "purpose"),
        scope: str(fd, "scope"),
        notes: str(fd, "notes") || undefined,
        budgetUsd: str(fd, "budgetUsd") ? Number(str(fd, "budgetUsd")) : undefined,
        acknowledgeExternalTransfer: true,
      },
      { ipAddress: await clientIp() },
    );
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    return "Autorización OpenAI registrada solo para este lote. El flag global no se modificó. Todavía no se encoló extracción.";
  });
}

export async function enqueueBatchAiReprocessAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    if (!bool(fd, "confirmAiCost")) {
      const { DomainError } = await import("@/lib/errors");
      throw new DomainError("VALIDATION", "Confirmá el costo estimado antes de encolar.");
    }
    const result = await enqueueBatchAiReprocess(
      actor,
      {
        batchId,
        confirmEstimatedCostUsd: Number(str(fd, "confirmEstimatedCostUsd")),
        confirmAiCost: true,
      },
      { ipAddress: await clientIp() },
    );
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    return `Extracción IA encolada: ${result.enqueued} documento(s). Podés cerrar el navegador; el worker continúa. OCR pendientes no se tocaron.`;
  });
}

export async function refreshBatchAiEstimateAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    const est = await estimateBatchAiReprocess(actor, batchId);
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    return `Estimación: ${est.eligibleCount} docs · ~${est.totalWindows} ventanas · ~USD ${est.estCostUsd.toFixed(2)} (${est.model})`;
  });
}

export async function applyConsolidationQueueAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    const { applyBatchQueue } = await import("@/modules/import/consolidation-queue");
    const r = await applyBatchQueue(actor, batchId, { ipAddress: await clientIp() });
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    revalidatePath("/gerente/fichas");
    const n = r.retiredOriginals.length + r.retiredDuplicates.length;
    return n === 0
      ? "Sin cambios: la cola ya refleja las consolidaciones aceptadas."
      : `${r.retiredOriginals.length} originales incorporadas y ${r.retiredDuplicates.length} consolidadas duplicadas salieron de la cola (sin borrar nada; auditado).`;
  });
}

export async function restoreCardToQueueAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const cardId = str(fd, "cardId");
    const { restoreCardToReviewQueue } = await import("@/modules/import/consolidation-queue");
    await restoreCardToReviewQueue(actor, cardId, str(fd, "reason"), { ipAddress: await clientIp() });
    revalidatePath("/gerente/fichas");
    revalidatePath(`/fichas/${cardId}`);
    return "Ficha devuelta a la cola de revisión (auditado).";
  });
}

export async function enqueueSemanticConsolidationAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    const { enqueueSemanticConsolidation } = await import("@/modules/import/semantic-consolidation");
    const r = await enqueueSemanticConsolidation(actor, batchId, { ipAddress: await clientIp() });
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    const deferred = r.deferred > 0 ? ` ${r.deferred} candidatos quedan diferidos por presupuesto (≈ USD ${r.deferredCostUsd.toFixed(2)}).` : "";
    return `Validación IA en cola: ${r.candidates} candidatos, costo estimado USD ${r.estimatedCostUsd.toFixed(2)}.${deferred} Las propuestas aparecerán para tu revisión; nada se acepta ni publica automáticamente.`;
  });
}

export async function authorizeEmbeddingsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    const { authorizeBatchEmbeddings } = await import("@/modules/import/embeddings-authorization");
    await authorizeBatchEmbeddings(
      actor,
      batchId,
      { purpose: str(fd, "purpose"), scope: str(fd, "scope"), confirm: fd.get("confirm") === "on" ? true : (false as never) },
      { ipAddress: await clientIp() },
    );
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    return "Autorización de embeddings registrada (auditada). Todavía no se envió nada: calcular embeddings es una acción separada.";
  });
}

export async function revokeEmbeddingsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    const { revokeBatchEmbeddings } = await import("@/modules/import/embeddings-authorization");
    await revokeBatchEmbeddings(actor, batchId, { ipAddress: await clientIp() });
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    return "Autorización de embeddings revocada (auditada).";
  });
}

export async function enqueueSemanticEmbeddingsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireActor();
    const batchId = str(fd, "batchId");
    const { enqueueSemanticEmbeddings } = await import("@/modules/import/semantic-consolidation");
    const r = await enqueueSemanticEmbeddings(actor, batchId, { ipAddress: await clientIp() });
    revalidatePath(`/gerente/conocimiento/importar/${batchId}`);
    return `Cálculo de embeddings en cola: ${r.versionsAllowed} fichas (≈ USD ${r.estimatedCostUsd.toFixed(4)}).${r.versionsBlockedConfidential > 0 ? ` ${r.versionsBlockedConfidential} quedan fuera por confidencialidad no autorizada.` : ""}`;
  });
}
