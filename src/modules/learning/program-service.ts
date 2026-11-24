import "server-only";

import { isPlanDraft } from "@/modules/plan/draft";
import { and, asc, desc, eq, getTableColumns, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  auditLogs,
  competencies,
  curriculumProposals,
  knowledgeCardVersions,
  knowledgeCards,
  learningObjectives,
  learningPhases,
  learningPlans,
  learningProgramVersions,
  learningPrograms,
  objectiveCardLinks,
  objectivePrerequisites,
} from "@/db/schema";
import type { ContentScope } from "@/db/schema/_shared";
import { coversAudience, ownMarketOnly, requireAudienceAccess, requireAudienceWrite, visibleIn } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { productSlug } from "@/lib/product-slug";
import { requireScope } from "@/modules/catalog/service";

type Meta = { ipAddress?: string | null };

export async function listPrograms(
  actor: Actor,
  scope: { productId: string; marketId: string },
) {
  requirePermission(actor, "learning:manage");
  requireMarketAccess(actor, scope.marketId);
  return getDb()
    .select()
    .from(learningPrograms)
    .where(
      and(
        eq(learningPrograms.organizationId, actor.organizationId),
        eq(learningPrograms.productId, scope.productId),
        visibleIn(learningPrograms, scope.marketId),
      ),
    )
    .orderBy(desc(learningPrograms.updatedAt), asc(learningPrograms.id));
}

export async function getProgramDetail(actor: Actor, programId: string) {
  requirePermission(actor, "learning:manage");
  const db = getDb();
  const [prog] = await db.select().from(learningPrograms).where(eq(learningPrograms.id, programId)).limit(1);
  if (!prog || prog.organizationId !== actor.organizationId) {
    throw new DomainError("NOT_FOUND", "Programa no encontrado");
  }
  await requireAudienceAccess(actor, prog);
  const versions = await db
    .select()
    .from(learningProgramVersions)
    .where(eq(learningProgramVersions.programId, programId))
    .orderBy(desc(learningProgramVersions.versionNumber), asc(learningProgramVersions.id));
  const versionId = prog.publishedVersionId ?? versions[0]?.id;
  const phases: {
    id: string;
    orderIndex: number;
    code: string;
    title: string;
    description: string | null;
    isTemplate: boolean;
    objectives: {
      id: string;
      code: string;
      title: string;
      description: string | null;
      contentBacked: boolean;
      difficulty: string;
      cardLinks: number;
    }[];
  }[] = [];
  if (versionId) {
    // Phases, their objectives and link counts in one parallel round-trip (was one query per
    // phase and per objective).
    const [ph, allObjs, linkCounts] = await Promise.all([
      db
        .select()
        .from(learningPhases)
        .where(eq(learningPhases.programVersionId, versionId))
        .orderBy(asc(learningPhases.orderIndex), asc(learningPhases.id)),
      db
        .select(getTableColumns(learningObjectives))
        .from(learningObjectives)
        .innerJoin(learningPhases, eq(learningPhases.id, learningObjectives.phaseId))
        .where(eq(learningPhases.programVersionId, versionId))
        .orderBy(asc(learningObjectives.orderIndex), asc(learningObjectives.id)),
      db
        .select({ objectiveId: objectiveCardLinks.objectiveId, n: sql<number>`count(*)`.mapWith(Number) })
        .from(objectiveCardLinks)
        .innerJoin(learningObjectives, eq(learningObjectives.id, objectiveCardLinks.objectiveId))
        .innerJoin(learningPhases, eq(learningPhases.id, learningObjectives.phaseId))
        .where(eq(learningPhases.programVersionId, versionId))
        .groupBy(objectiveCardLinks.objectiveId),
    ]);
    const linksByObjective = new Map(linkCounts.map((l) => [l.objectiveId, l.n]));
    for (const p of ph) {
      const objs = allObjs.filter((o) => o.phaseId === p.id);
      const withLinks = [];
      for (const o of objs) {
        withLinks.push({
          id: o.id,
          code: o.code,
          title: o.title,
          description: o.description,
          contentBacked: o.contentBacked,
          difficulty: o.difficulty,
          cardLinks: linksByObjective.get(o.id) ?? 0,
        });
      }
      phases.push({
        id: p.id,
        orderIndex: p.orderIndex,
        code: p.code,
        title: p.title,
        description: p.description,
        isTemplate: p.isTemplate,
        objectives: withLinks,
      });
    }
  }
  return { program: prog, versions, phases, gaps: phases.flatMap((p) => p.objectives.filter((o) => !o.contentBacked && p.orderIndex > 0)) };
}

