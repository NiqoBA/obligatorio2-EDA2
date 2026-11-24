/**
 * AI validation of semantic consolidation candidates (HER2DX MX) — explicit phases.
 *
 *   --authorize  audit-only: purpose-specific grant (consolidation_validation), cap USD 0.75
 *   --budget     audited: batch remaining budget raised to exactly USD 0.75
 *   --preview    read-only: candidates / estimated cost / what fits
 *   --validate   PAID: chat model validation of the candidates (creates PROPOSED proposals only)
 *   --report     read-only: results of the last semantic run
 *
 * Never changes AI_CONFIDENTIAL_PROCESSING_APPROVED. Never accepts, approves or publishes.
 */
import "dotenv/config";
import { and, desc, eq, sql } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { users } from "@/db/schema/access";
import {
  cardConsolidationGroups,
  cardConsolidationProposals,
  cardConsolidationRuns,
  importBatches,
  knowledgeConflicts,
} from "@/db/schema/import";
import { aiInvocations, processingJobs } from "@/db/schema/operations";
import { getEnv } from "@/lib/env";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { remainingBudgetUsd } from "@/modules/import/consolidate";
import { estimateCostUsd } from "@/modules/import/consolidation-limits";
import { computeBatchQueuePlan } from "@/modules/import/consolidation-queue";
import {
  authorizeBatchAiPurpose,
  getBatchAiPurposeAuthorization,
  setBatchAiBudget,
} from "@/modules/import/embeddings-authorization";
import { computeSemanticPlan, runSemanticConsolidation } from "@/modules/import/semantic-consolidation";
import { completeJob } from "@/modules/processing/jobs";

const BATCH = "f13b174a-f098-4c4e-b031-02cf82762917";
const AUTHORIZER_EMAIL = "nvila@southgenetics.com";
const CAP_USD = 0.75;
const args = new Set(process.argv.slice(2));

async function authorizer() {
  const [u] = await getDb().select().from(users).where(sql`lower(${users.email}) = ${AUTHORIZER_EMAIL}`);
  const actor = u ? await loadActorByAuthUserId(u.authUserId) : null;
  if (!actor) throw new Error("Actor autorizante no encontrado");
  return actor;
}

