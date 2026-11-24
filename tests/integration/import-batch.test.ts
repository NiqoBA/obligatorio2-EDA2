import { afterAll, beforeEach, describe, expect, it } from "vitest";
import JSZip from "jszip";
import { closeDb, getDb } from "@/db/client";
import { documents } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { resetEnvCache } from "@/lib/env";
import {
  addFilesToBatch,
  createImportBatch,
  getImportBatchDetail,
  retryBatchItem,
  startImportBatch,
} from "@/modules/import/batch-service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

async function makeZip(entries: Record<string, string>): Promise<Buffer> {
  const z = new JSZip();
  for (const [k, v] of Object.entries(entries)) z.file(k, v);
  return Buffer.from(await z.generateAsync({ type: "uint8array" }));
}

describe("Sprint 3.5 · lotes de importación", () => {
  let s: Scenario;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("crea lote, carga TXT + ZIP, detecta duplicado exacto y aísla mercado", async () => {
    const batch = await createImportBatch(s.manager, {
      productId: s.product.id,
      marketId: s.mx.id,
      title: "Lote sintético A",
      defaultConfidentiality: "internal",
    });

    const content = "Documento sintético PRODUCTOX sobre biomarcadores. Limitaciones: no inventar.";
    const zip = await makeZip({ "nested/info.txt": "Otra nota sintética del lote." });

    const added = await addFilesToBatch(s.manager, batch.id, [
      { filename: "base.txt", data: Buffer.from(content, "utf8") },
      { filename: "pack.zip", data: zip },
    ]);
    expect(added.results.every((r) => r.ok)).toBe(true);

    // Same bytes again in the same batch → duplicate skip
    const again = await addFilesToBatch(s.manager, batch.id, [
      { filename: "base-copy.txt", data: Buffer.from(content, "utf8") },
    ]);
    expect(again.results[0]!.duplicate).toBe(true);

    // New batch: exact library duplicate
    const batch2 = await createImportBatch(s.manager, {
      productId: s.product.id,
      marketId: s.mx.id,
      title: "Lote sintético B",
      defaultConfidentiality: "internal",
    });
    const libDup = await addFilesToBatch(s.manager, batch2.id, [
      { filename: "base-again.txt", data: Buffer.from(content, "utf8") },
    ]);
    expect(libDup.results[0]!.duplicate).toBe(true);
    const detail2 = await getImportBatchDetail(s.manager, batch2.id);
    expect(detail2.batch.duplicateCount).toBeGreaterThanOrEqual(1);

    const detail = await getImportBatchDetail(s.manager, batch.id);
    expect(detail.items.length).toBeGreaterThanOrEqual(2);

    // Market isolation: CO manager cannot start MX batch
    await expect(startImportBatch(s.managerCo, batch.id, { confirmAiCost: true })).rejects.toBeInstanceOf(
      DomainError,
    );

    await startImportBatch(s.manager, batch.id, { confirmAiCost: true });
    const started = await getImportBatchDetail(s.manager, batch.id);
    expect(started.batch.status).toBe("processing");

    const docs = await getDb().select().from(documents);
    expect(docs.every((d) => d.organizationId === s.org.id)).toBe(true);
  });

  it("fallo parcial de un archivo no tumba el lote entero", async () => {
    const batch = await createImportBatch(s.manager, {
      productId: s.product.id,
      marketId: s.mx.id,
      title: "Lote parcial",
      defaultConfidentiality: "internal",
    });
    const res = await addFilesToBatch(s.manager, batch.id, [
      { filename: "ok.txt", data: Buffer.from("texto válido sintético", "utf8") },
      { filename: "bad.exe", data: Buffer.from([0x4d, 0x5a, 0x90, 0x00]) },
    ]);
    expect(res.results.find((r) => r.filename === "ok.txt")?.ok).toBe(true);
    // Unsupported standalone files become needs_attention — batch continues.
    expect(res.results.find((r) => r.filename === "bad.exe")?.needsAttention).toBe(true);
    const detail = await getImportBatchDetail(s.manager, batch.id);
    expect(detail.items.some((i) => i.originalFilename === "ok.txt" && i.stage === "uploaded")).toBe(true);
    expect(detail.items.some((i) => i.originalFilename === "bad.exe" && i.stage === "needs_attention")).toBe(true);
  });

  it("documento oversized queda NEEDS_ATTENTION y se puede reintentar sin re-subir el lote", async () => {
    process.env.IMPORT_BATCH_MAX_FILE_MB = "1";
    resetEnvCache();
    try {
      const batch = await createImportBatch(s.manager, {
        productId: s.product.id,
        marketId: s.mx.id,
        title: "Lote límites",
        defaultConfidentiality: "confidential",
      });
      const big = Buffer.alloc(1.5 * 1024 * 1024, 65);
      const small = Buffer.from("texto sintético dentro del límite", "utf8");
      const res = await addFilesToBatch(s.manager, batch.id, [
        { filename: "grande.txt", data: big },
        { filename: "ok.txt", data: small },
      ]);
      expect(res.results.find((r) => r.filename === "ok.txt")?.ok).toBe(true);
      expect(res.results.find((r) => r.filename === "grande.txt")?.needsAttention).toBe(true);

      const detail = await getImportBatchDetail(s.manager, batch.id);
      expect(detail.batch.needsAttentionCount).toBeGreaterThanOrEqual(1);
      expect(detail.items.some((i) => i.stage === "uploaded" && i.originalFilename === "ok.txt")).toBe(true);

      const attn = detail.items.find((i) => i.stage === "needs_attention")!;
      process.env.IMPORT_BATCH_MAX_FILE_MB = "5";
      resetEnvCache();
      await retryBatchItem(s.manager, attn.id, {
        filename: "grande-recorte.txt",
        data: Buffer.from("versión reducida sintética para reintento", "utf8"),
      });
      const after = await getImportBatchDetail(s.manager, batch.id);
      expect(after.items.some((i) => i.originalFilename === "grande-recorte.txt" && i.stage === "uploaded")).toBe(
        true,
      );
    } finally {
      delete process.env.IMPORT_BATCH_MAX_FILE_MB;
      resetEnvCache();
    }
  });
});