export const updateObjectiveSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  description: z.string().max(4000).optional(),
  difficulty: z.enum(["basic", "intermediate", "advanced"]).optional(),
  orderIndex: z.number().int().min(0).optional(),
});

export async function updateObjective(
  actor: Actor,
  objectiveId: string,
  raw: z.input<typeof updateObjectiveSchema>,
  meta: Meta = {},
) {
  requirePermission(actor, "learning:manage");
  const input = updateObjectiveSchema.parse(raw);
  const db = getDb();
  const [obj] = await db.select().from(learningObjectives).where(eq(learningObjectives.id, objectiveId)).limit(1);
  if (!obj) throw new DomainError("NOT_FOUND", "Objetivo no encontrado");
  const [phase] = await db.select().from(learningPhases).where(eq(learningPhases.id, obj.phaseId)).limit(1);
  const [ver] = phase
    ? await db.select().from(learningProgramVersions).where(eq(learningProgramVersions.id, phase.programVersionId)).limit(1)
    : [null];
  if (!ver || ver.status === "published") {
    throw new DomainError("VALIDATION", "Solo se editan objetivos de versiones en borrador. Creá una nueva versión.");
  }
  const [prog] = await db.select().from(learningPrograms).where(eq(learningPrograms.id, ver.programId)).limit(1);
  if (!prog || prog.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Programa no encontrado");
  await requireAudienceWrite(actor, prog);

  await db
    .update(learningObjectives)
    .set({
      ...(input.title != null ? { title: input.title } : {}),
      ...(input.description != null ? { description: input.description } : {}),
      ...(input.difficulty != null ? { difficulty: input.difficulty } : {}),
      ...(input.orderIndex != null ? { orderIndex: input.orderIndex } : {}),
      updatedAt: new Date(),
    })
    .where(eq(learningObjectives.id, objectiveId));

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "learning_objective.updated",
    entityType: "learning_objective",
    entityId: objectiveId,
    metadata: input,
    ipAddress: meta.ipAddress ?? null,
  });
  return getProgramDetail(actor, prog.id);
}

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/** Archive the previous published version (kept for history) and publish `versionId`. */
async function publishVersionTx(
  tx: Tx,
  actor: Actor,
  prog: typeof learningPrograms.$inferSelect,
  ver: typeof learningProgramVersions.$inferSelect,
  meta: Meta,
  extraAudit: Record<string, unknown> = {},
) {
  if (prog.publishedVersionId && prog.publishedVersionId !== ver.id) {
    await tx
      .update(learningProgramVersions)
      .set({ status: "archived", updatedAt: new Date() })
      .where(eq(learningProgramVersions.id, prog.publishedVersionId));
  }
  await tx
    .update(learningProgramVersions)
    .set({ status: "published", publishedAt: new Date(), publishedById: actor.userId, updatedAt: new Date() })
    .where(eq(learningProgramVersions.id, ver.id));
  await tx
    .update(learningPrograms)
    .set({ status: "published", publishedVersionId: ver.id, updatedAt: new Date() })
    .where(eq(learningPrograms.id, prog.id));
  await recordAudit(tx, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "learning_program.published",
    entityType: "learning_program",
    entityId: prog.id,
    marketId: prog.marketId,
    metadata: { versionId: ver.id, versionNumber: ver.versionNumber, previousVersionId: prog.publishedVersionId, ...extraAudit },
    ipAddress: meta.ipAddress ?? null,
  });
}

