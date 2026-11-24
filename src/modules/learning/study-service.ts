import "server-only";

import type { PublishedPlanLayout } from "@/db/schema";
import { isPlanDraft } from "@/modules/plan/draft";
import { applyPlanLayout } from "@/modules/plan/layout";
import { cache } from "react";
import { and, asc, eq, getTableColumns, gt, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  cardEmbeddings,
  cardStudyProgress,
  competencies,
  competencyEvidence,
  knowledgeCardVersions,
  knowledgeCards,
  learningObjectives,
  learningPhases,
  objectiveCardLinks,
  objectiveProgress,
  studyPresentationProgress,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { visibleIn } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { evidenceFor, getCardDetail } from "@/modules/cards/service";
import { OFFICIAL_USAGE, searchByVector, searchInputSchema } from "@/modules/retrieval/search";
import { getActivePlanRow, planViewFromRow } from "./plan-service";
import {
  buildPresentation,
  dedupeComplementary,
  type PresentationBlock,
  type PresentationCard,
  type Slide,
} from "./presentation";

/**
 * Self-paced study on top of the EXISTING plan / program / card links (no parallel training
 * system). Three independent signals per objective:
 *  - study: linked cards opened / marked as studied (card_study_progress);
 *  - practice: at least one coach evidence for the objective (competency_evidence);
 *  - mastery: objective_progress (completed = demonstrated by evaluation; skipped_check =
 *    verified by the diagnostic). Reading never changes mastery.
 */

export type StudyStatus = "pending" | "opened" | "studied";
export type MasteryStatus = "demonstrated" | "verified" | "pending";

type Scope = { productId: string; marketId: string; isDemo?: boolean };

/** Active plan row (permission + market checked). The plan view is built by callers in parallel. */
async function requirePlanRow(actor: Actor, scope: Scope) {
  requirePermission(actor, "learning:participate");
  requireMarketAccess(actor, scope.marketId);
  const row = await getActivePlanRow(actor, scope);
  if (!row) throw new DomainError("NOT_FOUND", "No tenés un plan de capacitación activo.");
  return row;
}

/** Objectives of a program version (subquery), so dependent reads need not wait for the ids. */
function versionObjectiveIds(programVersionId: string) {
  return getDb()
    .select({ id: learningObjectives.id })
    .from(learningObjectives)
    .innerJoin(learningPhases, eq(learningPhases.id, learningObjectives.phaseId))
    .where(eq(learningPhases.programVersionId, programVersionId));
}

/**
 * All objectives of the plan's program version, in phase/order, with phase info.
 * Memoized per request (immutable published content; primitive key).
 */
const versionObjectives = cache(async (programVersionId: string) => {
  const db = getDb();
  const [phases, objs] = await Promise.all([
    db
      .select()
      .from(learningPhases)
      .where(eq(learningPhases.programVersionId, programVersionId))
      .orderBy(asc(learningPhases.orderIndex), asc(learningPhases.id)),
    db
      .select(getTableColumns(learningObjectives))
      .from(learningObjectives)
      .innerJoin(learningPhases, eq(learningPhases.id, learningObjectives.phaseId))
      .where(eq(learningPhases.programVersionId, programVersionId))
      .orderBy(asc(learningObjectives.orderIndex), asc(learningObjectives.id)),
  ]);
  const phaseById = new Map(phases.map((p) => [p.id, p]));
  const ordered = [...objs].sort(
    (a, b) => phaseById.get(a.phaseId)!.orderIndex - phaseById.get(b.phaseId)!.orderIndex || a.orderIndex - b.orderIndex,
  );
  return { phases, objectives: ordered, phaseById };
});

/** Linked cards that are official right now (same filters as official retrieval). */
async function officialLinkedCards(actor: Actor, scope: Scope, objectives: string[] | { programVersionId: string }) {
  if (Array.isArray(objectives) && objectives.length === 0) return [];
  const objectiveFilter = Array.isArray(objectives)
    ? inArray(objectiveCardLinks.objectiveId, objectives)
    : inArray(objectiveCardLinks.objectiveId, versionObjectiveIds(objectives.programVersionId));
  return getDb()
    .select({
      objectiveId: objectiveCardLinks.objectiveId,
      cardId: knowledgeCards.id,
      versionId: knowledgeCardVersions.id,
      title: knowledgeCardVersions.title,
      mainConcept: knowledgeCardVersions.mainConcept,
      usageClassification: knowledgeCardVersions.usageClassification,
    })
    .from(objectiveCardLinks)
    .innerJoin(knowledgeCards, eq(knowledgeCards.id, objectiveCardLinks.cardId))
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.publishedVersionId))
    .where(
      and(
        objectiveFilter,
        eq(knowledgeCards.organizationId, actor.organizationId),
        eq(knowledgeCards.productId, scope.productId),
        visibleIn(knowledgeCards, scope.marketId),
        isNull(knowledgeCards.archivedAt),
        isNull(knowledgeCards.supersededByCardId),
        eq(knowledgeCardVersions.status, "approved"),
        isNull(knowledgeCardVersions.invalidatedAt),
        gt(knowledgeCardVersions.expiresAt, new Date()),
        inArray(knowledgeCardVersions.usageClassification, [...OFFICIAL_USAGE]),
        sql`not exists (
          select 1 from knowledge_conflicts kc
          join knowledge_card_versions kcv on jsonb_exists(kc.source_card_version_ids, kcv.id::text)
          where kc.status = 'open' and kcv.card_id = ${knowledgeCards.id}
        )`,
      ),
    )
    .orderBy(asc(objectiveCardLinks.createdAt), asc(objectiveCardLinks.id));
}

