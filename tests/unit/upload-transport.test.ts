import { describe, expect, it } from "vitest";
import {
  friendlyUploadError,
  maxBytesForFile,
  shouldUseResumableUpload,
} from "@/components/import/upload-transport";

describe("selección automática de transporte de carga", () => {
  it("fuerza reanudable para cualquier ZIP", () => {
    expect(shouldUseResumableUpload({ name: "pack.zip", size: 1000 }, 15)).toBe(true);
    expect(shouldUseResumableUpload({ name: "tiny.zip", size: 100 }, 15)).toBe(true);
  });

  it("usa reanudable sobre el umbral proxy y proxy debajo", () => {
    const proxyMb = 15;
    const over = proxyMb * 1024 * 1024 + 1;
    const under = proxyMb * 1024 * 1024 - 1;
    expect(shouldUseResumableUpload({ name: "doc.pdf", size: over }, proxyMb)).toBe(true);
    expect(shouldUseResumableUpload({ name: "doc.pdf", size: under }, proxyMb)).toBe(false);
  });

  it("aplica techos distintos a ZIP vs documento", () => {
    expect(maxBytesForFile({ name: "a.zip" }, { maxFileMb: 60, maxZipMb: 200 })).toBe(200 * 1024 * 1024);
    expect(maxBytesForFile({ name: "a.pdf" }, { maxFileMb: 60, maxZipMb: 200 })).toBe(60 * 1024 * 1024);
  });

  it("oculta mensajes técnicos de proxy al gerente", () => {
    expect(
      friendlyUploadError("Carga demasiado grande para el canal proxy (15 MB). Usá la carga directa/reanudable."),
    ).not.toMatch(/proxy/i);
  });
});