/** Publish a draft version. Does not mutate prior published versions (sessions keep their version id). */
export async function publishProgramVersion(
  actor: Actor,
  programId: string,
  versionId: string,
  meta: Meta = {},
) {
  requirePermission(actor, "learning:publish");
  const db = getDb();
  const [prog] = await db.select().from(learningPrograms).where(eq(learningPrograms.id, programId)).limit(1);
  if (!prog || prog.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Programa no encontrado");
  await requireAudienceWrite(actor, prog);
  const [ver] = await db
    .select()
    .from(learningProgramVersions)
    .where(and(eq(learningProgramVersions.id, versionId), eq(learningProgramVersions.programId, programId)))
    .limit(1);
  if (!ver) throw new DomainError("NOT_FOUND", "Versión no encontrada");

  await db.transaction((tx) => publishVersionTx(tx, actor, prog, ver, meta));
  return getProgramDetail(actor, programId);
}

type ProposalObjective = {
  phaseCode: string;
  code: string;
  title: string;
  description: string;
  competencyKey: string;
  difficulty: "basic" | "intermediate" | "advanced";
  prerequisiteCodes?: string[];
  cardIds?: string[];
};

/** Cards that may back an objective right now: approved, published, in force, same scope. */
async function linkableCards(
  db: Tx | ReturnType<typeof getDb>,
  actor: Actor,
  prog: { productId: string; marketId: string; scope?: ContentScope; audienceMarketIds?: string[] },
  cardIds: string[],
) {
  if (cardIds.length === 0) return new Map<string, string>();
  // A proposal without a program yet publishes into its market's own program (audience = that market).
  const target = prog.scope ? { scope: prog.scope, audienceMarketIds: prog.audienceMarketIds ?? [] } : { scope: "markets" as const, audienceMarketIds: [prog.marketId] };
  const rows = await db
    .select({ cardId: knowledgeCards.id, versionId: knowledgeCards.publishedVersionId })
    .from(knowledgeCards)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.publishedVersionId))
    .where(
      and(
        inArray(knowledgeCards.id, cardIds),
        eq(knowledgeCards.organizationId, actor.organizationId),
        eq(knowledgeCards.productId, prog.productId),
        coversAudience(knowledgeCards, target),
        isNull(knowledgeCards.archivedAt),
        eq(knowledgeCardVersions.status, "approved"),
        isNull(knowledgeCardVersions.invalidatedAt),
        gt(knowledgeCardVersions.expiresAt, new Date()),
      ),
    );
  return new Map(rows.map((r) => [r.cardId, r.versionId!]));
}

/** What publishing a curriculum proposal would produce (read-only; shown before confirming). */
export async function previewCurriculumPublication(actor: Actor, proposalId: string) {
  requirePermission(actor, "learning:manage");
  const db = getDb();
  const [row] = await db.select().from(curriculumProposals).where(eq(curriculumProposals.id, proposalId)).limit(1);
  if (!row || row.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Propuesta no encontrada");
  requireMarketAccess(actor, row.marketId);
  const prog = await resolveProgram(db, actor, row);
  const objectives = ((row.proposal as { objectives?: ProposalObjective[] }).objectives ?? []) as ProposalObjective[];
  const cardIds = [...new Set(objectives.flatMap((o) => o.cardIds ?? []))];
  // Without a program yet (new product × market) the cards are checked against the proposal's scope.
  const linkable = await linkableCards(db, actor, prog ?? row, cardIds);
  const versions = prog
    ? await db.select().from(learningProgramVersions).where(eq(learningProgramVersions.programId, prog.id))
    : [];
  const [publishedAudit] = await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "learning_program.published"), sql`${auditLogs.metadata}->>'proposalId' = ${proposalId}`))
    .orderBy(desc(auditLogs.createdAt), asc(auditLogs.id))
    .limit(1);
  const activePlans = prog?.publishedVersionId
    ? (
        await db
          .select({ id: learningPlans.id })
          .from(learningPlans)
          .where(and(eq(learningPlans.programVersionId, prog.publishedVersionId), eq(learningPlans.status, "active")))
      ).length
    : 0;
  return {
    program: prog,
    // No program yet: publishing creates it (first program of the product × market).
    canPublish: objectives.length > 0 && (row.status === "draft" || row.status === "pending_review"),
    status: row.status,
    objectives: objectives.length,
    cardsInProposal: cardIds.length,
    linkableCards: linkable.size,
    nextVersionNumber: (versions.reduce((m, v) => Math.max(m, v.versionNumber), 0) || 0) + 1,
    currentVersionNumber: versions.find((v) => v.id === prog?.publishedVersionId)?.versionNumber ?? null,
    activePlansOnCurrentVersion: activePlans,
    publishedAs: publishedAudit
      ? { versionNumber: (publishedAudit.metadata as { versionNumber?: number }).versionNumber ?? null, at: publishedAudit.createdAt }
      : null,
  };
}