async function studyRows(planId: string) {
  return getDb().select().from(cardStudyProgress).where(eq(cardStudyProgress.planId, planId));
}

async function masteryByObjective(planId: string) {
  const rows = await getDb().select().from(objectiveProgress).where(eq(objectiveProgress.planId, planId));
  return new Map(
    rows.map((r) => [
      r.objectiveId,
      (r.state === "completed" ? "demonstrated" : r.state === "skipped_check" ? "verified" : "pending") as MasteryStatus,
    ]),
  );
}

async function practicedObjectives(actor: Actor, isDemo: boolean, objectives: string[] | { programVersionId: string }) {
  if (Array.isArray(objectives) && objectives.length === 0) return new Set<string>();
  const rows = await getDb()
    .select({ objectiveId: competencyEvidence.objectiveId })
    .from(competencyEvidence)
    .where(
      and(
        eq(competencyEvidence.userId, actor.userId),
        eq(competencyEvidence.isDemo, isDemo),
        Array.isArray(objectives)
          ? inArray(competencyEvidence.objectiveId, objectives)
          : inArray(competencyEvidence.objectiveId, versionObjectiveIds(objectives.programVersionId)),
      ),
    );
  return new Set(rows.map((r) => r.objectiveId!).filter(Boolean));
}

/** «Mi programa»: phases → objectives with study / practice / mastery signals. */
export async function getStudyProgram(actor: Actor, scope: Scope) {
  const row = await requirePlanRow(actor, scope);
  // Everything below depends only on the plan row: one parallel round-trip.
  const version = { programVersionId: row.programVersionId };
  const [plan, { phases, objectives, phaseById }, links, study, mastery, practiced, comps] = await Promise.all([
    planViewFromRow(row),
    versionObjectives(row.programVersionId),
    officialLinkedCards(actor, scope, version),
    studyRows(row.id),
    masteryByObjective(row.id),
    practicedObjectives(actor, row.isDemo, version),
    getDb()
      .select({ id: competencies.id, label: competencies.label })
      .from(competencies)
      .where(eq(competencies.organizationId, actor.organizationId)),
  ]);
  const compLabel = new Map(comps.map((c) => [c.id, c.label]));

  const items = objectives.map((o) => {
    const cards = links.filter((l) => l.objectiveId === o.id);
    const st = study.filter((s) => s.objectiveId === o.id && cards.some((c) => c.cardId === s.cardId));
    return {
      id: o.id,
      code: o.code,
      title: o.title,
      description: o.description,
      difficulty: o.difficulty,
      competency: o.competencyId ? (compLabel.get(o.competencyId) ?? null) : null,
      phaseOrder: phaseById.get(o.phaseId)!.orderIndex,
      inPlan: plan.objectives.some((p) => p.id === o.id),
      isCurrent: plan.currentObjective?.id === o.id,
      cardsTotal: cards.length,
      cardsStudied: st.filter((s) => s.status === "studied").length,
      cardsOpened: st.length,
      practiced: practiced.has(o.id),
      mastery: mastery.get(o.id) ?? ("pending" as MasteryStatus),
    };
  });
  return {
    plan,
    phases: phases.map((p) => ({
      orderIndex: p.orderIndex,
      code: p.code,
      title: p.title,
      description: p.description,
      objectives: items.filter((i) => i.phaseOrder === p.orderIndex),
    })),
    totals: {
      objectives: items.length,
      cards: items.reduce((a, i) => a + i.cardsTotal, 0),
      cardsStudied: items.reduce((a, i) => a + i.cardsStudied, 0),
      demonstrated: items.filter((i) => i.mastery === "demonstrated").length,
      practiced: items.filter((i) => i.practiced).length,
    },
  };
}

/**
 * Lesson: objective + main material (linked cards) + complementary approved knowledge.
 * `complementary: false` skips the similarity search (reader / coach only need the lesson frame).
 */
export async function getStudyLesson(
  actor: Actor,
  scope: Scope,
  objectiveId: string,
  opts: { complementary?: boolean } = {},
) {
  const row = await requirePlanRow(actor, scope);
  // Reads keyed by the plan row / objective id run together; nothing is returned unless the
  // objective belongs to the plan's program (checked right after).
  const [plan, { objectives, phaseById }, cards, study, mastery, practiced] = await Promise.all([
    planViewFromRow(row),
    versionObjectives(row.programVersionId),
    officialLinkedCards(actor, scope, [objectiveId]),
    studyRows(row.id),
    masteryByObjective(row.id),
    practicedObjectives(actor, row.isDemo, [objectiveId]),
  ]);
  const idx = objectives.findIndex((o) => o.id === objectiveId);
  if (idx < 0) throw new DomainError("NOT_FOUND", "El objetivo no pertenece a tu programa.");
  const objective = objectives[idx]!;
  const statusOf = (cardId: string): StudyStatus => {
    const s = study.find((x) => x.objectiveId === objectiveId && x.cardId === cardId);
    return s ? (s.status as StudyStatus) : "pending";
  };
  const [comp, complementary] = await Promise.all([
    objective.competencyId
      ? getDb()
          .select()
          .from(competencies)
          .where(eq(competencies.id, objective.competencyId))
          .limit(1)
          .then((r) => r[0] ?? null)
      : null,
    opts.complementary === false
      ? []
      : complementaryCards(actor, scope, cards.map((c) => c.versionId), cards.map((c) => c.cardId)),
  ]);
  const phase = phaseById.get(objective.phaseId)!;
  const prev = objectives[idx - 1];
  const next = objectives[idx + 1];
  return {
    plan,
    objective: {
      id: objective.id,
      code: objective.code,
      title: objective.title,
      description: objective.description,
      difficulty: objective.difficulty,
      competency: comp?.label ?? null,
    },
    phase: { orderIndex: phase.orderIndex, title: phase.title },
    isCurrent: plan.currentObjective?.id === objectiveId,
    mastery: mastery.get(objectiveId) ?? ("pending" as MasteryStatus),
    practiced: practiced.has(objectiveId),
    cards: cards.map((c) => ({
      cardId: c.cardId,
      versionId: c.versionId,
      title: c.title,
      mainConcept: c.mainConcept,
      usageClassification: c.usageClassification,
      internalUse: c.usageClassification === "internal_operational",
      status: statusOf(c.cardId),
    })),
    complementary,
    prev: prev ? { id: prev.id, code: prev.code, title: prev.title } : null,
    next: next ? { id: next.id, code: next.code, title: next.title } : null,
  };
}