async function main() {
  const db = getDb();
  if (getEnv().AI_CONFIDENTIAL_PROCESSING_APPROVED) throw new Error("Flag global activo: detenido por política.");

  if (args.has("--authorize")) {
    const existing = await getBatchAiPurposeAuthorization(db, BATCH, "consolidation_validation");
    if (existing) console.log("Ya autorizado:", existing);
    else
      console.log(
        "Autorización registrada:",
        await authorizeBatchAiPurpose(await authorizer(), BATCH, "consolidation_validation", {
          purpose:
            "Validación IA de los 39 candidatos de consolidación semántica del lote HER2DX México (compatibilidad científica, propuestas para revisión humana). Sin aceptación automática, aprobación, publicación ni autorización comercial.",
          scope: `Texto de las fichas candidatas (y de consolidadas a ampliar) del lote ${BATCH} (HER2DX × MX). Modelo de chat configurado. Flag global AI_CONFIDENTIAL_PROCESSING_APPROVED sin cambios.`,
          confirm: true,
          maxCostUsd: CAP_USD,
          confirmedBy: "SouthGenetics (confirmación del cliente) · autorización de Product Management",
        }),
      );
  }

  if (args.has("--budget")) {
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, BATCH));
    const remaining = (await remainingBudgetUsd(BATCH, b!.aiBudgetUsd))!;
    if (Math.abs(remaining - CAP_USD) < 0.0005) console.log(`Restante ya es USD ${remaining.toFixed(4)}`);
    else {
      const next = Number((b!.aiBudgetUsd! + (CAP_USD - remaining)).toFixed(6));
      await setBatchAiBudget(await authorizer(), BATCH, {
        budgetUsd: next,
        reason: `PM autoriza validación IA de 39 candidatos: restante del lote llevado de USD ${remaining.toFixed(4)} a USD ${CAP_USD} (tope de la operación).`,
      });
      console.log(`Presupuesto del lote: ${b!.aiBudgetUsd} → ${next} (restante USD ${(await remainingBudgetUsd(BATCH, next))!.toFixed(4)})`);
    }
  }

  if (args.has("--preview")) {
    const p = await db.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION READ ONLY`);
      return computeSemanticPlan(tx, BATCH);
    });
    console.table({
      candidatos: p.candidates.length,
      costoEstimadoUsd: Number(p.estimatedCostUsd.toFixed(4)),
      entraUsd: Number(p.costWithinBudgetUsd.toFixed(4)),
      diferidos: p.deferredCandidates,
      restanteUsd: Number((p.remainingBudgetUsd ?? 0).toFixed(4)),
    });
  }

  let resumeResult: Record<string, unknown> = {};
  const resumeIdx = process.argv.indexOf("--resume");
  if (resumeIdx >= 0) {
    const { readFileSync } = await import("node:fs");
    const { createHash } = await import("node:crypto");
    const original = JSON.parse(readFileSync(process.argv[resumeIdx + 1]!, "utf8")) as { candidates: { key: string }[] };
    const groups = await db
      .select({ themeKey: cardConsolidationGroups.themeKey, status: cardConsolidationGroups.status })
      .from(cardConsolidationGroups)
      .where(and(eq(cardConsolidationGroups.batchId, BATCH), sql`${cardConsolidationGroups.themeKey} like 'sem:%'`));
    const statusOf = new Map(groups.map((g) => [g.themeKey, g.status]));
    const key = (k: string) => `sem:${createHash("sha1").update(k).digest("hex").slice(0, 16)}`;
    const pending = original.candidates.filter((c) => !["completed", "skipped"].includes(statusOf.get(key(c.key)) ?? ""));
    const resolved = original.candidates.length - pending.length;
    console.log(`Reanudación: ${original.candidates.length} originales · ${resolved} resueltos (no se reprocesan) · ${pending.length} pendientes`);
    resumeResult = { allowedKeys: pending.map((c) => c.key), reserveUsd: 0.02 };
    args.add("--validate");
  }

  if (args.has("--validate")) {
    const actor = await authorizer();
    const [job] = await db
      .insert(processingJobs)
      .values({
        organizationId: actor.organizationId,
        kind: "batch_consolidate",
        status: "running",
        createdById: actor.userId,
        maxAttempts: 1,
        result: { batchId: BATCH, mode: "semantic", ...resumeResult },
      })
      .returning();
    try {
      const r = await runSemanticConsolidation({ id: job!.id, organizationId: actor.organizationId, result: job!.result });
      await completeJob(job!.id, { ...r, decisions: undefined });
      console.log("Validación:", { ...r, decisions: undefined });
    } catch (e) {
      await db
        .update(processingJobs)
        .set({ status: "failed", lastError: (e instanceof Error ? e.message : String(e)).slice(0, 500) })
        .where(eq(processingJobs.id, job!.id));
      throw e;
    }
  }

  if (args.has("--report")) {
    const [run] = await db
      .select()
      .from(cardConsolidationRuns)
      .where(and(eq(cardConsolidationRuns.batchId, BATCH), sql`${cardConsolidationRuns.config}->>'mode' = 'semantic'`))
      .orderBy(desc(cardConsolidationRuns.createdAt))
      .limit(1);
    if (!run) return console.log("Sin ejecución semántica.");
    const jobId = (run.config as { jobId?: string }).jobId!;
    const groups = await db.select().from(cardConsolidationGroups).where(eq(cardConsolidationGroups.runId, run.id));
    const proposals = await db
      .select()
      .from(cardConsolidationProposals)
      .where(and(eq(cardConsolidationProposals.batchId, BATCH), sql`${cardConsolidationProposals.proposal}->>'pass' = 'semantic_v2'`));
    const [usage] = await db
      .select({
        calls: sql<number>`count(*)::int`,
        ok: sql<number>`count(*) filter (where ${aiInvocations.status} = 'succeeded')::int`,
        inp: sql<number>`coalesce(sum(${aiInvocations.inputTokens}),0)::int`,
        out: sql<number>`coalesce(sum(${aiInvocations.outputTokens}),0)::int`,
      })
      .from(aiInvocations)
      .where(eq(aiInvocations.processingJobId, jobId));
    const conflicts = await db
      .select()
      .from(knowledgeConflicts)
      .where(and(eq(knowledgeConflicts.batchId, BATCH), sql`${knowledgeConflicts.createdAt} >= ${run.createdAt}`));
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, BATCH));
    const queue = await computeBatchQueuePlan(db, BATCH);
    const byStatus = groups.reduce<Record<string, number>>((a, g) => ((a[g.status] = (a[g.status] ?? 0) + 1), a), {});
    const proposedCards = proposals.filter((p) => p.status === "proposed");
    const reduction = proposedCards.reduce(
      (a, p) => a + ((p.proposal as { mode?: string }).mode === "extend" ? p.sourceCardIds.length : p.sourceCardIds.length - 1),
      0,
    );
    console.log("Run", run.id, run.status);
    console.table(byStatus);
    console.table({
      llamadas: usage!.calls,
      exitosas: usage!.ok,
      tokensEntrada: usage!.inp,
      tokensSalida: usage!.out,
      costoRealUsd: Number(estimateCostUsd(usage!.inp, usage!.out).toFixed(4)),
      costoRegistradoRun: Number(run.recordedCostUsd.toFixed(4)),
      restanteLoteUsd: Number((await remainingBudgetUsd(BATCH, b!.aiBudgetUsd))!.toFixed(4)),
      propuestas: proposedCards.length,
      fichasEnPropuestas: proposedCards.reduce((a, p) => a + p.sourceCardIds.length, 0),
      conflictosNuevos: conflicts.length,
      colaHoy: queue.summary.queueAfter,
      colaSiSeAceptanTodas: queue.summary.queueAfter - reduction,
    });
    console.log("\nNo generaron propuesta:");
    for (const g of groups.filter((x) => x.status !== "completed")) console.log(` - [${g.status}] ${g.title.slice(0, 80)} :: ${g.lastError ?? ""}`);
    console.log("\nPropuestas:");
    for (const p of proposedCards) {
      const body = p.proposal as { mode?: string; relation?: string; extendsTitle?: string; usageSuggestionLabel?: string };
      console.log(` - [${body.mode}/${body.relation}] ${p.title.slice(0, 90)} · ${p.sourceCardIds.length} fichas${body.extendsTitle ? ` → ${body.extendsTitle.slice(0, 50)}` : ""} · ${body.usageSuggestionLabel ?? ""}`);
    }
    console.log("\nConflictos nuevos:");
    for (const c of conflicts) console.log(` - ${c.summary.slice(0, 160)}`);
  }
}

main()
  .catch((e) => {
    console.error("DETENIDO:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