async function createProgramFor(tx: Tx, actor: Actor, row: typeof curriculumProposals.$inferSelect) {
  const scope = await requireScope(actor, { productId: row.productId, marketId: row.marketId });
  const slug = `${productSlug(scope.productName)}-${scope.marketCode.toLowerCase()}-${row.id.slice(0, 8)}`;
  const [prog] = await tx
    .insert(learningPrograms)
    .values({
      organizationId: actor.organizationId,
      productId: row.productId,
      marketId: row.marketId,
      locale: scope.marketLocale,
      slug,
      title: `Programa ${scope.productName} · ${scope.marketName}`,
      description: `Programa de capacitación de ${scope.productName} para ${scope.marketName}, armado desde fichas aprobadas.`,
      status: "draft",
      createdById: actor.userId,
    })
    .returning();
  return prog!;
}

async function resolveProgram(db: Tx | ReturnType<typeof getDb>, actor: Actor, row: typeof curriculumProposals.$inferSelect) {
  const [prog] = row.programId
    ? await db.select().from(learningPrograms).where(eq(learningPrograms.id, row.programId)).limit(1)
    : await db
        .select()
        .from(learningPrograms)
        .where(
          and(
            eq(learningPrograms.organizationId, actor.organizationId),
            eq(learningPrograms.productId, row.productId),
            ownMarketOnly(learningPrograms, row.marketId),
          ),
        )
        .orderBy(desc(learningPrograms.updatedAt), asc(learningPrograms.id))
        .limit(1);
  if (!prog || prog.organizationId !== actor.organizationId) return null;
  return prog;
}

/**
 * Publish a curriculum proposal as a NEW program version (N+1):
 *  - phases copied from the current version (structure), objectives/prerequisites from the proposal;
 *  - card links only to cards that are still approved, published and in force;
 *  - the previous published version is archived, never deleted: existing plans, sessions and
 *    progress stay on it; new plans (and the coach for them) use the new version.
 * Never edits cards or the proposal content; marks the proposal as accepted.
 */
export async function publishCurriculumProposal(
  actor: Actor,
  proposalId: string,
  input: { confirm: boolean; changelog?: string },
  meta: Meta = {},
) {
  requirePermission(actor, "learning:publish");
  if (!input.confirm) throw new DomainError("VALIDATION", "Confirmá la publicación del programa.");
  return getDb().transaction((tx) => publishCurriculumProposalTx(tx, actor, proposalId, input, meta));
}