/**
 * Complementary material for a lesson already loaded with `{ complementary: false }` — lets the
 * page stream it after the main material (same search, same filters).
 */
export async function getLessonComplementary(
  actor: Actor,
  scope: Scope,
  lessonCards: { cardId: string; versionId: string }[],
) {
  requirePermission(actor, "learning:participate");
  requireMarketAccess(actor, scope.marketId);
  return complementaryCards(
    actor,
    scope,
    lessonCards.map((c) => c.versionId),
    lessonCards.map((c) => c.cardId),
  );
}

/**
 * Related approved knowledge not linked to the objective, found with the STORED embeddings of
 * the objective's cards (centroid query) through the official search filters. No AI call.
 */
async function complementaryCards(actor: Actor, scope: Scope, linkedVersionIds: string[], linkedCardIds: string[]) {
  if (linkedVersionIds.length === 0) return [];
  const model = getEnv().AI_EMBEDDING_MODEL;
  const rows = await getDb()
    .select({ embedding: cardEmbeddings.embedding })
    .from(cardEmbeddings)
    .where(and(inArray(cardEmbeddings.cardVersionId, linkedVersionIds), eq(cardEmbeddings.model, model)));
  if (rows.length === 0) return [];
  const dim = (rows[0]!.embedding as number[]).length;
  const centroid = new Array<number>(dim).fill(0);
  for (const r of rows) (r.embedding as number[]).forEach((x, i) => (centroid[i]! += x / rows.length));
  const params = searchInputSchema.parse({ query: "material complementario", productId: scope.productId, marketId: scope.marketId, limit: 12 });
  const hits = await searchByVector(actor, params, centroid, model);
  return hits
    .filter((h) => !linkedCardIds.includes(h.cardId))
    .slice(0, 5)
    .map((h) => ({
      cardId: h.cardId,
      title: h.title,
      mainConcept: h.mainConcept,
      usageClassification: h.usageClassification,
      internalUse: h.usageClassification === "internal_operational",
    }));
}

/** Reader: full approved card content within its lesson, with prev/next navigation. */
export async function getStudyCard(actor: Actor, scope: Scope, objectiveId: string, cardId: string) {
  // The card read starts in parallel; its result (or error) is only used once the lesson
  // confirms the card belongs to the objective, so error precedence is unchanged.
  const detailP = getCardDetail(actor, cardId);
  detailP.catch(() => undefined);
  const lesson = await getStudyLesson(actor, scope, objectiveId, { complementary: false });
  const i = lesson.cards.findIndex((c) => c.cardId === cardId);
  if (i < 0) throw new DomainError("NOT_FOUND", "La ficha no forma parte del material de este objetivo o no está vigente.");
  const detail = await detailP;
  const version = detail.versions.find((v) => v.id === lesson.cards[i]!.versionId) ?? detail.versions[0]!;
  return {
    lesson,
    card: lesson.cards[i]!,
    version,
    position: { index: i + 1, total: lesson.cards.length },
    prev: lesson.cards[i - 1] ?? null,
    next: lesson.cards[i + 1] ?? null,
  };
}

/** Record that the card was opened (idempotent; never downgrades "studied"). */
export async function recordCardOpened(actor: Actor, scope: Scope, objectiveId: string, cardId: string) {
  await recordStudyCardOpened(actor, objectiveId, await getStudyCard(actor, scope, objectiveId, cardId));
}

/** Same as recordCardOpened for a card the caller already loaded (and validated) with getStudyCard. */
export async function recordStudyCardOpened(
  actor: Actor,
  objectiveId: string,
  { card, lesson }: Pick<Awaited<ReturnType<typeof getStudyCard>>, "card" | "lesson">,
) {
  await getDb()
    .insert(cardStudyProgress)
    .values({
      organizationId: actor.organizationId,
      userId: actor.userId,
      planId: lesson.plan.id,
      objectiveId,
      cardId: card.cardId,
      cardVersionId: card.versionId,
      status: "opened",
    })
    .onConflictDoNothing();
}

