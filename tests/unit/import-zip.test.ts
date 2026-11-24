import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { DomainError } from "@/lib/errors";
import { assertSafeZipEntryName, expandZipSafe } from "@/modules/import/zip";

async function zipOf(entries: Record<string, string | Buffer>): Promise<Buffer> {
  const z = new JSZip();
  for (const [name, content] of Object.entries(entries)) {
    z.file(name, content);
  }
  return Buffer.from(await z.generateAsync({ type: "uint8array" }));
}

describe("ZIP seguro", () => {
  it("rechaza nombres con path traversal", () => {
    expect(() => assertSafeZipEntryName("../evil.txt")).toThrow(DomainError);
    expect(() => assertSafeZipEntryName("docs/../../etc/passwd")).toThrow(DomainError);
    expect(() => assertSafeZipEntryName("docs/a.txt")).not.toThrow();
  });

  it("rechaza ejecutables", async () => {
    const buf = await zipOf({ "payload.exe": Buffer.from([0x4d, 0x5a]) });
    await expect(expandZipSafe(buf)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("acepta entradas válidas", async () => {
    const buf = await zipOf({
      "manual.txt": "contenido educativo sintético para prueba",
      "sub/nota.md": "otra nota",
    });
    const files = await expandZipSafe(buf);
    expect(files.map((f) => f.filename).sort()).toEqual(["manual.txt", "nota.md"]);
  });
});