/** Same publication inside a caller's transaction (plan mode publishes and approves together). */
export async function publishCurriculumProposalTx(
  tx: Tx,
  actor: Actor,
  proposalId: string,
  input: { confirm: boolean; changelog?: string },
  meta: Meta = {},
) {
  requirePermission(actor, "learning:publish");
  {
    const [row] = await tx
      .select()
      .from(curriculumProposals)
      .where(eq(curriculumProposals.id, proposalId))
      .for("update")
      .limit(1);
    if (!row || row.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Propuesta no encontrada");
    requireMarketAccess(actor, row.marketId);
    if (row.status !== "draft" && row.status !== "pending_review") {
      throw new DomainError("INVALID_STATE", "Esta propuesta ya fue publicada o rechazada.");
    }
    // First program of a product × market (e.g. a product added from the Asistente): created
    // here, inside the same transaction, with the catalog names and the market's locale.
    const prog = (await resolveProgram(tx, actor, row)) ?? (await createProgramFor(tx, actor, row));
    const objectives = ((row.proposal as { objectives?: ProposalObjective[] }).objectives ?? []) as ProposalObjective[];
    if (objectives.length === 0) throw new DomainError("VALIDATION", "La propuesta no tiene objetivos para publicar.");

    const versions = await tx.select().from(learningProgramVersions).where(eq(learningProgramVersions.programId, prog.id));
    const nextNumber = versions.reduce((m, v) => Math.max(m, v.versionNumber), 0) + 1;
    const [ver] = await tx
      .insert(learningProgramVersions)
      .values({
        programId: prog.id,
        versionNumber: nextNumber,
        status: "draft",
        changelog: [`Publicada desde la propuesta de currículo ${proposalId}.`, input.changelog?.trim() || null]
          .filter(Boolean)
          .join(" "),
        createdById: actor.userId,
      })
      .returning();

    // Plan mode: the plan defines its phases (titles, descriptions) and keeps its layout.
    const plan = isPlanDraft(row.proposal) ? row.proposal : null;
    if (plan) {
      await tx
        .update(learningProgramVersions)
        .set({
          planLayout: {
            phases: plan.phases,
            complementaryCardIds: plan.complementaryCardIds,
            slideEdits: plan.slideEdits ?? {},
            extraSlides: plan.extraSlides ?? [],
            proposalId,
          },
        })
        .where(eq(learningProgramVersions.id, ver!.id));
    }
    // Phase structure: copy the current version's phases; add missing "fase-N" phases if needed.
    const basePhases = plan
      ? plan.phases.map((p) => ({ orderIndex: p.order, code: `fase-${p.order}`, title: p.title, description: p.description || null }))
      : prog.publishedVersionId
        ? await tx.select().from(learningPhases).where(eq(learningPhases.programVersionId, prog.publishedVersionId))
        : [];
    const phaseIndex = (code: string) => {
      const m = /(\d+)/.exec(code);
      return m ? Number(m[1]) : null;
    };
    const wanted = new Set<number>(basePhases.map((p) => p.orderIndex));
    for (const o of objectives) {
      const i = phaseIndex(o.phaseCode);
      if (i != null) wanted.add(i);
    }
    const phaseIdByIndex = new Map<number, string>();
    for (const idx of [...wanted].sort((a, b) => a - b)) {
      const base = basePhases.find((p) => p.orderIndex === idx);
      const hasObjectives = objectives.some((o) => phaseIndex(o.phaseCode) === idx);
      const [ph] = await tx
        .insert(learningPhases)
        .values({
          programVersionId: ver!.id,
          orderIndex: idx,
          code: base?.code ?? `fase-${idx}`,
          title: base?.title ?? `Fase ${idx}`,
          description: base?.description ?? null,
          isTemplate: !hasObjectives,
        })
        .returning();
      phaseIdByIndex.set(idx, ph!.id);
    }

    const comps = await tx.select().from(competencies).where(eq(competencies.organizationId, actor.organizationId));
    const compByKey = new Map(comps.map((c) => [c.key, c.id]));
    const linkable = await linkableCards(tx, actor, prog, [...new Set(objectives.flatMap((o) => o.cardIds ?? []))]);

    const objectiveIdByCode = new Map<string, string>();
    const orderInPhase = new Map<number, number>();
    let links = 0;
    let skippedObjectives = 0;
    for (const o of objectives) {
      const idx = phaseIndex(o.phaseCode);
      const phaseId = idx == null ? undefined : phaseIdByIndex.get(idx);
      if (!phaseId) {
        skippedObjectives++;
        continue;
      }
      const order = orderInPhase.get(idx!) ?? 0;
      orderInPhase.set(idx!, order + 1);
      const cards = [...new Set(o.cardIds ?? [])].filter((id) => linkable.has(id));
      const [obj] = await tx
        .insert(learningObjectives)
        .values({
          phaseId,
          orderIndex: order,
          code: o.code,
          title: o.title,
          description: o.description,
          competencyId: compByKey.get(o.competencyKey) ?? null,
          difficulty: o.difficulty,
          contentBacked: cards.length > 0,
        })
        .returning();
      objectiveIdByCode.set(o.code, obj!.id);
      if (cards.length > 0) {
        await tx.insert(objectiveCardLinks).values(
          cards.map((cardId) => ({ objectiveId: obj!.id, cardId, cardVersionId: linkable.get(cardId)!, required: true })),
        );
        links += cards.length;
      }
    }
    let prerequisites = 0;
    for (const o of objectives) {
      const id = objectiveIdByCode.get(o.code);
      if (!id) continue;
      for (const code of new Set(o.prerequisiteCodes ?? [])) {
        const pre = objectiveIdByCode.get(code);
        if (!pre || pre === id) continue;
        await tx.insert(objectivePrerequisites).values({ objectiveId: id, prerequisiteObjectiveId: pre }).onConflictDoNothing();
        prerequisites++;
      }
    }

    await publishVersionTx(tx, actor, prog, ver!, meta, {
      proposalId,
      objectives: objectiveIdByCode.size,
      skippedObjectives,
      cardLinks: links,
      prerequisites,
    });
    await tx
      .update(curriculumProposals)
      .set({ status: "accepted", reviewedById: actor.userId, reviewedAt: new Date(), updatedAt: new Date() })
      .where(eq(curriculumProposals.id, proposalId));
    return { programId: prog.id, versionId: ver!.id, versionNumber: nextNumber, objectives: objectiveIdByCode.size, links, prerequisites, skippedObjectives };
  }
}
