/**
 * Validate the real HER2DX ZIP can be registered/expanded safely WITHOUT
 * sending content to external AI providers.
 *
 * Usage:
 *   pnpm tsx src/scripts/validate-her2dx-zip.ts [path-to-zip]
 *
 * Does not create DB rows or call OpenAI — only exercises ZIP guards + size budgets.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { config } from "dotenv";
import { resetEnvCache } from "@/lib/env";
import { expandZipSafeDetailed } from "@/modules/import/zip";

config({ path: ".env.local" });
config();

async function main() {
  const zipPath =
    process.argv[2] ??
    path.join(process.env.HOME ?? "", "Downloads/HER2DX-20261105T163840Z-1-001.zip");

  // Ensure budgets fit the known HER2DX archive (~145 MB / ~150 MB uncompressed / 31 entries / ~50 MB max file).
  process.env.IMPORT_BATCH_MAX_ZIP_MB ??= "200";
  process.env.IMPORT_BATCH_MAX_UNCOMPRESSED_MB ??= "200";
  process.env.IMPORT_BATCH_MAX_FILE_MB ??= "60";
  process.env.IMPORT_BATCH_MAX_ZIP_ENTRIES ??= "100";
  process.env.IMPORT_BATCH_MAX_FILES ??= "50";
  resetEnvCache();

  const st = await stat(zipPath);
  console.log("ZIP:", zipPath);
  console.log("Compressed bytes:", st.size);

  const data = await readFile(zipPath);
  const sha = createHash("sha256").update(data).digest("hex");
  console.log("SHA-256:", sha);

  const started = Date.now();
  const { files, skipped } = await expandZipSafeDetailed(data);
  const ms = Date.now() - started;

  const totalUncompressed = files.reduce((a, f) => a + f.data.length, 0) + skipped.reduce((a, s) => a + (s.sizeBytes ?? 0), 0);
  const maxFile = Math.max(0, ...files.map((f) => f.data.length), ...skipped.map((s) => s.sizeBytes ?? 0));

  console.log("Expand OK in", ms, "ms");
  console.log("Accepted files:", files.length);
  console.log("Skipped (needs_attention candidates):", skipped.length);
  for (const s of skipped) console.log("  -", s.relativePath, "→", s.reason);
  console.log("Uncompressed accounted bytes:", totalUncompressed);
  console.log("Largest entry bytes:", maxFile);
  console.log("AI processing: NOT started (validation only; AI_CONFIDENTIAL_PROCESSING_APPROVED ignored here)");
  console.log("READY: ZIP can be registered via direct/chunked upload without external AI.");
}

main().catch((e) => {
  console.error("VALIDATION FAILED:", e instanceof Error ? e.message : e);
  process.exit(1);
});
