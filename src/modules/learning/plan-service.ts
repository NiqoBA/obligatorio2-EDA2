import "server-only";

import { cache } from "react";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  competencies,
  competencyMastery,
  learningObjectives,
  learningPhases,
  learningPlans,
  learningPrograms,
  objectiveProgress,
} from "@/db/schema";
import { preferOwnMarket, visibleIn } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { needsDeepWork } from "./mastery-rules";
import { requireScope } from "@/modules/catalog/service";

type Meta = { ipAddress?: string | null };

export const createPlanSchema = z.object({
  productId: z.string().uuid(),
  marketId: z.string().uuid(),
  route: z.enum(["personalized", "from_scratch"]),
  diagnosticAttemptId: z.string().uuid().optional(),
  isDemo: z.boolean().optional(),
});

async function loadPublishedProgram(actor: Actor, productId: string, marketId: string) {
  const db = getDb();
  const [prog] = await db
    .select()
    .from(learningPrograms)
    .where(
      and(
        eq(learningPrograms.organizationId, actor.organizationId),
        eq(learningPrograms.productId, productId),
        visibleIn(learningPrograms, marketId),
        eq(learningPrograms.status, "published"),
      ),
    )
    .orderBy(...preferOwnMarket(learningPrograms))
    .limit(1);
  if (!prog?.publishedVersionId) {
    throw new DomainError(
      "VALIDATION",
      "No hay un programa de capacitación publicado para este producto y mercado.",
    );
  }
  const phases = await db
    .select()
    .from(learningPhases)
    .where(eq(learningPhases.programVersionId, prog.publishedVersionId))
    .orderBy(asc(learningPhases.orderIndex), asc(learningPhases.id));
  const objectives = [];
  for (const ph of phases) {
    const objs = await db
      .select()
      .from(learningObjectives)
      .where(eq(learningObjectives.phaseId, ph.id))
      .orderBy(asc(learningObjectives.orderIndex), asc(learningObjectives.id));
    objectives.push(...objs.map((o) => ({ ...o, phaseOrder: ph.orderIndex, phaseTitle: ph.title })));
  }
  return { program: prog, versionId: prog.publishedVersionId, phases, objectives };
}

/** Build a persistent learning plan. Does not wipe diagnostic results when choosing from_scratch. */
export async function createLearningPlan(actor: Actor, raw: z.input<typeof createPlanSchema>, meta: Meta = {}) {
  requirePermission(actor, "learning:participate");
  const input = createPlanSchema.parse(raw);
  await requireScope(actor, input);
  const isDemo = !!input.isDemo;
  const db = getDb();
  const { versionId, objectives } = await loadPublishedProgram(actor, input.productId, input.marketId);

  const masteryRows = await db
    .select()
    .from(competencyMastery)
    .where(
      and(
        eq(competencyMastery.userId, actor.userId),
        eq(competencyMastery.productId, input.productId),
        eq(competencyMastery.marketId, input.marketId),
        eq(competencyMastery.isDemo, isDemo),
      ),
    );
  const masteryByComp = Object.fromEntries(masteryRows.map((m) => [m.competencyId, m.state]));

  let queue: string[];
  if (input.route === "from_scratch") {
    queue = objectives.filter((o) => o.contentBacked || o.phaseOrder === 0).map((o) => o.id);
  } else {
    // Personalized: content-backed objectives that need deep work, plus phase 0 check items.
    queue = [];
    for (const o of objectives) {
      if (o.phaseOrder === 0) {
        queue.push(o.id);
        continue;
      }
      if (!o.contentBacked) continue;
      const state = o.competencyId ? masteryByComp[o.competencyId] ?? "not_assessed" : "not_assessed";
      if (needsDeepWork(state)) queue.push(o.id);
      else queue.push(o.id); // still queued for brief check; progress marks skipped_check later
    }
  }
  if (queue.length === 0) {
    // Fall back to phase 0 template objectives so the coach has somewhere to start.
    queue = objectives.filter((o) => o.phaseOrder === 0).map((o) => o.id);
  }
  if (queue.length === 0) {
    throw new DomainError(
      "VALIDATION",
      "El programa no tiene objetivos disponibles. Publicá un programa con al menos la Fase 0 o vinculá fichas aprobadas.",
    );
  }

  const planId = await db.transaction(async (tx) => {
    // Supersede prior active plans for same scope/demo flag
    const prior = await tx
      .select()
      .from(learningPlans)
      .where(
        and(
          eq(learningPlans.userId, actor.userId),
          eq(learningPlans.productId, input.productId),
          eq(learningPlans.marketId, input.marketId),
          eq(learningPlans.status, "active"),
          eq(learningPlans.isDemo, isDemo),
        ),
      );
    for (const p of prior) {
      await tx.update(learningPlans).set({ status: "superseded", updatedAt: new Date() }).where(eq(learningPlans.id, p.id));
    }

    const [plan] = await tx
      .insert(learningPlans)
      .values({
        organizationId: actor.organizationId,
        userId: actor.userId,
        programVersionId: versionId,
        productId: input.productId,
        marketId: input.marketId,
        diagnosticAttemptId: input.diagnosticAttemptId ?? null,
        route: input.route,
        isDemo,
        objectiveQueue: queue,
        currentObjectiveId: queue[0]!,
      })
      .returning();

    await tx.insert(objectiveProgress).values(
      queue.map((objectiveId) => ({
        planId: plan!.id,
        objectiveId,
        state: objectiveId === queue[0] ? "in_progress" : "pending",
      })),
    );

    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "learning_plan.created",
      entityType: "learning_plan",
      entityId: plan!.id,
      metadata: { route: input.route, isDemo, objectives: queue.length },
      ipAddress: meta.ipAddress ?? null,
    });

    return plan!.id;
  });

  return getPlan(actor, planId);
}