/** Explicit «Marcar como estudiada» (or undo). Does NOT touch mastery. */
export async function setCardStudied(actor: Actor, scope: Scope, objectiveId: string, cardId: string, studied: boolean) {
  // Same membership rule as the reader (official linked card of this objective), without
  // loading the full card content and sources just to write one row.
  const lesson = await getStudyLesson(actor, scope, objectiveId, { complementary: false });
  const card = lesson.cards.find((c) => c.cardId === cardId);
  if (!card) throw new DomainError("NOT_FOUND", "La ficha no forma parte del material de este objetivo o no está vigente.");
  const now = new Date();
  await getDb()
    .insert(cardStudyProgress)
    .values({
      organizationId: actor.organizationId,
      userId: actor.userId,
      planId: lesson.plan.id,
      objectiveId,
      cardId,
      cardVersionId: card.versionId,
      status: studied ? "studied" : "opened",
      studiedAt: studied ? now : null,
    })
    .onConflictDoUpdate({
      target: [cardStudyProgress.planId, cardStudyProgress.objectiveId, cardStudyProgress.cardId],
      set: { status: studied ? "studied" : "opened", studiedAt: studied ? now : null, cardVersionId: card.versionId, updatedAt: now },
    });
  return { studied };
}

// ── Study presentations ──────────────────────────────────────────────────────────

/** Approved content + citations of the given card versions (read-only, for presentations). */
async function presentationContent(versionIds: string[]) {
  if (versionIds.length === 0) return new Map<string, Omit<PresentationCard, "cardId" | "status" | "relatedObjectives">>();
  const [versions, evidence] = await Promise.all([
    getDb()
      .select({
        id: knowledgeCardVersions.id,
        title: knowledgeCardVersions.title,
        mainConcept: knowledgeCardVersions.mainConcept,
        introExplanation: knowledgeCardVersions.introExplanation,
        advancedExplanation: knowledgeCardVersions.advancedExplanation,
        keyPoints: knowledgeCardVersions.keyPoints,
        limitations: knowledgeCardVersions.limitations,
        learningObjectives: knowledgeCardVersions.learningObjectives,
        prerequisites: knowledgeCardVersions.prerequisites,
        usageClassification: knowledgeCardVersions.usageClassification,
        expiresAt: knowledgeCardVersions.expiresAt,
        status: knowledgeCardVersions.status,
      })
      .from(knowledgeCardVersions)
      .where(inArray(knowledgeCardVersions.id, versionIds)),
    evidenceFor(versionIds),
  ]);
  return new Map(
    versions.map((v) => [
      v.id,
      {
        versionId: v.id,
        title: v.title,
        mainConcept: v.mainConcept,
        introExplanation: v.introExplanation,
        advancedExplanation: v.advancedExplanation,
        keyPoints: v.keyPoints ?? [],
        limitations: v.limitations ?? [],
        learningObjectives: v.learningObjectives ?? [],
        prerequisites: v.prerequisites ?? [],
        usageClassification: v.usageClassification,
        expiresAt: v.expiresAt ? v.expiresAt.toISOString() : null,
        pendingReview: v.status !== "approved",
        evidence: evidence
          .filter((e) => e.cardVersionId === v.id)
          .map((e) => ({ id: e.id, quote: e.quote, locator: e.locator, documentTitle: e.documentTitle ?? e.originalFilename ?? null })),
      },
    ]),
  );
}

async function savedPosition(planId: string, presentationKey: string) {
  const [row] = await getDb()
    .select({ slideKey: studyPresentationProgress.slideKey })
    .from(studyPresentationProgress)
    .where(and(eq(studyPresentationProgress.planId, planId), eq(studyPresentationProgress.presentationKey, presentationKey)))
    .limit(1);
  return row?.slideKey ?? null;
}

export const phasePresentationKey = (phaseOrder: number) => `phase:${phaseOrder}`;
export const COMPLEMENTARY_PRESENTATION_KEY = "complementary";

/**
 * Phase presentation: the phase of the plan's PUBLISHED program version, its objectives in program
 * order and, for each, the eligible main cards already linked (same official filters as the lesson).
 */
export async function getPhasePresentation(actor: Actor, scope: Scope, phaseOrder: number) {
  const row = await requirePlanRow(actor, scope);
  const [plan, { phases, objectives }, study, mastery, practiced, saved] = await Promise.all([
    planViewFromRow(row),
    versionObjectives(row.programVersionId),
    studyRows(row.id),
    masteryByObjective(row.id),
    practicedObjectives(actor, row.isDemo, { programVersionId: row.programVersionId }),
    savedPosition(row.id, phasePresentationKey(phaseOrder)),
  ]);
  const phase = phases.find((p) => p.orderIndex === phaseOrder);
  if (!phase) throw new DomainError("NOT_FOUND", "La fase no pertenece a tu programa.");
  const objs = objectives.filter((o) => o.phaseId === phase.id);
  const links = await officialLinkedCards(actor, scope, objs.map((o) => o.id));
  const content = await presentationContent([...new Set(links.map((l) => l.versionId))]);
  const statusOf = (objectiveId: string, cardId: string) =>
    (study.find((x) => x.objectiveId === objectiveId && x.cardId === cardId)?.status as "opened" | "studied" | undefined) ?? "pending";

  const blocks: PresentationBlock[] = objs.map((o) => ({
    id: o.id,
    code: o.code,
    title: o.title,
    cards: links
      .filter((l) => l.objectiveId === o.id)
      .flatMap((l) => {
        const c = content.get(l.versionId);
        return c ? [{ ...c, cardId: l.cardId, status: statusOf(o.id, l.cardId) }] : [];
      }),
  }));
  const built = buildPresentation({
    eyebrow: `Fase ${phase.orderIndex}`,
    title: phase.title,
    description: phase.description,
    blocks,
    endTitle: `Terminaste la presentación de la Fase ${phase.orderIndex}`,
  });
  // Plan mode: the published editorial layer (slide titles / hidden). Topic slides were edited by
  // their code in the draft; here a topic block is keyed by the objective id.
  const layout = await publishedPlanLayout(row.programVersionId);
  const slides = layout ? applyPlanLayout(built, layoutForObjectives(layout, objs)) : built;
  const next = phases.find((p) => p.orderIndex > phase.orderIndex);
  return {
    plan: { id: plan.id },
    key: phasePresentationKey(phase.orderIndex),
    phase: { orderIndex: phase.orderIndex, code: phase.code, title: phase.title },
    nextPhase: next ? { orderIndex: next.orderIndex, title: next.title } : null,
    blocks: blocks.map((b) => ({
      id: b.id,
      code: b.code,
      title: b.title,
      cards: b.cards.map((c) => ({ cardId: c.cardId, title: c.title, status: c.status ?? "pending" })),
      mastery: mastery.get(b.id) ?? ("pending" as MasteryStatus),
      practiced: practiced.has(b.id),
    })),
    slides,
    savedSlideKey: saved,
    details: detailsOf(blocks),
  };
}

