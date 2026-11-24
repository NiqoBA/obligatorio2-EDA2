import { afterEach, describe, expect, it } from "vitest";
import JSZip from "jszip";
import { resetEnvCache } from "@/lib/env";
import { DomainError } from "@/lib/errors";
import { expandZipSafeDetailed } from "@/modules/import/zip";
import {
  abortUploadSession,
  createUploadSession,
  finalizeUploadSession,
  writeUploadChunk,
} from "@/modules/import/upload-session";

describe("Hotfix 3.5 · límites y carga reanudable", () => {
  afterEach(() => {
    resetEnvCache();
    delete process.env.IMPORT_BATCH_MAX_FILE_MB;
    delete process.env.IMPORT_BATCH_MAX_ZIP_MB;
    delete process.env.IMPORT_BATCH_MAX_UNCOMPRESSED_MB;
    delete process.env.IMPORT_BATCH_CHUNK_MB;
    delete process.env.STORAGE_DRIVER;
    delete process.env.STORAGE_LOCAL_DIR;
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = "./storage-test-upload";
  });

  it("marca entradas oversized como skipped sin tumbar el ZIP", async () => {
    process.env.IMPORT_BATCH_MAX_FILE_MB = "1";
    process.env.IMPORT_BATCH_MAX_UNCOMPRESSED_MB = "50";
    resetEnvCache();

    const z = new JSZip();
    z.file("ok.txt", "contenido sintético válido");
    z.file("huge.txt", Buffer.alloc(1.5 * 1024 * 1024, 61));
    const buf = Buffer.from(await z.generateAsync({ type: "uint8array" }));

    const { files, skipped } = await expandZipSafeDetailed(buf);
    expect(files.map((f) => f.filename)).toEqual(["ok.txt"]);
    expect(skipped.some((s) => s.relativePath.includes("huge.txt"))).toBe(true);
  });

  it("rechaza ZIP bombs por tamaño descomprimido", async () => {
    process.env.IMPORT_BATCH_MAX_UNCOMPRESSED_MB = "1";
    resetEnvCache();
    const z = new JSZip();
    z.file("bomb.txt", Buffer.alloc(2 * 1024 * 1024, 0));
    const buf = Buffer.from(await z.generateAsync({ type: "uint8array", compression: "DEFLATE" }));
    await expect(expandZipSafeDetailed(buf)).rejects.toBeInstanceOf(DomainError);
  });

  it("permite reanudar chunks tras interrupción (idempotente)", async () => {
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = "./storage-test-upload";
    process.env.IMPORT_BATCH_CHUNK_MB = "1";
    process.env.IMPORT_BATCH_MAX_FILE_MB = "10";
    resetEnvCache();

    const payload = Buffer.alloc(2.5 * 1024 * 1024, 7);
    const session = await createUploadSession({
      batchId: "00000000-0000-4000-8000-000000000001",
      organizationId: "00000000-0000-4000-8000-000000000002",
      filename: "big.txt",
      sizeBytes: payload.length,
      contentType: "text/plain",
    });
    expect(session.mode).toBe("chunked");

    const chunkSize = session.chunkSize;
    await writeUploadChunk(session.id, 0, payload.subarray(0, chunkSize));
    await expect(finalizeUploadSession(session.id)).rejects.toMatchObject({ code: "VALIDATION" });

    // Resume same session id
    const resumed = await createUploadSession({
      batchId: "00000000-0000-4000-8000-000000000001",
      organizationId: "00000000-0000-4000-8000-000000000002",
      filename: "big.txt",
      sizeBytes: payload.length,
      resumeUploadId: session.id,
    });
    expect(resumed.resumed).toBe(true);
    expect(resumed.id).toBe(session.id);

    await writeUploadChunk(session.id, 1, payload.subarray(chunkSize, chunkSize * 2));
    // Re-write chunk 1 (idempotent retry)
    await writeUploadChunk(session.id, 1, payload.subarray(chunkSize, chunkSize * 2));
    await writeUploadChunk(session.id, 2, payload.subarray(chunkSize * 2));
    const done = await finalizeUploadSession(session.id);
    expect(done.sizeBytes).toBe(payload.length);
    expect(done.filename).toBe("big.txt");
  });

  it("rechaza ZIP por encima de IMPORT_BATCH_MAX_ZIP_MB al iniciar sesión", async () => {
    process.env.STORAGE_DRIVER = "local";
    process.env.IMPORT_BATCH_MAX_ZIP_MB = "1";
    resetEnvCache();
    await expect(
      createUploadSession({
        batchId: "00000000-0000-4000-8000-000000000001",
        organizationId: "00000000-0000-4000-8000-000000000002",
        filename: "pack.zip",
        sizeBytes: 2 * 1024 * 1024,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("ZIP siempre inicia en modo chunked", async () => {
    process.env.STORAGE_DRIVER = "local";
    process.env.IMPORT_BATCH_MAX_ZIP_MB = "200";
    resetEnvCache();
    const session = await createUploadSession({
      batchId: "00000000-0000-4000-8000-000000000001",
      organizationId: "00000000-0000-4000-8000-000000000002",
      filename: "library.zip",
      sizeBytes: 20 * 1024 * 1024,
    });
    expect(session.mode).toBe("chunked");
    await abortUploadSession(session.id);
  });

  it("abort limpia la sesión", async () => {
    process.env.STORAGE_DRIVER = "local";
    process.env.IMPORT_BATCH_MAX_FILE_MB = "10";
    resetEnvCache();
    const session = await createUploadSession({
      batchId: "00000000-0000-4000-8000-000000000001",
      organizationId: "00000000-0000-4000-8000-000000000002",
      filename: "a.txt",
      sizeBytes: 100,
    });
    await abortUploadSession(session.id);
    await expect(writeUploadChunk(session.id, 0, Buffer.alloc(100))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
