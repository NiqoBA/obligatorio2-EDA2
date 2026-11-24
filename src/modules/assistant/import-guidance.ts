/**
 * ONE rule for "what does the manager do next with this import batch" (pure, unit-testable).
 *
 * It reads only state Trainer already exposes (card parameters, files recorded by the transport,
 * batch status/counters, item stages, pipeline notes) plus, in the browser, what only the browser
 * knows (a file not held after a reload, a transfer that failed). The card renders the result and
 * the server uses the same result to align the chat reply, so the message and the available button
 * always match — also after a reload.
 */
import type { ImportArtifactView } from "./contracts";

export type ImportStep =
  | "complete_data"
  | "add_files"
  | "transfer"
  | "resume_transfer"
  | "start"
  | "start_blocked"
  | "processing"
  | "done_cards"
  | "done_zero"
  | "failed"
  | "cancelled";

export type ImportAction =
  | { kind: "transfer"; label: "Transferir archivos" }
  | { kind: "resume"; label: "Reanudar transferencia" }
  | { kind: "start"; label: "Iniciar procesamiento" }
  | { kind: "authorize"; label: "Registrar la autorización en el lote"; href: string }
  | { kind: "retry_failed"; label: "Reintentar procesamiento" }
  | { kind: "open_batch"; label: "Ver procesamiento"; href: string }
  | { kind: "review_cards"; label: "Revisar fichas"; href: string };

export type ImportGuidance = {
  step: ImportStep;
  /** Short headline shown on the card. */
  title: string;
  /** One instruction in plain words; it names ONLY the button that is actually available. */
  message: string;
  primary: ImportAction | null;
  secondary: ImportAction[];
  /** Files the browser must re-select (after a reload) to resume the existing transfer. */
  reselect: string[];
  /** Reasons the pipeline recorded (zero cards / failures). */
  reasons: string[];
};

/** Browser-only facts; absent on the server. */
export type LocalTransferState = {
  /** localIds of pending files this tab does not hold (page was reloaded). */
  missingLocal?: string[];
  /** localIds whose transfer failed in this tab. */
  failed?: string[];
  transferring?: boolean;
};

/** Every import button label: used to drop chat sentences that name a button that is not available. */
export const IMPORT_BUTTON_LABELS = [
  "Transferir archivos",
  "Reanudar transferencia",
  "Iniciar procesamiento",
  "Reintentar procesamiento",
  "Revisar fichas",
] as const;

const PROCESSING = ["queued", "processing"];
const FINISHED = ["ready_for_consolidation", "consolidating", "pending_review", "completed"];