/**
 * Complementary material presentation: the SAME complementary cards each lesson already shows
 * (stored-embedding search, official filters), deduplicated across objectives and grouped by the
 * phase where they first appear. No AI call.
 */
export async function getComplementaryPresentation(actor: Actor, scope: Scope) {
  const row = await requirePlanRow(actor, scope);
  // Plan mode: the complementary material is the plan's own section, approved with it.
  const layout = await publishedPlanLayout(row.programVersionId);
  if (layout) return planComplementaryPresentation(actor, scope, row, layout);
  const version = { programVersionId: row.programVersionId };
  const [{ phases, objectives }, links, saved] = await Promise.all([
    versionObjectives(row.programVersionId),
    officialLinkedCards(actor, scope, version),
    savedPosition(row.id, COMPLEMENTARY_PRESENTATION_KEY),
  ]);
  const perObjective = await Promise.all(
    objectives.map(async (o) => {
      const own = links.filter((l) => l.objectiveId === o.id);
      const cards = await complementaryCards(actor, scope, own.map((c) => c.versionId), own.map((c) => c.cardId));
      return { objective: { id: o.id, code: o.code, title: o.title, phaseId: o.phaseId }, cards };
    }),
  );
  // Main material of the program is never repeated as complementary.
  const mainIds = new Set(links.map((l) => l.cardId));
  const unique = dedupeComplementary(perObjective).filter((e) => !mainIds.has(e.card.cardId));
  const versions = unique.length
    ? await getDb()
        .select({ cardId: knowledgeCards.id, versionId: knowledgeCards.publishedVersionId })
        .from(knowledgeCards)
        .where(inArray(knowledgeCards.id, unique.map((u) => u.card.cardId)))
    : [];
  const versionOf = new Map(versions.map((v) => [v.cardId, v.versionId!]));
  const content = await presentationContent([...versionOf.values()].filter(Boolean));
  const blocks: PresentationBlock[] = phases
    .map((ph) => ({
      id: ph.id,
      code: `Fase ${ph.orderIndex}`,
      title: ph.title,
      cards: unique
        .filter((u) => u.phaseId === ph.id)
        .flatMap((u) => {
          const c = content.get(versionOf.get(u.card.cardId) ?? "");
          return c ? [{ ...c, cardId: u.card.cardId, relatedObjectives: u.related }] : [];
        }),
    }))
    .filter((b) => b.cards.length > 0);
  const slides: Slide[] = buildPresentation({
    eyebrow: "Al final del programa",
    title: "Material complementario",
    description:
      "Fichas aprobadas relacionadas con los objetivos del programa que no forman parte del material principal. Cada ficha aparece una sola vez, con los objetivos con los que se relaciona.",
    blocks,
    endTitle: "Terminaste el material complementario",
  });
  return {
    plan: { id: row.id },
    key: COMPLEMENTARY_PRESENTATION_KEY,
    blocks: blocks.map((b) => ({ id: b.id, code: b.code, title: b.title, cards: b.cards.map((c) => ({ cardId: c.cardId, title: c.title, status: "pending" as const })), mastery: "pending" as MasteryStatus, practiced: false })),
    slides,
    savedSlideKey: saved,
    details: detailsOf(blocks),
  };
}

/**
 * Save the reading position and, for a main-material card slide, record the card as OPENED
 * (idempotent; never "studied" and never touches mastery). The card must be an eligible linked
 * card of that objective in the active plan.
 */
export async function savePresentationPosition(
  actor: Actor,
  scope: Scope,
  input: { presentationKey: string; slideKey: string; objectiveId?: string | null; cardId?: string | null },
) {
  const row = await requirePlanRow(actor, scope);
  if (!/^(phase:\d{1,2}|complementary)$/.test(input.presentationKey)) throw new DomainError("VALIDATION", "Presentación inválida");
  if (!/^[a-z]+(:[0-9a-f-]{36})*(:\d{1,3})?$|^(cover|end)$/.test(input.slideKey)) throw new DomainError("VALIDATION", "Diapositiva inválida");
  const now = new Date();
  const db = getDb();
  await db
    .insert(studyPresentationProgress)
    .values({
      organizationId: actor.organizationId,
      userId: actor.userId,
      planId: row.id,
      presentationKey: input.presentationKey,
      slideKey: input.slideKey,
    })
    .onConflictDoUpdate({
      target: [studyPresentationProgress.planId, studyPresentationProgress.presentationKey],
      set: { slideKey: input.slideKey, updatedAt: now },
    });
  if (input.objectiveId && input.cardId && input.presentationKey.startsWith("phase:")) {
    const [card] = await officialLinkedCards(actor, scope, [input.objectiveId]).then((cs) => cs.filter((c) => c.cardId === input.cardId));
    if (!card) throw new DomainError("NOT_FOUND", "La ficha no forma parte del material de este objetivo o no está vigente.");
    await db
      .insert(cardStudyProgress)
      .values({
        organizationId: actor.organizationId,
        userId: actor.userId,
        planId: row.id,
        objectiveId: input.objectiveId,
        cardId: card.cardId,
        cardVersionId: card.versionId,
        status: "opened",
      })
      .onConflictDoNothing();
  }
  return { saved: true };
}

