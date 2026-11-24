/**
 * Hotfix Sprint 3.5 — reparación de la cola de revisión tras consolidar.
 *
 *   pnpm tsx -r ./tests/support/stub-server-only.cjs scripts/consolidation-queue-repair.mts <batchId> [--apply] [--out file.json]
 *
 * Sin --apply es SOLO LECTURA (transacción READ ONLY): imprime la vista previa.
 * Con --apply: solo setea superseded_* en fichas pendientes cubiertas. No borra,
 * no toca contenido/versiones/evidencia, no aprueba ni publica. Idempotente y auditado.
 * No usa OpenAI.
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { describeConsolidationEffect } from "@/modules/import/consolidation-queue-plan";
import { applyBatchQueuePlan, computeBatchQueuePlan } from "@/modules/import/consolidation-queue";

const args = process.argv.slice(2);
const batchId = args.find((a) => /^[0-9a-f-]{36}$/i.test(a)) ?? "f13b174a-f098-4c4e-b031-02cf82762917";
const apply = args.includes("--apply");
const outIdx = args.indexOf("--out");
const out = outIdx >= 0 ? args[outIdx + 1] : null;

async function main() {
  const db = getDb();
  const preview = await db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    return computeBatchQueuePlan(tx, batchId);
  });

  const by = (d: string) => preview.originals.filter((o) => o.decision === d);
  console.log(`\n=== Vista previa · lote ${batchId} ===`);
  console.log(describeConsolidationEffect(preview.summary));
  console.table(preview.summary);
  console.log("Decisiones sobre originales:");
  console.table(
    Object.entries(
      preview.originals.reduce<Record<string, number>>((acc, o) => ((acc[o.decision] = (acc[o.decision] ?? 0) + 1), acc), {}),
    ).map(([decision, n]) => ({ decision, n })),
  );
  console.log("Consolidadas duplicadas:");
  console.table(preview.duplicates.map((d) => ({ card: d.cardId, canonical: d.canonicalCardId, decision: d.decision, title: d.title.slice(0, 70) })));
  console.log(`Conflictos abiertos: ${preview.openConflicts} (fichas afectadas: ${preview.conflictCards})`);
  console.log("Cubiertas pero con conflicto (permanecen en cola):");
  console.table(by("keep_conflict").map((o) => ({ card: o.cardId, title: o.title.slice(0, 80) })));
  console.log(`Saldrían de la cola: ${by("retire").length} originales (muestra):`);
  console.table(by("retire").slice(0, 10).map((o) => ({ card: o.cardId, into: o.targetCardId, title: o.title.slice(0, 70) })));

  if (out) {
    writeFileSync(out, JSON.stringify(preview, null, 2));
    console.log(`Vista previa completa → ${out}`);
  }

  if (!apply) {
    console.log("\n(solo lectura; usá --apply para aplicar)");
    return;
  }

  const org = await db.execute<{ organization_id: string }>(
    sql`select organization_id from import_batches where id = ${batchId}`,
  );
  const organizationId = org.rows[0]!.organization_id;
  const result = await db.transaction((tx) =>
    applyBatchQueuePlan(tx, batchId, { organizationId, actorId: null, source: "repair_script_hotfix_3_5" }),
  );
  console.log(
    `\nAplicado: ${result.retiredOriginals.length} originales y ${result.retiredDuplicates.length} duplicadas retiradas de la cola.`,
  );
  const after = await computeBatchQueuePlan(db, batchId);
  console.log(describeConsolidationEffect(after.summary));
  console.table(after.summary);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
