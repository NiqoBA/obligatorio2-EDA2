import "server-only";

import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db/client";
import {
  assessmentAnswers,
  assessmentAttempts,
  assessmentBlueprints,
  assessmentCompetencyScores,
  assessmentItems,
  competencies,
  competencyMastery,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { recordAudit } from "@/modules/audit/service";
import { overallScore, scoreCompetencies } from "./scoring";
import { visibleIn } from "@/modules/catalog/audience";
import { requireScope } from "@/modules/catalog/service";

type Meta = { ipAddress?: string | null; isDemo?: boolean };

/**
 * One diagnostic per visit: the market's own published blueprint wins over a base one; then the
 * oldest (insertion order, as before the multi-market migration) and the id as total order.
 */
const diagnosticPreference = [
  sql`(${assessmentBlueprints.scope} = 'markets') desc`,
  asc(assessmentBlueprints.createdAt),
  asc(assessmentBlueprints.id),
] as const;

async function loadPublishedBlueprint(
  db: Db,
  scope: { organizationId: string; productId: string; marketId: string },
) {
  const [bp] = await db
    .select()
    .from(assessmentBlueprints)
    .where(
      and(
        eq(assessmentBlueprints.organizationId, scope.organizationId),
        eq(assessmentBlueprints.productId, scope.productId),
        visibleIn(assessmentBlueprints, scope.marketId),
        eq(assessmentBlueprints.status, "published"),
        eq(assessmentBlueprints.kind, "diagnostic"),
      ),
    )
    .orderBy(...diagnosticPreference)
    .limit(1);
  if (!bp?.publishedVersionId) {
    throw new DomainError(
      "VALIDATION",
      "No hay un diagnóstico publicado para este producto y mercado. Un gerente debe publicar el blueprint.",
    );
  }
  const items = await db
    .select()
    .from(assessmentItems)
    .where(eq(assessmentItems.blueprintVersionId, bp.publishedVersionId))
    .orderBy(asc(assessmentItems.orderIndex), asc(assessmentItems.id));
  if (items.length === 0) {
    throw new DomainError("VALIDATION", "El diagnóstico publicado no tiene preguntas.");
  }
  return { blueprint: bp, versionId: bp.publishedVersionId, items };
}

/** Start or resume an in-progress diagnostic attempt. Idempotent on refresh. */
export async function startOrResumeDiagnostic(
  actor: Actor,
  input: { productId: string; marketId: string; isDemo?: boolean },
  meta: Meta = {},
) {
  requirePermission(actor, "learning:participate");
  await requireScope(actor, input);
  const isDemo = !!input.isDemo || !!meta.isDemo;
  const db = getDb();
  const { versionId, items, blueprint } = await loadPublishedBlueprint(db, {
    organizationId: actor.organizationId,
    productId: input.productId,
    marketId: input.marketId,
  });

  const [existing] = await db
    .select()
    .from(assessmentAttempts)
    .where(
      and(
        eq(assessmentAttempts.userId, actor.userId),
        eq(assessmentAttempts.blueprintVersionId, versionId),
        eq(assessmentAttempts.status, "in_progress"),
        eq(assessmentAttempts.isDemo, isDemo),
      ),
    )
    .orderBy(desc(assessmentAttempts.startedAt), asc(assessmentAttempts.id))
    .limit(1);

  if (existing) {
    return getAttemptDetail(actor, existing.id);
  }

  const itemOrder = items.map((i) => i.id);
  const [attempt] = await db
    .insert(assessmentAttempts)
    .values({
      organizationId: actor.organizationId,
      blueprintVersionId: versionId,
      userId: actor.userId,
      productId: input.productId,
      marketId: input.marketId,
      isDemo,
      itemOrder,
    })
    .returning();

  await db.insert(assessmentAnswers).values(
    items.map((i) => ({
      attemptId: attempt!.id,
      itemId: i.id,
      selectedOptionIds: [],
      skipped: false,
    })),
  );

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "diagnostic.started",
    entityType: "assessment_attempt",
    entityId: attempt!.id,
    metadata: { isDemo, blueprintId: blueprint.id },
    ipAddress: meta.ipAddress ?? null,
  });

  return getAttemptDetail(actor, attempt!.id);
}