/**
 * Manager preview of a DRAFT curriculum proposal phase in the same viewer (no progress recorded).
 * Approved cards show their published version; cards still in review show their current version,
 * flagged as pending (they are not official material until approved).
 */
export async function getProposalPhasePresentation(actor: Actor, proposalId: string, phaseOrder: number) {
  requirePermission(actor, "learning:manage");
  const { curriculumProposals, learningPrograms } = await import("@/db/schema");
  const db = getDb();
  const [row] = await db.select().from(curriculumProposals).where(eq(curriculumProposals.id, proposalId)).limit(1);
  if (!row || row.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Propuesta no encontrada");
  requireMarketAccess(actor, row.marketId);
  const objectives = ((row.proposal as { objectives?: { phaseCode: string; code: string; title: string; description?: string; cardIds?: string[] }[] }).objectives ?? []).filter(
    (o) => Number(/(\d+)/.exec(o.phaseCode)?.[1]) === phaseOrder,
  );
  if (objectives.length === 0) throw new DomainError("NOT_FOUND", "La propuesta no tiene objetivos en esa fase.");
  const [prog] = row.programId ? await db.select().from(learningPrograms).where(eq(learningPrograms.id, row.programId)).limit(1) : [];
  const phase = prog?.publishedVersionId
    ? (
        await db
          .select()
          .from(learningPhases)
          .where(and(eq(learningPhases.programVersionId, prog.publishedVersionId), eq(learningPhases.orderIndex, phaseOrder)))
          .limit(1)
      )[0]
    : undefined;
  const cardIds = [...new Set(objectives.flatMap((o) => o.cardIds ?? []))];
  const cards = cardIds.length
    ? await db
        .select({ id: knowledgeCards.id, published: knowledgeCards.publishedVersionId, current: knowledgeCards.currentVersionId })
        .from(knowledgeCards)
        .where(and(inArray(knowledgeCards.id, cardIds), eq(knowledgeCards.organizationId, actor.organizationId), visibleIn(knowledgeCards, row.marketId), isNull(knowledgeCards.archivedAt)))
    : [];
  // Plan drafts show the working version of each card (the one publishing will approve).
  const plan = isPlanDraft(row.proposal);
  const versionOf = new Map(cards.map((c) => [c.id, (plan ? (c.current ?? c.published) : (c.published ?? c.current))!]));
  const content = await presentationContent([...versionOf.values()].filter(Boolean));
  const blocks: PresentationBlock[] = objectives.map((o) => ({
    id: o.code,
    code: o.code,
    title: o.title,
    cards: (o.cardIds ?? []).flatMap((id) => {
      const c = content.get(versionOf.get(id) ?? "");
      return c ? [{ ...c, cardId: id }] : [];
    }),
  }));
  // Plan mode: phase titles come from the plan and the editorial layer (titles, hidden) applies.
  const planPhase = isPlanDraft(row.proposal) ? row.proposal.phases.find((p) => p.order === phaseOrder) : undefined;
  const phaseTitle = planPhase?.title ?? phase?.title ?? `Fase ${phaseOrder}`;
  const built = buildPresentation({
    eyebrow: `Fase ${phaseOrder} · borrador`,
    title: phaseTitle,
    description: planPhase?.description || "Vista previa de la secuencia propuesta. No está publicada: los representantes siguen viendo la versión vigente.",
    blocks,
    endTitle: "Fin de la vista previa",
  });
  const slides = isPlanDraft(row.proposal) ? applyPlanLayout(built, row.proposal) : built;
  return {
    key: `preview:${proposalId}:${phaseOrder}`,
    proposalStatus: row.status,
    scope: { productId: row.productId, marketId: row.marketId },
    phaseTitle,
    blocks: blocks.map((b) => ({ id: b.id, code: b.code, title: b.title, cards: b.cards.map((c) => ({ cardId: c.cardId, title: c.title, status: "pending" as const })) })),
    pendingCards: blocks.flatMap((b) => b.cards.filter((c) => c.pendingReview).map((c) => c.title)),
    slides,
    details: detailsOf(blocks),
  };
}

/**
 * Plan mode: preview of the draft's «Material complementario» section (integrated cards outside the
 * phases, approved together with the plan). Same viewer, no progress recorded.
 */
export async function getProposalComplementaryPresentation(actor: Actor, proposalId: string) {
  requirePermission(actor, "learning:manage");
  const { curriculumProposals } = await import("@/db/schema");
  const db = getDb();
  const [row] = await db.select().from(curriculumProposals).where(eq(curriculumProposals.id, proposalId)).limit(1);
  if (!row || row.organizationId !== actor.organizationId || !isPlanDraft(row.proposal)) throw new DomainError("NOT_FOUND", "Propuesta no encontrada");
  requireMarketAccess(actor, row.marketId);
  const cardIds = row.proposal.complementaryCardIds ?? [];
  if (cardIds.length === 0) throw new DomainError("NOT_FOUND", "El plan no tiene material complementario.");
  const cards = await db
    .select({ id: knowledgeCards.id, published: knowledgeCards.publishedVersionId, current: knowledgeCards.currentVersionId })
    .from(knowledgeCards)
    .where(and(inArray(knowledgeCards.id, cardIds), eq(knowledgeCards.organizationId, actor.organizationId), visibleIn(knowledgeCards, row.marketId), isNull(knowledgeCards.archivedAt)));
  const versionOf = new Map(cards.map((c) => [c.id, (c.current ?? c.published)!]));
  const content = await presentationContent([...versionOf.values()].filter(Boolean));
  const blocks: PresentationBlock[] = [
    {
      id: "complementario",
      code: "MC",
      title: "Material complementario",
      cards: cardIds.flatMap((id) => {
        const c = content.get(versionOf.get(id) ?? "");
        return c ? [{ ...c, cardId: id }] : [];
      }),
    },
  ];
  const slides = applyPlanLayout(
    buildPresentation({
      eyebrow: "Material complementario · borrador",
      title: "Material complementario",
      description: "Todo lo que se integró de tus documentos y no está en las fases. Se aprueba junto con el plan.",
      blocks,
      endTitle: "Fin de la vista previa",
    }),
    row.proposal,
  );
  return {
    key: `preview:${proposalId}:complementario`,
    proposalStatus: row.status,
    scope: { productId: row.productId, marketId: row.marketId },
    phaseTitle: "Material complementario",
    blocks: blocks.map((b) => ({ id: b.id, code: b.code, title: b.title, cards: b.cards.map((c) => ({ cardId: c.cardId, title: c.title, status: "pending" as const })) })),
    pendingCards: blocks.flatMap((b) => b.cards.filter((c) => c.pendingReview).map((c) => c.title)),
    slides,
    details: detailsOf(blocks),
  };
}

async function publishedPlanLayout(programVersionId: string) {
  const { learningProgramVersions } = await import("@/db/schema");
  const [v] = await getDb().select({ layout: learningProgramVersions.planLayout }).from(learningProgramVersions).where(eq(learningProgramVersions.id, programVersionId)).limit(1);
  return v?.layout ?? null;
}

/** Draft slide keys «obj:<code>» → published «obj:<objectiveId>» (card keys are the same). */
function layoutForObjectives(layout: PublishedPlanLayout, objectives: { id: string; code: string }[]): PublishedPlanLayout {
  const idOf = new Map(objectives.map((o) => [o.code, o.id]));
  const map = (key: string) => (key.startsWith("obj:") && idOf.has(key.slice(4)) ? `obj:${idOf.get(key.slice(4))}` : key);
  return {
    ...layout,
    slideEdits: Object.fromEntries(Object.entries(layout.slideEdits ?? {}).map(([k, v]) => [map(k), v])),
    extraSlides: (layout.extraSlides ?? []).map((x) => ({ ...x, afterKey: map(x.afterKey) })),
  };
}

/** Plan mode: «Material complementario» = the cards of the plan's section (approved, in force, visible). */
async function planComplementaryPresentation(actor: Actor, scope: Scope, row: { id: string }, layout: PublishedPlanLayout) {
  const ids = layout.complementaryCardIds;
  const rows = ids.length
    ? await getDb()
        .select({ cardId: knowledgeCards.id, versionId: knowledgeCardVersions.id })
        .from(knowledgeCards)
        .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.publishedVersionId))
        .where(
          and(
            inArray(knowledgeCards.id, ids),
            eq(knowledgeCards.organizationId, actor.organizationId),
            visibleIn(knowledgeCards, scope.marketId),
            isNull(knowledgeCards.archivedAt),
            eq(knowledgeCardVersions.status, "approved"),
            isNull(knowledgeCardVersions.invalidatedAt),
            gt(knowledgeCardVersions.expiresAt, new Date()),
          ),
        )
    : [];
  const versionOf = new Map(rows.map((r) => [r.cardId, r.versionId]));
  const content = await presentationContent([...versionOf.values()]);
  const blocks: PresentationBlock[] = [
    {
      id: "complementario",
      code: "MC",
      title: "Material complementario",
      cards: ids.flatMap((id) => {
        const c = content.get(versionOf.get(id) ?? "");
        return c ? [{ ...c, cardId: id }] : [];
      }),
    },
  ].filter((b) => b.cards.length > 0);
  const slides: Slide[] = applyPlanLayout(
    buildPresentation({
      eyebrow: "Al final del programa",
      title: "Material complementario",
      description: "Material aprobado junto con el plan que no forma parte de las fases.",
      blocks,
      endTitle: "Terminaste el material complementario",
    }),
    layout,
  );
  const saved = await savedPosition(row.id, COMPLEMENTARY_PRESENTATION_KEY);
  return {
    plan: { id: row.id },
    key: COMPLEMENTARY_PRESENTATION_KEY,
    blocks: blocks.map((b) => ({ id: b.id, code: b.code, title: b.title, cards: b.cards.map((c) => ({ cardId: c.cardId, title: c.title, status: "pending" as const })), mastery: "pending" as MasteryStatus, practiced: false })),
    slides,
    savedSlideKey: saved,
    details: detailsOf(blocks),
  };
}