export async function getPlan(actor: Actor, planId: string) {
  requirePermission(actor, "learning:participate");
  const [plan] = await getDb()
    .select()
    .from(learningPlans)
    .where(eq(learningPlans.id, planId))
    .limit(1);
  if (!plan || plan.userId !== actor.userId)
    throw new DomainError("NOT_FOUND", "Plan no encontrado");
  requireMarketAccess(actor, plan.marketId);
  return buildPlanView(plan);
}

type PlanRow = typeof learningPlans.$inferSelect;

/**
 * Read-only projection of a plan row the caller already authorized. All lookups are independent,
 * so they run in parallel (one round-trip) instead of one query per queued objective.
 */
async function buildPlanView(plan: PlanRow) {
  const db = getDb();
  const objectiveIds = [
    ...new Set([
      ...plan.objectiveQueue,
      ...(plan.currentObjectiveId ? [plan.currentObjectiveId] : []),
    ]),
  ];
  const [progress, objectiveRows, versionPhases, [program]] = await Promise.all(
    [
      db
        .select()
        .from(objectiveProgress)
        .where(eq(objectiveProgress.planId, plan.id)),
      objectiveIds.length
        ? db
            .select()
            .from(learningObjectives)
            .where(inArray(learningObjectives.id, objectiveIds))
        : [],
      // Read-only projection for the UI: phase of each objective and the phases of the plan's version.
      plan.programVersionId
        ? db
            .select({
              id: learningPhases.id,
              orderIndex: learningPhases.orderIndex,
              code: learningPhases.code,
              title: learningPhases.title,
            })
            .from(learningPhases)
            .where(eq(learningPhases.programVersionId, plan.programVersionId))
            .orderBy(asc(learningPhases.orderIndex), asc(learningPhases.id))
        : [],
      // A newer program version may have been published after this plan was created. The plan keeps
      // its version (and progress); the representative can create a new plan to switch.
      db
        .select({ publishedVersionId: learningPrograms.publishedVersionId })
        .from(learningPrograms)
        .where(
          and(
            eq(learningPrograms.organizationId, plan.organizationId),
            eq(learningPrograms.productId, plan.productId),
            visibleIn(learningPrograms, plan.marketId),
            eq(learningPrograms.status, "published"),
          ),
        )
        .orderBy(...preferOwnMarket(learningPrograms))
        .limit(1),
    ],
  );
  const objectiveById = new Map(objectiveRows.map((o) => [o.id, o]));
  // Keep the queue order (and skip ids that no longer exist), exactly as the per-id lookups did.
  const objs = plan.objectiveQueue.flatMap((id) => objectiveById.get(id) ?? []);
  const phaseById = new Map(versionPhases.map((p) => [p.id, p]));
  const current = plan.currentObjectiveId
    ? (objectiveById.get(plan.currentObjectiveId) ?? null)
    : null;

  return {
    id: plan.id,
    route: plan.route,
    status: plan.status,
    programVersionId: plan.programVersionId,
    newerProgramVersionAvailable:
      !!program?.publishedVersionId &&
      program.publishedVersionId !== plan.programVersionId,
    isDemo: plan.isDemo,
    productId: plan.productId,
    marketId: plan.marketId,
    diagnosticAttemptId: plan.diagnosticAttemptId,
    currentObjective: current
      ? {
          id: current.id,
          code: current.code,
          title: current.title,
          description: current.description,
        }
      : null,
    objectives: objs.map((o) => {
      const p = progress.find((x) => x.objectiveId === o.id);
      const ph = phaseById.get(o.phaseId);
      return {
        id: o.id,
        code: o.code,
        title: o.title,
        state: p?.state ?? "pending",
        contentBacked: o.contentBacked,
        phaseOrder: ph?.orderIndex ?? null,
        phaseTitle: ph?.title ?? null,
      };
    }),
    phases: versionPhases.map((p) => ({
      orderIndex: p.orderIndex,
      code: p.code,
      title: p.title,
    })),
  };
}