export async function getAttemptDetail(actor: Actor, attemptId: string) {
  requirePermission(actor, "learning:participate");
  const db = getDb();
  const [attempt] = await db.select().from(assessmentAttempts).where(eq(assessmentAttempts.id, attemptId)).limit(1);
  if (!attempt || attempt.userId !== actor.userId) {
    throw new DomainError("NOT_FOUND", "Intento no encontrado");
  }
  requireMarketAccess(actor, attempt.marketId);

  const answers = await db.select().from(assessmentAnswers).where(eq(assessmentAnswers.attemptId, attemptId));
  const items = await db
    .select()
    .from(assessmentItems)
    .where(eq(assessmentItems.blueprintVersionId, attempt.blueprintVersionId))
    .orderBy(asc(assessmentItems.orderIndex), asc(assessmentItems.id));
  const comps = await db.select().from(competencies).where(eq(competencies.organizationId, actor.organizationId));
  const compName = Object.fromEntries(comps.map((c) => [c.id, c]));

  const order = attempt.itemOrder.length ? attempt.itemOrder : items.map((i) => i.id);
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  const ansBy = Object.fromEntries(answers.map((a) => [a.itemId, a]));

  const questions = order
    .map((id) => byId[id])
    .filter(Boolean)
    .map((item) => {
      const ans = ansBy[item!.id];
      return {
        id: item!.id,
        kind: item!.kind,
        prompt: item!.prompt,
        options: item!.options,
        competencyKey: compName[item!.competencyId]?.key ?? "unknown",
        competencyLabel: compName[item!.competencyId]?.label ?? "—",
        // Never expose scoring during an active attempt.
        answered: !!(ans?.answeredAt || ans?.skipped),
        selectedOptionIds: ans?.selectedOptionIds ?? [],
        freeText: ans?.freeText ?? null,
        skipped: ans?.skipped ?? false,
      };
    });

  let results = null;
  if (attempt.status === "completed") {
    const scores = await db
      .select()
      .from(assessmentCompetencyScores)
      .where(eq(assessmentCompetencyScores.attemptId, attemptId));
    results = {
      overall: attempt.overallScore,
      byCompetency: scores.map((s) => ({
        competencyId: s.competencyId,
        key: compName[s.competencyId]?.key,
        label: compName[s.competencyId]?.label,
        score: s.score,
        itemsAsked: s.itemsAsked,
        itemsCorrect: s.itemsCorrect,
        itemsUnanswered: s.itemsUnanswered,
        proposedMastery: s.proposedMastery,
      })),
    };
  }

  return {
    attemptId: attempt.id,
    status: attempt.status,
    isDemo: attempt.isDemo,
    productId: attempt.productId,
    marketId: attempt.marketId,
    questions,
    results,
    startedAt: attempt.startedAt,
    completedAt: attempt.completedAt,
  };
}

export const answerSchema = z.object({
  itemId: z.string().uuid(),
  selectedOptionIds: z.array(z.string()).default([]),
  freeText: z.string().max(4000).optional(),
  skip: z.boolean().optional(),
});

export async function answerDiagnosticItem(
  actor: Actor,
  attemptId: string,
  raw: z.input<typeof answerSchema>,
) {
  requirePermission(actor, "learning:participate");
  const input = answerSchema.parse(raw);
  const db = getDb();
  const detail = await getAttemptDetail(actor, attemptId);
  if (detail.status !== "in_progress") {
    throw new DomainError("VALIDATION", "Este intento ya finalizó");
  }
  const q = detail.questions.find((x) => x.id === input.itemId);
  if (!q) throw new DomainError("NOT_FOUND", "Pregunta no encontrada en este intento");

  await db
    .update(assessmentAnswers)
    .set({
      selectedOptionIds: input.skip ? [] : input.selectedOptionIds,
      freeText: input.skip ? null : (input.freeText ?? null),
      skipped: !!input.skip,
      answeredAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(assessmentAnswers.attemptId, attemptId), eq(assessmentAnswers.itemId, input.itemId)));

  return getAttemptDetail(actor, attemptId);
}

function gradeItem(
  item: typeof assessmentItems.$inferSelect,
  answer: typeof assessmentAnswers.$inferSelect,
): { isCorrect: boolean | null; unanswered: boolean } {
  if (answer.skipped || (!answer.answeredAt && answer.selectedOptionIds.length === 0 && !answer.freeText)) {
    return { isCorrect: null, unanswered: true };
  }
  const correct = item.scoring.correctOptionIds ?? [];
  if (item.kind === "multiple_choice" || item.kind === "clinical_case") {
    const ok = answer.selectedOptionIds.length === 1 && correct.includes(answer.selectedOptionIds[0]!);
    return { isCorrect: ok, unanswered: false };
  }
  if (item.kind === "multi_select") {
    const a = [...answer.selectedOptionIds].sort().join(",");
    const b = [...correct].sort().join(",");
    return { isCorrect: a === b && correct.length > 0, unanswered: false };
  }
  // short_answer: keyword heuristic only; incomplete if no keywords configured
  const keywords = item.scoring.keywords ?? [];
  if (!keywords.length || !answer.freeText?.trim()) {
    return { isCorrect: null, unanswered: !answer.freeText?.trim() };
  }
  const t = answer.freeText.toLowerCase();
  const hits = keywords.filter((k) => t.includes(k.toLowerCase())).length;
  return { isCorrect: hits >= Math.ceil(keywords.length / 2), unanswered: false };
}