/** Full content of every card in a presentation, for «Ver detalle y fuentes» inside the viewer. */
function detailsOf(blocks: PresentationBlock[]): Record<string, PresentationCard> {
  const out: Record<string, PresentationCard> = {};
  for (const b of blocks) for (const c of b.cards) out[c.cardId] ??= c;
  return out;
}

/**
 * Where a card of the plan lives in the presentations: the phase and objective that link it as main
 * material (same official filters as the lesson). Null when it is not part of the plan's program —
 * then it stays a consultation result (search) and is never given a made-up slide.
 */
export async function locateStudyCard(actor: Actor, scope: Scope, cardId: string, objectiveId?: string | null) {
  const row = await requirePlanRow(actor, scope);
  const [{ objectives, phaseById }, links] = await Promise.all([
    versionObjectives(row.programVersionId),
    officialLinkedCards(actor, scope, { programVersionId: row.programVersionId }),
  ]);
  const matches = links.filter((l) => l.cardId === cardId);
  const link = matches.find((l) => l.objectiveId === objectiveId) ?? matches[0];
  if (!link) return null;
  const objective = objectives.find((o) => o.id === link.objectiveId);
  if (!objective) return null;
  return { phaseOrder: phaseById.get(objective.phaseId)!.orderIndex, objectiveId: objective.id };
}

