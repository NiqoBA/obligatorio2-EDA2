/**
 * Direct (in-process) incremental consolidation for HER2DX MX.
 * Avoids worker lease races. Reuses cards/conflicts; no re-extraction.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();

import { runBatchConsolidation } from "@/modules/import/consolidate";

const BATCH_ID = "f13b174a-f098-4c4e-b031-02cf82762917";

async function main() {
  console.log("[direct] start", new Date().toISOString());
  const t0 = Date.now();
  const result = await runBatchConsolidation(
    {
      id: "00000000-0000-4000-8000-00000000c001",
      organizationId: "8463a74b-35bc-4b9c-bc2c-f0e0304af3c6",
      // Groups already planned (40 pending) — synthesize only.
      result: { batchId: BATCH_ID, mode: "incremental", failedOnly: true },
    },
    "direct-script",
  );
  console.log("[direct] done in", ((Date.now() - t0) / 1000).toFixed(1), "s");
  console.log(JSON.stringify(result, null, 2));
}

main().catch((e) => {
  console.error("[direct] FAILED", e);
  process.exitCode = 1;
});