export function importGuidance(view: ImportArtifactView, local: LocalTransferState = {}): ImportGuidance {
  const files = view.files.filter((f) => !f.removed);
  const pending = files.filter((f) => !f.uploaded);
  const batch = view.batch;
  const base = { secondary: [] as ImportAction[], reselect: [] as string[], reasons: [] as string[] };
  const openBatch = batch ? ({ kind: "open_batch", label: "Ver procesamiento", href: batch.href } as const) : null;

  // ── After the start: the batch status decides ─────────────────────────────
  if (batch && !batch.acceptsFiles) {
    const failedItems = batch.items.filter((i) => i.stage === "failed");
    const retry = failedItems.some((i) => i.retryable) ? ({ kind: "retry_failed", label: "Reintentar procesamiento" } as const) : null;
    if (batch.status === "cancelled") {
      return { ...base, step: "cancelled", title: "Lote cancelado", message: "El lote se canceló; no se procesan más documentos.", primary: openBatch };
    }
    if (batch.status === "failed") {
      const reasons = uniq(failedItems.map((i) => i.detail ?? "").filter(Boolean));
      return {
        ...base,
        step: "failed",
        title: "El procesamiento falló",
        message: retry
          ? "Ningún documento se pudo procesar. Tocá «Reintentar procesamiento» para volver a encolarlos; el detalle está en el lote."
          : "Ningún documento se pudo procesar. Abrí el lote para ver el error y reemplazar los archivos.",
        primary: retry ?? openBatch,
        secondary: retry && openBatch ? [openBatch] : [],
        reasons,
      };
    }
    if (PROCESSING.includes(batch.status)) {
      return {
        ...base,
        step: "processing",
        title: "Procesando",
        message: `Procesados ${Math.min(batch.completedCount, batch.itemCount)} de ${batch.itemCount}. Sigue en segundo plano aunque cierres el navegador.`,
        primary: openBatch,
        // Cards already proposed by the finished documents can be reviewed meanwhile.
        secondary: batch.cardsGenerated > 0 ? [{ kind: "review_cards", label: "Revisar fichas", href: `/gerente/fichas?lote=${batch.id}` }] : [],
      };
    }
    if (FINISHED.includes(batch.status)) {
      const extras: ImportAction[] = [];
      if (retry) extras.push(retry);
      if (batch.cardsGenerated > 0) {
        return {
          ...base,
          step: "done_cards",
          title: `Procesamiento finalizado · ${batch.cardsGenerated} ${batch.cardsGenerated === 1 ? "ficha pendiente" : "fichas pendientes"} de revisión`,
          message:
            `El pipeline generó ${batch.cardsGenerated} ${batch.cardsGenerated === 1 ? "propuesta" : "propuestas"} de ficha, pendientes de revisión y sin publicar. Abrilas desde la tarjeta o desde «Revisar fichas».` +
            (failedItems.length ? ` ${failedItems.length} documento(s) fallaron.` : ""),
          primary: { kind: "review_cards", label: "Revisar fichas", href: `/gerente/fichas?lote=${batch.id}` },
          secondary: [...extras, ...(openBatch ? [openBatch] : [])],
          reasons: uniq(failedItems.map((i) => i.detail ?? "").filter(Boolean)),
        };
      }
      const reasons = uniq([
        ...batch.zeroReasons,
        ...batch.items.filter((i) => i.stage === "needs_attention" || i.stage === "failed").map((i) => i.detail ?? ""),
      ].filter(Boolean));
      return {
        ...base,
        step: "done_zero",
        title: "Procesamiento finalizado · 0 fichas generadas",
        message: reasons.length
          ? "El pipeline no generó fichas. Motivo registrado: " + reasons.join(" · ")
          : "El pipeline no generó fichas y no registró un motivo. Abrí el lote para ver el detalle por documento.",
        primary: retry ?? openBatch,
        secondary: retry && openBatch ? [openBatch] : [],
        reasons,
      };
    }
    return { ...base, step: "processing", title: batch.statusLabel, message: "El lote sigue su curso en el flujo de importación.", primary: openBatch };
  }

  // ── Before the start ───────────────────────────────────────────────────────
  if (view.missing.length > 0) {
    return {
      ...base,
      step: "complete_data",
      title: "Faltan datos del lote",
      message: `Completá ${view.missing.map(withArticle).join(" y ")} en la tarjeta (o respondelo en el chat). Después vas a poder transferir los archivos.`,
      primary: null,
    };
  }
  if (files.length === 0) {
    return { ...base, step: "add_files", title: "Sin archivos", message: "Adjuntá al menos un archivo con el clip.", primary: null };
  }
  if (pending.length > 0) {
    const missing = new Set(local.missingLocal ?? []);
    const failed = new Set(local.failed ?? []);
    const reselect = pending.filter((f) => missing.has(f.localId)).map((f) => f.name);
    const interrupted = !!batch || pending.some((f) => failed.has(f.localId)) || reselect.length > 0;
    if (!interrupted) {
      return {
        ...base,
        step: "transfer",
        title: "Listo para transferir",
        message: `Tocá «Transferir archivos» para subir ${pending.length === 1 ? "el archivo" : `los ${pending.length} archivos`} al lote. El procesamiento se inicia después, cuando termine la transferencia.`,
        primary: { kind: "transfer", label: "Transferir archivos" },
      };
    }
    return {
      ...base,
      step: "resume_transfer",
      title: "Transferencia pendiente",
      message:
        (reselect.length
          ? `Volvé a elegir ${reselect.map((n) => `«${n}»`).join(", ")} con el botón «Elegir» de cada archivo (el mismo archivo; la carga sigue desde donde quedó). Luego `
          : "") +
        `${reselect.length ? "tocá" : "Tocá"} «Reanudar transferencia» para completar ${pending.length === 1 ? "el archivo pendiente" : `los ${pending.length} archivos pendientes`}, sin duplicar lo ya enviado. El procesamiento se inicia después.`,
      primary: { kind: "resume", label: "Reanudar transferencia" },
      reselect,
    };
  }
  if (!batch) {
    // Every declared file is recorded but the batch link is missing: the retry relinks it.
    return { ...base, step: "transfer", title: "Listo para transferir", message: "Tocá «Transferir archivos» para crear el lote.", primary: { kind: "transfer", label: "Transferir archivos" } };
  }
  const start = { kind: "start", label: "Iniciar procesamiento" } as const;
  if (view.params.confidentiality === "confidential" && !batch.aiAuthorized) {
    return {
      ...base,
      step: "start_blocked",
      title: "Falta la autorización de IA del lote",
      message:
        "Los archivos ya están en el lote, pero son confidenciales y el lote no tiene autorización para enviarlos a OpenAI: sin ella el pipeline no genera fichas. Registrala en la pantalla del lote y volvé; si solo querés extraer el texto, podés tocar «Iniciar procesamiento» igual.",
      primary: { kind: "authorize", label: "Registrar la autorización en el lote", href: batch.href },
      secondary: [start],
    };
  }
  return {
    ...base,
    step: "start",
    title: "Transferencia completa",
    message: "Todos los archivos están en el lote. Tocá «Iniciar procesamiento» para encolarlo; el pipeline genera las propuestas de fichas.",
    primary: start,
  };
}

const withArticle = (label: string) => (/^(nombre)/.test(label) ? `el ${label}` : `la ${label}`);

function uniq(xs: string[]) {
  return [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
}

/** Labels of the buttons the guidance actually offers. */
export function offeredLabels(g: ImportGuidance): string[] {
  return [g.primary, ...g.secondary].filter((a): a is ImportAction => !!a).map((a) => a.label);
}

/**
 * Align a chat reply with the card: drop sentences that tell the manager to use an import button
 * the card is not offering, then append the card's own instruction. Never invents a button.
 */
export function alignReplyWithGuidance(reply: string, g: ImportGuidance): string {
  const offered = new Set(offeredLabels(g));
  const wrong = IMPORT_BUTTON_LABELS.filter((l) => !offered.has(l));
  const mentionsWrong = (s: string) => wrong.some((l) => s.toLowerCase().includes(l.toLowerCase()));
  const kept = reply
    .split(/\n{2,}/)
    .map((para) =>
      para
        .split(/(?<=[.!?])\s+/)
        .filter((s) => !mentionsWrong(s))
        .join(" ")
        .trim(),
    )
    .filter(Boolean)
    .join("\n\n");
  return `${kept}\n\n**Siguiente paso:** ${g.message}`.trim();
}
