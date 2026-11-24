import "server-only";

import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  importBatches,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
} from "@/db/schema";
import { overlapsAudience, requireAudienceWrite } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { generateStructured } from "@/modules/ai/registry";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { enqueueJob } from "@/modules/processing/jobs";
import { kickJobs } from "@/modules/processing/runner";

const conflictSchema = z.object({
  conflicts: z
    .array(
      z.object({
        kind: z.enum([
          "different_figures",
          "different_population",
          "indication_mismatch",
          "outdated_vs_newer",
          "commercial_exceeds_evidence",
          "cross_market_terms",
          "methodological_difference",
          "other",
        ]),
        summary: z.string(),
        explanation: z.string(),
        claimA: z.string(),
        claimB: z.string(),
        sourceCardVersionIds: z.array(z.string().uuid()).min(1).max(6),
        isRealContradiction: z.boolean(),
      }),
    )
    .max(30),
});

export async function enqueueConflictScan(actor: Actor, batchId: string, meta: { ipAddress?: string | null } = {}) {
  requirePermission(actor, "cards:edit");
  const db = getDb();
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch || batch.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Lote no encontrado");
  await requireAudienceWrite(actor, batch);

  const job = await enqueueJob(db, {
    organizationId: actor.organizationId,
    kind: "batch_conflict_scan",
    createdById: actor.userId,
    maxAttempts: 2,
  });
  const { processingJobs } = await import("@/db/schema");
  await db.update(processingJobs).set({ result: { batchId } }).where(eq(processingJobs.id, job.id));
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "import_batch.conflict_scan_queued",
    entityType: "import_batch",
    entityId: batchId,
    marketId: batch.marketId,
    metadata: { jobId: job.id },
    ipAddress: meta.ipAddress ?? null,
  });
  kickJobs();
  return { jobId: job.id };
}

export async function runConflictScan(job: {
  id: string;
  organizationId: string;
  result?: Record<string, unknown> | null;
}): Promise<Record<string, unknown>> {
  const db = getDb();
  const batchId = String(job.result?.batchId ?? "");
  if (!batchId) throw new DomainError("VALIDATION", "Sin batchId");
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch) throw new DomainError("NOT_FOUND", "Lote no encontrado");

  const cards = await db
    .select({
      versionId: knowledgeCardVersions.id,
      title: knowledgeCardVersions.title,
      mainConcept: knowledgeCardVersions.mainConcept,
      keyPoints: knowledgeCardVersions.keyPoints,
      limitations: knowledgeCardVersions.limitations,
      advanced: knowledgeCardVersions.advancedExplanation,
      contentType: knowledgeCardVersions.contentType,
      usage: knowledgeCardVersions.usageClassification,
    })
    .from(knowledgeCards)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
    .where(
      and(
        eq(knowledgeCards.organizationId, batch.organizationId),
        eq(knowledgeCards.productId, batch.productId),
        overlapsAudience(knowledgeCards, batch),
        isNull(knowledgeCards.archivedAt),
        inArray(knowledgeCardVersions.status, ["pending_review", "draft", "approved"]),
      ),
    )
    .limit(60);

  if (cards.length < 2) return { conflicts: 0 };

  const { data } = await generateStructured(
    {
      system: `Detectás posibles conflictos entre fichas educativas.
Distinguí contradicción real vs diferencia metodológica/de alcance (isRealContradiction=false para metodológicas).
No resuelvas los conflictos: marcá cuál es cuál. No inventes cifras.
Tipos: different_figures = cifras distintas; different_population = segmento o público distinto; indication_mismatch = alcance o uso distinto; outdated_vs_newer = versión anterior vs nueva; commercial_exceeds_evidence = un mensaje comercial dice más que el material de respaldo; cross_market_terms = condiciones de otro mercado; methodological_difference = diferencia de método o de medición; other = otro.`,
      user: JSON.stringify({ cards }),
      schema: conflictSchema,
    },
    { purpose: "knowledge_conflict_scan", organizationId: batch.organizationId, processingJobId: job.id },
  );

  let n = 0;
  for (const c of data.conflicts) {
    await db.insert(knowledgeConflicts).values({
      organizationId: batch.organizationId,
      batchId,
      productId: batch.productId,
      marketId: batch.marketId,
      kind: c.kind,
      summary: c.summary,
      explanation: `${c.isRealContradiction ? "[contradicción potencial] " : "[diferencia metodológica/alcance] "}${c.explanation}`,
      claimA: c.claimA,
      claimB: c.claimB,
      sourceCardVersionIds: c.sourceCardVersionIds,
      status: "open",
    });
    n++;
  }
  return { conflicts: n };
}

export async function resolveConflict(
  actor: Actor,
  conflictId: string,
  input: { status: "resolved" | "dismissed"; resolution: string },
  meta: { ipAddress?: string | null } = {},
) {
  requirePermission(actor, "cards:review");
  const db = getDb();
  const [row] = await db.select().from(knowledgeConflicts).where(eq(knowledgeConflicts.id, conflictId)).limit(1);
  if (!row || row.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Conflicto no encontrado");
  requireMarketAccess(actor, row.marketId);

  await db
    .update(knowledgeConflicts)
    .set({
      status: input.status,
      resolution: input.resolution,
      resolvedById: actor.userId,
      resolvedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(knowledgeConflicts.id, conflictId));

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "knowledge_conflict.resolved",
    entityType: "knowledge_conflict",
    entityId: conflictId,
    marketId: row.marketId,
    metadata: input,
    ipAddress: meta.ipAddress ?? null,
  });
  return { id: conflictId };
}
