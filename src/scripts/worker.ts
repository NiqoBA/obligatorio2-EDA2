/**
 * Standalone background worker. Polls the PostgreSQL job queue and processes
 * document ingestion and card indexing jobs, including jobs left behind by an
 * interrupted web process (expired leases).
 *
 *   pnpm worker
 */
import "dotenv/config";
import { closeDb } from "@/db/client";
import { errorMessage } from "@/lib/errors";
import { drainJobs, newWorkerId } from "@/modules/processing/runner";

const POLL_MS = 5000;
let stopping = false;

async function main() {
  const workerId = newWorkerId();
  console.log(`[worker] iniciado (${workerId}); consultando la cola cada ${POLL_MS / 1000}s`);
  while (!stopping) {
    try {
      const n = await drainJobs({ workerId });
      if (n > 0) console.log(`[worker] ${n} trabajo(s) procesado(s)`);
    } catch (e) {
      console.error("[worker] error:", errorMessage(e));
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  await closeDb();
  console.log("[worker] detenido");
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`[worker] ${signal} recibido; terminando tras el trabajo en curso…`);
    stopping = true;
  });
}

void main();