/** Finish attempt: score, persist competency scores, update official mastery (non-demo only). */
export async function finishDiagnostic(actor: Actor, attemptId: string, meta: Meta = {}) {
  requirePermission(actor, "learning:participate");
  const db = getDb();

  await db.transaction(async (tx) => {
    const [attempt] = await tx.select().from(assessmentAttempts).where(eq(assessmentAttempts.id, attemptId)).limit(1);
    if (!attempt || attempt.userId !== actor.userId) throw new DomainError("NOT_FOUND", "Intento no encontrado");
    if (attempt.status === "completed") return;
    requireMarketAccess(actor, attempt.marketId);

    const items = await tx
      .select()
      .from(assessmentItems)
      .where(eq(assessmentItems.blueprintVersionId, attempt.blueprintVersionId));
    const answers = await tx.select().from(assessmentAnswers).where(eq(assessmentAnswers.attemptId, attemptId));
    const ansBy = Object.fromEntries(answers.map((a) => [a.itemId, a]));

    const scored = items.map((item) => {
      const ans = ansBy[item.id] ?? {
        skipped: true,
        selectedOptionIds: [] as string[],
        freeText: null,
        answeredAt: null,
      };
      const g = gradeItem(item, ans as typeof assessmentAnswers.$inferSelect);
      return { competencyId: item.competencyId, ...g };
    });

    // Persist per-item correctness
    for (const item of items) {
      const ans = ansBy[item.id];
      if (!ans) continue;
      const g = gradeItem(item, ans);
      await tx
        .update(assessmentAnswers)
        .set({ isCorrect: g.unanswered ? null : g.isCorrect, skipped: g.unanswered || ans.skipped })
        .where(eq(assessmentAnswers.id, ans.id));
    }

    const byComp = scoreCompetencies(scored);
    const overall = overallScore(byComp);

    await tx.delete(assessmentCompetencyScores).where(eq(assessmentCompetencyScores.attemptId, attemptId));
    if (byComp.length) {
      await tx.insert(assessmentCompetencyScores).values(
        byComp.map((c) => ({
          attemptId,
          competencyId: c.competencyId,
          score: c.score,
          itemsAsked: c.itemsAsked,
          itemsCorrect: c.itemsCorrect,
          itemsUnanswered: c.itemsUnanswered,
          proposedMastery: c.proposedMastery,
        })),
      );
    }

    await tx
      .update(assessmentAttempts)
      .set({ status: "completed", completedAt: new Date(), overallScore: overall, updatedAt: new Date() })
      .where(eq(assessmentAttempts.id, attemptId));

    // Official mastery only for non-demo attempts
    if (!attempt.isDemo) {
      for (const c of byComp) {
        if (c.proposedMastery === "not_assessed") continue;
        const [existing] = await tx
          .select()
          .from(competencyMastery)
          .where(
            and(
              eq(competencyMastery.userId, actor.userId),
              eq(competencyMastery.competencyId, c.competencyId),
              eq(competencyMastery.productId, attempt.productId),
              eq(competencyMastery.marketId, attempt.marketId),
              eq(competencyMastery.isDemo, false),
            ),
          )
          .limit(1);
        if (existing) {
          await tx
            .update(competencyMastery)
            .set({ state: c.proposedMastery, updatedAt: new Date() })
            .where(eq(competencyMastery.id, existing.id));
        } else {
          await tx.insert(competencyMastery).values({
            organizationId: actor.organizationId,
            userId: actor.userId,
            competencyId: c.competencyId,
            productId: attempt.productId,
            marketId: attempt.marketId,
            state: c.proposedMastery,
            isDemo: false,
          });
        }
      }
    }

    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "diagnostic.completed",
      entityType: "assessment_attempt",
      entityId: attemptId,
      metadata: { overall, isDemo: attempt.isDemo },
      ipAddress: meta.ipAddress ?? null,
    });
  });

  return getAttemptDetail(actor, attemptId);
}

export async function listPublishedDiagnostic(
  actor: Actor,
  scope: { productId: string; marketId: string },
) {
  requirePermission(actor, "learning:participate");
  requireMarketAccess(actor, scope.marketId);
  const db = getDb();
  const [bp] = await db
    .select()
    .from(assessmentBlueprints)
    .where(
      and(
        eq(assessmentBlueprints.organizationId, actor.organizationId),
        eq(assessmentBlueprints.productId, scope.productId),
        visibleIn(assessmentBlueprints, scope.marketId),
        eq(assessmentBlueprints.status, "published"),
      ),
    )
    .orderBy(...diagnosticPreference)
    .limit(1);
  return bp ?? null;
}

/** Latest in-progress or completed attempt for scope + demo flag (idempotent UI load). */
export async function getLatestAttempt(
  actor: Actor,
  scope: { productId: string; marketId: string; isDemo?: boolean },
) {
  requirePermission(actor, "learning:participate");
  requireMarketAccess(actor, scope.marketId);
  const isDemo = !!scope.isDemo;
  const db = getDb();
  const [row] = await db
    .select()
    .from(assessmentAttempts)
    .where(
      and(
        eq(assessmentAttempts.userId, actor.userId),
        eq(assessmentAttempts.productId, scope.productId),
        eq(assessmentAttempts.marketId, scope.marketId),
        eq(assessmentAttempts.isDemo, isDemo),
      ),
    )
    .orderBy(desc(assessmentAttempts.startedAt), asc(assessmentAttempts.id))
    .limit(1);
  if (!row) return null;
  return getAttemptDetail(actor, row.id);
}
