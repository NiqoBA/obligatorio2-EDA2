/**
 * Embeddings for the semantic consolidation (HER2DX MX) — explicit three-phase operation.
 *
 *   pnpm tsx -r ./tests/support/stub-server-only.cjs scripts/semantic-embeddings-run.mts --authorize   (audit only)
 *   pnpm tsx -r ./tests/support/stub-server-only.cjs scripts/semantic-embeddings-run.mts --embed       (PAID: OpenAI embeddings)
 *   pnpm tsx -r ./tests/support/stub-server-only.cjs scripts/semantic-embeddings-run.mts --verify      (read-only)
 *
 * Never touches AI_CONFIDENTIAL_PROCESSING_APPROVED. Never calls the chat model.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { users } from "@/db/schema/access";
import { cardEmbeddings, knowledgeCardVersions, knowledgeCards } from "@/db/schema/knowledge";
import { processingJobs } from "@/db/schema/operations";
import { getEnv } from "@/lib/env";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import {
  authorizeBatchEmbeddings,
  canEmbedCardVersion,
  getBatchEmbeddingsAuthorization,
} from "@/modules/import/embeddings-authorization";
import { completeJob } from "@/modules/processing/jobs";
import { cardIndexText, segmentText } from "@/modules/retrieval/indexer";
import { loadSemanticInputs, runSemanticEmbeddings } from "@/modules/import/semantic-consolidation";

const BATCH = "f13b174a-f098-4c4e-b031-02cf82762917";
const AUTHORIZER_EMAIL = "nvila@southgenetics.com";
const CAP_USD = 0.02;
const args = new Set(process.argv.slice(2));

async function authorizer() {
  const [u] = await getDb().select().from(users).where(sql`lower(${users.email}) = ${AUTHORIZER_EMAIL}`);
  if (!u) throw new Error("Usuario autorizante no encontrado");
  const actor = await loadActorByAuthUserId(u.authUserId);
  if (!actor) throw new Error("No se pudo cargar el actor autorizante");
  return actor;
}

async function main() {
  const db = getDb();
  if (getEnv().AI_CONFIDENTIAL_PROCESSING_APPROVED) {
    throw new Error("AI_CONFIDENTIAL_PROCESSING_APPROVED está activo globalmente: se detiene por política.");
  }

  if (args.has("--authorize")) {
    const existing = await getBatchEmbeddingsAuthorization(db, BATCH);
    if (existing) {
      console.log("Ya existe autorización de embeddings:", existing);
    } else {
      const actor = await authorizer();
      const grant = await authorizeBatchEmbeddings(actor, BATCH, {
        purpose:
          "Generación exclusiva de embeddings (text-embedding-3-small) de las fichas del lote HER2DX México para detección semántica de redundancia en la consolidación y para la recuperación del coach sobre fichas aprobadas. No incluye validación IA de consolidaciones.",
        scope: `Versiones vigentes de fichas pendientes (independientes y consolidadas activas) del lote ${BATCH} (HER2DX × MX). No otros lotes, productos, mercados ni organizaciones. Flag global AI_CONFIDENTIAL_PROCESSING_APPROVED sin cambios.`,
        confirm: true,
        maxCostUsd: CAP_USD,
        confirmedBy: "SouthGenetics (confirmación del cliente) · autorización de Product Management",
      });
      console.log("Autorización registrada:", grant);
    }
  }

  if (args.has("--embed")) {
    const actor = await authorizer();
    const [job] = await db
      .insert(processingJobs)
      .values({
        organizationId: actor.organizationId,
        kind: "batch_consolidate",
        status: "running",
        createdById: actor.userId,
        maxAttempts: 1,
        result: { batchId: BATCH, mode: "semantic_embeddings" },
      })
      .returning();
    try {
      const r = await runSemanticEmbeddings({ id: job!.id, organizationId: actor.organizationId, result: job!.result });
      await completeJob(job!.id, r);
      console.log("Embeddings:", r);
    } catch (e) {
      await db
        .update(processingJobs)
        .set({ status: "failed", lastError: (e instanceof Error ? e.message : String(e)).slice(0, 500) })
        .where(eq(processingJobs.id, job!.id));
      throw e;
    }
  }

  if (args.has("--verify")) {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION READ ONLY`);
      const inputs = await loadSemanticInputs(tx, BATCH);
      const versionIds = [...inputs.independents.map((c) => c.versionId), ...inputs.consolidated.map((c) => c.versionId)];
      const model = getEnv().AI_EMBEDDING_MODEL;
      const versions = await tx.select().from(knowledgeCardVersions).where(inArray(knowledgeCardVersions.id, versionIds));
      const rows = await tx
        .select()
        .from(cardEmbeddings)
        .where(and(inArray(cardEmbeddings.cardVersionId, versionIds), eq(cardEmbeddings.model, model)));
      const currentOf = new Map(
        (await tx.select({ id: knowledgeCards.id, cur: knowledgeCards.currentVersionId }).from(knowledgeCards)).map((r) => [r.id, r.cur]),
      );
      const problems: string[] = [];
      let segmentsOk = 0;
      for (const v of versions) {
        const wanted = segmentText(cardIndexText(v));
        const got = rows.filter((r) => r.cardVersionId === v.id).sort((a, b) => a.segmentIndex - b.segmentIndex);
        if (currentOf.get(v.cardId) !== v.id) problems.push(`${v.id}: no es la versión vigente de su ficha`);
        if (got.length !== wanted.length) problems.push(`${v.id}: ${got.length} segmentos vs ${wanted.length} esperados`);
        for (const r of got) {
          const text = wanted[r.segmentIndex];
          const sha = createHash("sha256").update(r.content).digest("hex");
          const vec = r.embedding as number[];
          const norm = Math.sqrt(vec.reduce((a, x) => a + x * x, 0));
          if (text !== r.content) problems.push(`${v.id}#${r.segmentIndex}: contenido distinto del texto vigente`);
          else if (sha !== r.contentSha256) problems.push(`${v.id}#${r.segmentIndex}: hash inconsistente`);
          else if (vec.length !== getEnv().AI_EMBEDDING_DIMENSIONS) problems.push(`${v.id}: dimensión ${vec.length}`);
          else if (Math.abs(norm - 1) > 0.01) problems.push(`${v.id}: norma ${norm.toFixed(3)}`);
          else segmentsOk++;
        }
      }
      // Consolidated cards inherit confidentiality from their sources (no origin document).
      const consolidatedGate = [];
      for (const t of inputs.consolidated) consolidatedGate.push((await canEmbedCardVersion(tx, t.versionId)).reason);
      const gateSummary = consolidatedGate.reduce<Record<string, number>>((a, r) => ((a[r] = (a[r] ?? 0) + 1), a), {});
      console.log("Verificación:");
      console.table({
        "Versiones elegibles": versions.length,
        "Versiones con embeddings": new Set(rows.map((r) => r.cardVersionId)).size,
        "Segmentos verificados": segmentsOk,
        "Problemas": problems.length,
        "Modelo": model,
      });
      console.log("Confidencialidad heredada de consolidadas:", gateSummary);
      if (problems.length) console.log(problems.slice(0, 20));
    });
  }
}

main()
  .catch((e) => {
    console.error("DETENIDO:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