/** Phase and objective of a lesson of the plan (old lesson links → presentation). */
export async function locateStudyObjective(actor: Actor, scope: Scope, objectiveId: string) {
  const row = await requirePlanRow(actor, scope);
  const { objectives, phaseById } = await versionObjectives(row.programVersionId);
  const objective = objectives.find((o) => o.id === objectiveId);
  if (!objective) return null;
  return { phaseOrder: phaseById.get(objective.phaseId)!.orderIndex, objectiveId };
}

/**
 * «Mi capacitación»: what to continue (the last saved phase position, or the first enabled block of
 * the route when nothing was opened yet) and the program index by phase with study progress.
 */
export async function getTrainingOverview(actor: Actor, scope: Scope) {
  const program = await getStudyProgram(actor, scope);
  const rows = await getDb()
    .select({ key: studyPresentationProgress.presentationKey, slideKey: studyPresentationProgress.slideKey, at: studyPresentationProgress.updatedAt })
    .from(studyPresentationProgress)
    .where(and(eq(studyPresentationProgress.planId, program.plan.id), eq(studyPresentationProgress.userId, actor.userId)));
  const lastPhase = rows
    .filter((r) => /^phase:\d+$/.test(r.key))
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  const objectives = program.phases.flatMap((p) => p.objectives);
  const withMaterial = (o: (typeof objectives)[number]) => o.cardsTotal > 0;
  const startObjective =
    objectives.find((o) => o.isCurrent && withMaterial(o)) ??
    objectives.find((o) => o.inPlan && withMaterial(o)) ??
    objectives.find(withMaterial) ??
    null;

  let target: null | { mode: "resume" | "start"; phaseOrder: number; index: number; objectiveId: string | null } = null;
  if (lastPhase) {
    const phaseOrder = Number(lastPhase.key.split(":")[1]);
    target = { mode: "resume", phaseOrder, index: -1, objectiveId: null };
  } else if (startObjective) {
    target = { mode: "start", phaseOrder: startObjective.phaseOrder, index: -1, objectiveId: startObjective.id };
  }

  let cont = null;
  if (target) {
    const pres = await getPhasePresentation(actor, scope, target.phaseOrder).catch(() => null);
    if (pres && pres.slides.length > 1) {
      const { blockStarts, resumeIndex } = await import("./presentation");
      let index = target.mode === "resume" ? resumeIndex(pres.slides, lastPhase!.slideKey) : (blockStarts(pres.slides).get(target.objectiveId!) ?? 0);
      // A saved key that no longer exists (content changed) falls back to the start of the phase.
      if (target.mode === "resume" && pres.slides[index]?.key !== lastPhase!.slideKey) index = 0;
      const slide = pres.slides[index]!;
      const blockId = slide.kind === "card" || slide.kind === "section" ? slide.blockId : (target.objectiveId ?? pres.blocks[0]?.id ?? null);
      const bi = pres.blocks.findIndex((b) => b.id === blockId);
      cont = {
        mode: target.mode,
        phaseOrder: pres.phase.orderIndex,
        phaseTitle: pres.phase.title,
        block: bi >= 0 ? { number: String(bi + 1).padStart(2, "0"), code: pres.blocks[bi]!.code, title: pres.blocks[bi]!.title } : null,
        index,
        total: pres.slides.length,
        slideKey: slide.key,
        slides: pres.slides.slice(index, index + 3),
      };
    }
  }

  const currentPhase = objectives.find((o) => o.isCurrent)?.phaseOrder ?? cont?.phaseOrder ?? program.phases[0]?.orderIndex ?? 0;
  return {
    plan: { id: program.plan.id, newerProgramVersionAvailable: program.plan.newerProgramVersionAvailable },
    continue: cont,
    currentPhase,
    phases: program.phases.map((p) => ({
      orderIndex: p.orderIndex,
      title: p.title,
      blocks: p.objectives.map((o, i) => ({ number: String(i + 1).padStart(2, "0"), id: o.id, code: o.code, title: o.title, cards: o.cardsTotal, studied: o.cardsStudied })),
      cardsTotal: p.objectives.reduce((a, o) => a + o.cardsTotal, 0),
      cardsStudied: p.objectives.reduce((a, o) => a + o.cardsStudied, 0),
    })),
    totals: program.totals,
  };
}
