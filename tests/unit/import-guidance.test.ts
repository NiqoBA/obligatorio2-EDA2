import { describe, expect, it } from "vitest";
import type { ImportArtifactView } from "@/modules/assistant/contracts";
import { alignReplyWithGuidance, importGuidance, offeredLabels } from "@/modules/assistant/import-guidance";

type Batch = NonNullable<ImportArtifactView["batch"]>;
const file = (id: string, uploaded = false) => ({ localId: id, name: `${id}.txt`, size: 10, type: "text/plain", uploaded, removed: false });

function view(over: Partial<ImportArtifactView> = {}, batch: Partial<Batch> | null = null): ImportArtifactView {
  return {
    id: "a",
    kind: "import",
    status: "collecting",
    revision: 1,
    params: { title: "[QA sintético] Lote", confidentiality: "internal" },
    missing: [],
    files: [file("f1")],
    scope: { productName: "P", marketCode: "MX" },
    plan: null,
    batch: batch
      ? {
          id: "b",
          title: "Lote",
          status: "draft",
          statusLabel: "Borrador",
          active: false,
          itemCount: 1,
          completedCount: 0,
          failedCount: 0,
          needsAttentionCount: 0,
          duplicateCount: 0,
          cardsGenerated: 0,
          cards: [],
          aiAuthorized: false,
          acceptsFiles: true,
          items: [],
          zeroReasons: [],
          href: "/gerente/conocimiento/importar/b",
          ...batch,
        }
      : null,
    ...over,
  };
}

describe("guía de importación del Asistente (una sola regla para tarjeta y chat)", () => {
  it("falta la confidencialidad → pedirla, sin botón de transferir ni de iniciar", () => {
    const g = importGuidance(view({ params: { title: "Lote", confidentiality: null }, missing: ["confidencialidad"] }));
    expect(g.step).toBe("complete_data");
    expect(g.message).toMatch(/confidencialidad/);
    expect(g.primary).toBeNull();
  });

  it("archivos pendientes → «Transferir archivos» y el procesamiento después; nunca «Iniciar procesamiento»", () => {
    const g = importGuidance(view());
    expect(g.step).toBe("transfer");
    expect(g.primary?.label).toBe("Transferir archivos");
    expect(offeredLabels(g)).not.toContain("Iniciar procesamiento");
    expect(g.message).toMatch(/después/);
  });

  it("transferencia interrumpida (lote creado, archivo pendiente) → «Reanudar transferencia»; tras recargar pide volver a elegir el mismo archivo", () => {
    const server = importGuidance(view({}, { status: "uploading" }));
    expect(server.step).toBe("resume_transfer");
    expect(server.primary?.label).toBe("Reanudar transferencia");
    const browser = importGuidance(view({}, { status: "uploading" }), { missingLocal: ["f1"] });
    expect(browser.reselect).toEqual(["f1.txt"]);
    expect(browser.message).toMatch(/Volvé a elegir «f1\.txt»/);
    const failedHere = importGuidance(view(), { failed: ["f1"] });
    expect(failedHere.step).toBe("resume_transfer");
  });

  it("transferencia completa → «Iniciar procesamiento»; confidencial sin autorización → bloqueo explicado con enlace al lote", () => {
    const ok = importGuidance(view({ files: [file("f1", true)] }, { status: "uploading" }));
    expect(ok.step).toBe("start");
    expect(ok.primary?.label).toBe("Iniciar procesamiento");
    const blocked = importGuidance(
      view({ files: [file("f1", true)], params: { title: "Lote", confidentiality: "confidential" } }, { status: "uploading" }),
    );
    expect(blocked.step).toBe("start_blocked");
    expect(blocked.primary).toMatchObject({ kind: "authorize", href: "/gerente/conocimiento/importar/b" });
    expect(blocked.message).toMatch(/autorización/);
  });

  it("en cola o procesando → progreso registrado y «Ver procesamiento»", () => {
    const g = importGuidance(view({ files: [file("f1", true)] }, { status: "processing", acceptsFiles: false, itemCount: 3, completedCount: 1 }));
    expect(g.step).toBe("processing");
    expect(g.message).toMatch(/1 de 3/);
    expect(g.primary?.label).toBe("Ver procesamiento");
    expect(g.primary).toMatchObject({ href: "/gerente/conocimiento/importar/b" });
    expect(g.secondary).toEqual([]);
    // Cards already proposed while the rest keeps processing: «Revisar fichas» of this batch.
    const partial = importGuidance(view({ files: [file("f1", true)] }, { status: "processing", acceptsFiles: false, cardsGenerated: 2 }));
    expect(partial.secondary).toEqual([{ kind: "review_cards", label: "Revisar fichas", href: "/gerente/fichas?lote=b" }]);
  });

  it("terminado con fichas → cuántas quedaron pendientes y «Revisar fichas»", () => {
    const g = importGuidance(
      view({ files: [file("f1", true)] }, { status: "ready_for_consolidation", acceptsFiles: false, cardsGenerated: 5 }),
    );
    expect(g.step).toBe("done_cards");
    expect(g.title).toBe("Procesamiento finalizado · 5 fichas pendientes de revisión");
    expect(g.primary).toEqual({ kind: "review_cards", label: "Revisar fichas", href: "/gerente/fichas?lote=b" });
    expect(g.secondary.map((a) => a.label)).toContain("Ver procesamiento");
  });

  it("terminado con cero fichas → «Procesamiento finalizado · 0 fichas generadas» con el motivo registrado, o «Ver procesamiento» si no hay motivo", () => {
    const withReason = importGuidance(
      view({ files: [file("f1", true)] }, { status: "ready_for_consolidation", acceptsFiles: false, zeroReasons: ["El documento declara que no debe usarse para capacitar."] }),
    );
    expect(withReason.title).toBe("Procesamiento finalizado · 0 fichas generadas");
    expect(withReason.message).toMatch(/no debe usarse para capacitar/);
    const noReason = importGuidance(view({ files: [file("f1", true)] }, { status: "ready_for_consolidation", acceptsFiles: false }));
    expect(noReason.step).toBe("done_zero");
    expect(noReason.primary?.label).toBe("Ver procesamiento");
    expect(noReason.message).toMatch(/no registró un motivo/);
  });

  it("procesamiento fallido → el error y la recuperación que permite el flujo actual", () => {
    const items = [{ id: "i", filename: "f1.txt", stage: "failed", stageLabel: "Error", detail: "Respuesta incompleta del modelo", retryable: true }];
    const g = importGuidance(view({ files: [file("f1", true)] }, { status: "failed", acceptsFiles: false, items }));
    expect(g.step).toBe("failed");
    expect(g.reasons).toEqual(["Respuesta incompleta del modelo"]);
    expect(g.primary?.label).toBe("Reintentar procesamiento");
    const noVersion = importGuidance(view({ files: [file("f1", true)] }, { status: "failed", acceptsFiles: false, items: [{ ...items[0]!, retryable: false }] }));
    expect(noVersion.primary?.label).toBe("Ver procesamiento");
  });

  it("el chat no puede indicar un botón que la tarjeta no ofrece y termina con la misma instrucción", () => {
    const g = importGuidance(view());
    const out = alignReplyWithGuidance("Preparé el lote. Tocá **Iniciar procesamiento** para comenzar.", g);
    expect(out).not.toMatch(/Iniciar procesamiento/);
    expect(out).toMatch(/^Preparé el lote\./);
    expect(out).toContain(`**Siguiente paso:** ${g.message}`);
    expect(out).toContain("Transferir archivos");
  });
});