/**
 * Active plan row for user × product × market × demo flag. Memoized per request (React cache,
 * primitive keys) so the page and the services it calls share one query.
 */
const activePlanRow = cache(
  async (
    userId: string,
    productId: string,
    marketId: string,
    isDemo: boolean,
  ): Promise<PlanRow | null> => {
    const [plan] = await getDb()
      .select()
      .from(learningPlans)
      .where(
        and(
          eq(learningPlans.userId, userId),
          eq(learningPlans.productId, productId),
          eq(learningPlans.marketId, marketId),
          eq(learningPlans.status, "active"),
          eq(learningPlans.isDemo, isDemo),
        ),
      )
      .limit(1);
    return plan ?? null;
  },
);

/** Active plan row (permission-checked) for services that need its versioning fields. */
export async function getActivePlanRow(
  actor: Actor,
  scope: { productId: string; marketId: string; isDemo?: boolean },
): Promise<PlanRow | null> {
  requirePermission(actor, "learning:participate");
  requireMarketAccess(actor, scope.marketId);
  return activePlanRow(
    actor.userId,
    scope.productId,
    scope.marketId,
    !!scope.isDemo,
  );
}

/** Project an already-authorized plan row (from getActivePlanRow). */
export const planViewFromRow = buildPlanView;

export async function getActivePlan(
  actor: Actor,
  scope: { productId: string; marketId: string; isDemo?: boolean },
) {
  const row = await getActivePlanRow(actor, scope);
  return row ? buildPlanView(row) : null;
}

/** Next eligible objective — decided by backend queue, not the LLM. */
export async function advanceToNextObjective(actor: Actor, planId: string) {
  requirePermission(actor, "learning:participate");
  const plan = await getPlan(actor, planId);
  const db = getDb();
  const currentId = plan.currentObjective?.id;
  if (currentId) {
    await db
      .update(objectiveProgress)
      .set({ state: "completed", completedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(objectiveProgress.planId, planId), eq(objectiveProgress.objectiveId, currentId)));
  }
  const nextPending = plan.objectives.find((o) => o.state === "pending");
  const target = nextPending ?? null;
  await db
    .update(learningPlans)
    .set({
      currentObjectiveId: target?.id ?? null,
      status: target ? "active" : "completed",
      updatedAt: new Date(),
    })
    .where(eq(learningPlans.id, planId));
  if (target) {
    await db
      .update(objectiveProgress)
      .set({ state: "in_progress", updatedAt: new Date() })
      .where(and(eq(objectiveProgress.planId, planId), eq(objectiveProgress.objectiveId, target.id)));
  }
  return getPlan(actor, planId);
}

export async function getProgressSummary(
  actor: Actor,
  scope: { productId: string; marketId: string; isDemo?: boolean },
) {
  requirePermission(actor, "learning:participate");
  requireMarketAccess(actor, scope.marketId);
  const db = getDb();
  const isDemo = !!scope.isDemo;
  // Plan and mastery are independent reads: one parallel round-trip.
  const [plan, mastery] = await Promise.all([
    getActivePlan(actor, { ...scope, isDemo }),
    db
      .select({
        competencyId: competencyMastery.competencyId,
        state: competencyMastery.state,
        key: competencies.key,
        label: competencies.label,
        kind: competencies.kind,
      })
      .from(competencyMastery)
      .innerJoin(competencies, eq(competencies.id, competencyMastery.competencyId))
      .where(
        and(
          eq(competencyMastery.userId, actor.userId),
          eq(competencyMastery.productId, scope.productId),
          eq(competencyMastery.marketId, scope.marketId),
          eq(competencyMastery.isDemo, isDemo),
        ),
      ),
  ]);
  return { plan, mastery };
}
