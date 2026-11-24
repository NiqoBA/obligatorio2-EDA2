import "server-only";

import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  cardEvidence,
  curriculumProposals,
  knowledgeCardVersions,
  knowledgeCards,
  learningObjectives,
  learningPhases,
  learningProgramVersions,
  learningPrograms,
  objectiveCardLinks,
  planQuestions,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { ownMarketOnly, requireAudienceWrite } from "@/modules/catalog/audience";
import { requirePlanMode } from "@/modules/catalog/authoring";
import { statusAfterNewVersion } from "@/modules/cards/workflow";
import { type PlanDraft, type PlanObjective, getPlanDraft, knowledgeBase, openPlanDraft } from "./draft";
import { cleanSlideTitle } from "./layout";
import { createManagerCard } from "./manager-card";
import { addRestriction } from "./restrictions";

type Meta = { ipAddress?: string | null };
type Scope = { productId: string; marketId: string };

/** Text fields of a card a plan change may touch (content of the slides). */
export const PLAN_TEXT_FIELDS = ["title", "mainConcept", "introExplanation", "advancedExplanation", "keyPoints", "limitations"] as const;
export type PlanTextField = (typeof PLAN_TEXT_FIELDS)[number];

export type PlanChangeItem = { cardId: string; title: string; field: PlanTextField; index: number | null; before: string; after: string };

/** «Esto también cambia»: other cards that state the same fact, applied only when the manager confirms. */
export type PendingPlanChange = { id: string; oldFact: string; newFact: string; statement: string; items: PlanChangeItem[] };

export type PlanDraftWithChanges = PlanDraft & { pendingChanges?: PendingPlanChange[] };

export type OpResult = { notes: string[] };

// ── Draft lifecycle ────────────────────────────────────────────────────────────

/**
 * The draft the manager iterates on: the open one, or a NEW draft cloned from the published plan
 * (iterating a published plan never edits it: the published version keeps serving). Null when the
 * product has no plan yet (it is generated when its documents are integrated).
 */
export async function ensureEditableDraft(actor: Actor, scope: Scope, meta: Meta = {}) {
  requirePermission(actor, "learning:manage");
  requireMarketAccess(actor, scope.marketId);
  const db = getDb();
  await requirePlanMode(db, scope.productId);
  const open = await openPlanDraft(actor.organizationId, scope);
  if (open) return open.id;

  const [program] = await db
    .select()
    .from(learningPrograms)
    .where(and(eq(learningPrograms.organizationId, actor.organizationId), eq(learningPrograms.productId, scope.productId), ownMarketOnly(learningPrograms, scope.marketId)))
    .orderBy(desc(learningPrograms.updatedAt), asc(learningPrograms.id))
    .limit(1);
  if (!program?.publishedVersionId) return null;
  const [version] = await db.select().from(learningProgramVersions).where(eq(learningProgramVersions.id, program.publishedVersionId)).limit(1);
  if (!version?.planLayout) return null;

  const phases = await db.select().from(learningPhases).where(eq(learningPhases.programVersionId, version.id)).orderBy(asc(learningPhases.orderIndex));
  const objectives = phases.length
    ? await db
        .select()
        .from(learningObjectives)
        .where(inArray(learningObjectives.phaseId, phases.map((p) => p.id)))
        .orderBy(asc(learningObjectives.orderIndex), asc(learningObjectives.id))
    : [];
  const links = objectives.length
    ? await db
        .select()
        .from(objectiveCardLinks)
        .where(inArray(objectiveCardLinks.objectiveId, objectives.map((o) => o.id)))
        .orderBy(asc(objectiveCardLinks.createdAt), asc(objectiveCardLinks.id))
    : [];
  const phaseOrderOf = new Map(phases.map((p) => [p.id, p.orderIndex]));
  const plan: PlanDraftWithChanges = {
    mode: "plan",
    revision: 1,
    phases: version.planLayout.phases,
    objectives: objectives.map<PlanObjective>((o) => ({
      phaseCode: `fase-${phaseOrderOf.get(o.phaseId)}`,
      code: o.code,
      title: o.title,
      description: o.description ?? "",
      competencyKey: "",
      difficulty: o.difficulty,
      prerequisiteCodes: [],
      cardIds: links.filter((l) => l.objectiveId === o.id).map((l) => l.cardId),
    })),
    complementaryCardIds: version.planLayout.complementaryCardIds,
    sequenceNotes: "",
    gaps: [],
    basedOnVersionId: version.id,
    slideEdits: version.planLayout.slideEdits ?? {},
    extraSlides: version.planLayout.extraSlides ?? [],
    pendingChanges: [],
  };
  const [row] = await db
    .insert(curriculumProposals)
    .values({
      organizationId: actor.organizationId,
      ...scope,
      programId: program.id,
      status: "draft",
      proposal: plan as unknown as Record<string, unknown>,
      cardIdsUsed: plan.objectives.flatMap((o) => o.cardIds ?? []),
      createdById: actor.userId,
    })
    .returning({ id: curriculumProposals.id });
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "plan.draft_from_published",
    entityType: "curriculum_proposal",
    entityId: row!.id,
    marketId: scope.marketId,
    metadata: { productId: scope.productId, basedOnVersionId: version.id, versionNumber: version.versionNumber },
    ipAddress: meta.ipAddress ?? null,
  });
  return row!.id;
}

async function saveDraft(actor: Actor, id: string, plan: PlanDraftWithChanges, expectedRevision: number, action: string, metadata: Record<string, unknown>) {
  if (plan.revision !== expectedRevision) throw new Error("revision mismatch");
  const next: PlanDraftWithChanges = { ...plan, revision: expectedRevision + 1 };
  const used = next.objectives.flatMap((o) => o.cardIds ?? []);
  const db = getDb();
  const [row] = await db
    .update(curriculumProposals)
    .set({ proposal: next as unknown as Record<string, unknown>, cardIdsUsed: used, gaps: next.gaps, updatedAt: new Date() })
    .where(
      and(
        eq(curriculumProposals.id, id),
        inArray(curriculumProposals.status, ["draft", "pending_review"]),
        // Optimistic: the stored revision must still be the one this change started from.
        sql`(${curriculumProposals.proposal}->>'revision')::int = ${expectedRevision}`,
      ),
    )
    .returning({ id: curriculumProposals.id, marketId: curriculumProposals.marketId });
  if (!row) throw new DomainError("CONFLICT", "El plan cambió o ya fue publicado mientras se aplicaba el cambio. Volvé a pedirlo.");
  await recordAudit(db, { organizationId: actor.organizationId, actorId: actor.userId, action, entityType: "curriculum_proposal", entityId: id, marketId: row.marketId, metadata });
  return next;
}

/** Loads a draft for editing (organization, market, plan mode, still a draft). */
async function editable(actor: Actor, proposalId: string) {
  const row = await getPlanDraft(actor, proposalId);
  if (!["draft", "pending_review"].includes(row.status)) throw new DomainError("INVALID_STATE", "El plan ya fue publicado.");
  return row;
}

// ── Card revision (content stays in the cards: slides are views of them) ──────

/** Applies a text patch as a NEW version of the card (citations kept; the manager's words added when given). */
async function reviseCard(
  actor: Actor,
  cardId: string,
  patch: Partial<Record<PlanTextField, string | string[]>>,
  changeSummary: string,
  statement: string | null,
) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [card] = await tx.select().from(knowledgeCards).where(eq(knowledgeCards.id, cardId)).for("update");
    if (!card || card.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Ficha no encontrada");
    await requireAudienceWrite(actor, card);
    if (card.archivedAt || card.supersededByCardId || !card.currentVersionId) throw new DomainError("INVALID_STATE", "La ficha ya no está activa.");
    const [base] = await tx.select().from(knowledgeCardVersions).where(eq(knowledgeCardVersions.id, card.currentVersionId));
    const [{ last } = { last: 0 }] = await tx
      .select({ last: knowledgeCardVersions.versionNumber })
      .from(knowledgeCardVersions)
      .where(eq(knowledgeCardVersions.cardId, cardId))
      .orderBy(desc(knowledgeCardVersions.versionNumber))
      .limit(1);
    const { id: _id, createdAt: _c, updatedAt: _u, versionNumber: _n, reviewerId: _r, reviewedAt: _ra, expiresAt: _e, invalidatedAt: _i, ...rest } = base!;
    const [created] = await tx
      .insert(knowledgeCardVersions)
      .values({
        ...rest,
        ...(patch as Record<string, unknown>),
        versionNumber: last + 1,
        status: "pending_review",
        origin: base!.origin === "manager" ? "manager" : "manual",
        usageClassification: "pending_review",
        authorId: actor.userId,
        changeSummary,
      } as typeof knowledgeCardVersions.$inferInsert)
      .returning();
    const evidence = await tx.select().from(cardEvidence).where(eq(cardEvidence.cardVersionId, base!.id));
    if (evidence.length) {
      await tx.insert(cardEvidence).values(evidence.map(({ id: _x, createdAt: _y, cardVersionId: _z, ...e }) => ({ ...e, cardVersionId: created!.id })));
    }
    if (statement) {
      await tx.insert(cardEvidence).values({
        cardVersionId: created!.id,
        kind: "manager_statement",
        quote: statement.slice(0, 2000),
        statedById: actor.userId,
        locator: `Asistente · ${new Date().toISOString().slice(0, 10)}`,
        note: "Corrección del gerente",
      });
    }
    const prev = statusAfterNewVersion(base!.status);
    if (prev !== base!.status) await tx.update(knowledgeCardVersions).set({ status: prev }).where(eq(knowledgeCardVersions.id, base!.id));
    await tx.update(knowledgeCards).set({ currentVersionId: created!.id }).where(eq(knowledgeCards.id, cardId));
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "card.version_created",
      entityType: "knowledge_card",
      entityId: cardId,
      marketId: card.marketId,
      metadata: { versionId: created!.id, baseVersionId: base!.id, via: "plan_assistant", fields: Object.keys(patch) },
    });
    return created!;
  });
}

// ── Facts ─────────────────────────────────────────────────────────────────────

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces a fact in a text (case-insensitive, flexible spaces). Null when the fact is not there. */
export function replaceFact(text: string, oldFact: string, newFact: string): string | null {
  const pattern = oldFact.trim().split(/\s+/).map(escapeRe).join("\\s+");
  if (!pattern) return null;
  const re = new RegExp(pattern, "giu");
  return re.test(text) ? text.replace(re, newFact.trim()) : null;
}

type VersionTexts = { cardId: string; versionId: string; title: string } & Record<PlanTextField, string | string[] | null>;

/** Every place a fact appears in the given card versions. */
export function factOccurrences(versions: VersionTexts[], oldFact: string, newFact: string): PlanChangeItem[] {
  const out: PlanChangeItem[] = [];
  for (const v of versions) {
    for (const field of PLAN_TEXT_FIELDS) {
      const value = v[field];
      if (Array.isArray(value)) {
        value.forEach((item, index) => {
          const after = replaceFact(item, oldFact, newFact);
          if (after != null) out.push({ cardId: v.cardId, title: v.title, field, index, before: item, after });
        });
      } else if (typeof value === "string") {
        const after = replaceFact(value, oldFact, newFact);
        if (after != null) out.push({ cardId: v.cardId, title: v.title, field, index: null, before: value, after });
      }
    }
  }
  return out;
}

async function currentTexts(cardIds: string[]): Promise<VersionTexts[]> {
  if (cardIds.length === 0) return [];
  return getDb()
    .select({
      cardId: knowledgeCards.id,
      versionId: knowledgeCardVersions.id,
      title: knowledgeCardVersions.title,
      mainConcept: knowledgeCardVersions.mainConcept,
      introExplanation: knowledgeCardVersions.introExplanation,
      advancedExplanation: knowledgeCardVersions.advancedExplanation,
      keyPoints: knowledgeCardVersions.keyPoints,
      limitations: knowledgeCardVersions.limitations,
    })
    .from(knowledgeCards)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
    .where(inArray(knowledgeCards.id, cardIds))
    .then((rows) => rows.map((r) => ({ ...r, title: r.title }) as unknown as VersionTexts));
}

/** Groups change items per card into one patch (array fields patched item by item). */
async function applyItems(actor: Actor, items: PlanChangeItem[], summary: string, statement: string | null) {
  const byCard = new Map<string, PlanChangeItem[]>();
  for (const i of items) byCard.set(i.cardId, [...(byCard.get(i.cardId) ?? []), i]);
  const texts = new Map((await currentTexts([...byCard.keys()])).map((t) => [t.cardId, t]));
  let applied = 0;
  for (const [cardId, list] of byCard) {
    const cur = texts.get(cardId);
    if (!cur) continue;
    const patch: Partial<Record<PlanTextField, string | string[]>> = {};
    for (const i of list) {
      if (i.index == null) patch[i.field] = i.after;
      else {
        const arr = [...((patch[i.field] as string[] | undefined) ?? ((cur[i.field] as string[] | null) ?? []))];
        arr[i.index] = i.after;
        patch[i.field] = arr;
      }
    }
    await reviseCard(actor, cardId, patch, summary, statement);
    applied++;
  }
  return applied;
}

// ── Operations (each one: load draft, change, save with a new revision) ─────────

export type PlanOp =
  | { op: "rename_phase"; phaseOrder: number; title?: string | null; description?: string | null }
  | { op: "slide_title"; slideKey: string; title: string }
  | { op: "hide_slide"; slideKey: string; hidden: boolean }
  | { op: "move_card"; cardId: string; toObjectiveCode: string | null; index?: number | null }
  | { op: "add_topic"; phaseOrder: number; title: string; description?: string | null; cardIds?: string[] }
  | { op: "remove_objective"; objectiveCode: string }
  | { op: "wording"; cardId: string; field: PlanTextField; text: string }
  | { op: "fact_change"; cardId: string | null; oldFact: string; newFact: string; statement: string }
  | { op: "add_info"; title: string; mainConcept: string; statement: string; objectiveCode: string | null }
  | { op: "answer_contradiction"; questionId: string; answer: string; oldFact: string | null; newFact: string | null }
  | { op: "add_restrictions"; questionId: string | null; items: string[] }
  | { op: "no_restrictions"; questionId: string };

const phaseOf = (o: PlanObjective) => Number(/(\d+)/.exec(o.phaseCode)?.[1] ?? -1);

/** Applies one operation to the plan draft. Content changes go to the cards, never only to a slide. */
export async function applyPlanOp(actor: Actor, proposalId: string, op: PlanOp, meta: Meta = {}): Promise<OpResult> {
  const row = await editable(actor, proposalId);
  const plan = structuredClone(row.plan) as PlanDraftWithChanges;
  const rev = plan.revision;
  const notes: string[] = [];
  const scope = { productId: row.productId, marketId: row.marketId };
  const save = (action: string, metadata: Record<string, unknown>) => saveDraft(actor, row.id, plan, rev, action, { op: op.op, ...metadata });

  switch (op.op) {
    case "rename_phase": {
      const p = plan.phases.find((x) => x.order === op.phaseOrder);
      if (!p) throw new DomainError("NOT_FOUND", `El plan no tiene fase ${op.phaseOrder}.`);
      if (op.title?.trim()) p.title = op.title.trim().slice(0, 120);
      if (op.description != null) p.description = op.description.trim().slice(0, 400);
      await save("plan.phase_renamed", { phaseOrder: op.phaseOrder });
      return { notes };
    }
    case "slide_title":
    case "hide_slide": {
      plan.slideEdits = { ...(plan.slideEdits ?? {}) };
      const cur = plan.slideEdits[op.slideKey] ?? {};
      plan.slideEdits[op.slideKey] = op.op === "slide_title" ? { ...cur, title: cleanSlideTitle(op.title) } : { ...cur, hidden: op.hidden };
      await save(op.op === "slide_title" ? "plan.slide_renamed" : "plan.slide_visibility", { slideKey: op.slideKey });
      return { notes };
    }
    case "move_card": {
      for (const o of plan.objectives) o.cardIds = (o.cardIds ?? []).filter((id) => id !== op.cardId);
      plan.complementaryCardIds = plan.complementaryCardIds.filter((id) => id !== op.cardId);
      if (op.toObjectiveCode) {
        const target = plan.objectives.find((o) => o.code === op.toObjectiveCode);
        if (!target) throw new DomainError("NOT_FOUND", `No hay un tema ${op.toObjectiveCode} en el plan.`);
        const ids = target.cardIds ?? [];
        ids.splice(Math.max(0, Math.min(op.index ?? ids.length, ids.length)), 0, op.cardId);
        target.cardIds = ids;
      } else plan.complementaryCardIds.push(op.cardId);
      await save("plan.card_moved", { cardId: op.cardId, to: op.toObjectiveCode ?? "complementario" });
      return { notes };
    }
    case "add_topic": {
      if (!plan.phases.some((p) => p.order === op.phaseOrder)) throw new DomainError("NOT_FOUND", `El plan no tiene fase ${op.phaseOrder}.`);
      const inPhase = plan.objectives.filter((o) => phaseOf(o) === op.phaseOrder);
      const code = `${op.phaseOrder}.${inPhase.length + 1}`;
      const ids = (op.cardIds ?? []).filter((id) => !plan.objectives.some((o) => (o.cardIds ?? []).includes(id)));
      plan.complementaryCardIds = plan.complementaryCardIds.filter((id) => !ids.includes(id));
      const at = plan.objectives.indexOf(inPhase.at(-1) ?? plan.objectives.at(-1)!) + 1;
      plan.objectives.splice(at, 0, {
        phaseCode: `fase-${op.phaseOrder}`,
        code,
        title: op.title.trim().slice(0, 200),
        description: (op.description ?? "").trim().slice(0, 600),
        competencyKey: "",
        difficulty: "basic",
        prerequisiteCodes: [],
        cardIds: ids,
      });
      if (ids.length === 0) {
        plan.gaps = [...plan.gaps, `«${op.title.trim()}» no tiene material que lo respalde: contale al Asistente la información o subí un documento.`];
        notes.push(`Agregué «${op.title.trim()}», pero todavía no hay material que lo respalde.`);
      }
      await save("plan.topic_added", { code, cards: ids.length });
      return { notes };
    }
    case "remove_objective": {
      const o = plan.objectives.find((x) => x.code === op.objectiveCode);
      if (!o) throw new DomainError("NOT_FOUND", `No hay un tema ${op.objectiveCode} en el plan.`);
      plan.objectives = plan.objectives.filter((x) => x !== o);
      plan.complementaryCardIds = [...plan.complementaryCardIds, ...(o.cardIds ?? [])];
      await save("plan.topic_removed", { code: op.objectiveCode });
      return { notes };
    }
    case "wording": {
      if (!inPlan(plan, op.cardId)) throw new DomainError("NOT_FOUND", "Esa ficha no está en el plan.");
      const [cur] = await currentTexts([op.cardId]);
      const value = op.field === "keyPoints" || op.field === "limitations" ? op.text.split(/\n+/).map((x) => x.replace(/^[-•]\s*/, "").trim()).filter(Boolean) : op.text.trim();
      await reviseCard(actor, op.cardId, { [op.field]: value }, `Redacción ajustada desde el Asistente (${op.field}).`, null);
      notes.push(`Cambié la redacción de «${cur?.title ?? "la ficha"}».`);
      await save("plan.wording_changed", { cardId: op.cardId, field: op.field });
      return { notes };
    }
    case "fact_change": {
      const result = await factChange(actor, plan, scope, op.cardId, op.oldFact, op.newFact, op.statement);
      notes.push(...result.notes);
      await save("plan.fact_changed", { primary: op.cardId, oldFact: op.oldFact, newFact: op.newFact, pending: result.pending });
      return { notes };
    }
    case "add_info": {
      const target = op.objectiveCode ? plan.objectives.find((o) => o.code === op.objectiveCode) : undefined;
      const created = await getDb().transaction((tx) =>
        createManagerCard(tx, actor, { ...scope, title: op.title, mainConcept: op.mainConcept, statement: op.statement }, meta),
      );
      if (target) target.cardIds = [...(target.cardIds ?? []), created.cardId];
      else plan.complementaryCardIds.push(created.cardId);
      // A topic that had no material is not a gap anymore.
      if (target) plan.gaps = plan.gaps.filter((g) => !g.includes(`«${target.title}»`));
      notes.push(`Guardé la información como ficha con fuente «gerente»${target ? ` en «${target.title}»` : " en el material complementario"}.`);
      await save("plan.info_added", { cardId: created.cardId, objective: op.objectiveCode });
      return { notes };
    }
    case "answer_contradiction": {
      const q = await question(actor, op.questionId, row.productId, "contradiction");
      if (op.oldFact && op.newFact) {
        const result = await factChange(actor, plan, scope, null, op.oldFact, op.newFact, op.answer, (q.context.cardVersionIds as string[] | undefined) ?? []);
        notes.push(...result.notes);
      }
      await answerQuestion(actor, q, op.answer, meta);
      await save("plan.contradiction_answered", { questionId: q.id });
      return { notes };
    }
    case "add_restrictions": {
      const items = op.items.map((i) => i.trim()).filter((i) => i.length >= 5).slice(0, 20);
      for (const text of items) await addRestriction(actor, { ...scope, text, questionId: op.questionId }, meta);
      if (op.questionId) await answerQuestion(actor, await question(actor, op.questionId, row.productId, "restriction"), items.join(" · "), meta);
      notes.push(items.length === 1 ? "Registré la restricción: el Coach y el evaluador la van a respetar." : `Registré ${items.length} restricciones: el Coach y el evaluador las van a respetar.`);
      return { notes };
    }
    case "no_restrictions": {
      await answerQuestion(actor, await question(actor, op.questionId, row.productId, "restriction"), "Sin restricciones por ahora.", meta);
      return { notes };
    }
  }
}

function inPlan(plan: PlanDraft, cardId: string) {
  return plan.complementaryCardIds.includes(cardId) || plan.objectives.some((o) => (o.cardIds ?? []).includes(cardId));
}

/**
 * A data change: the referenced card (or, for a contradiction, the cards in conflict) is corrected
 * now; every OTHER card of the integrated knowledge stating the same fact is listed in «esto también
 * cambia» and only changes when the manager confirms it.
 */
async function factChange(
  actor: Actor,
  plan: PlanDraftWithChanges,
  scope: Scope,
  primaryCardId: string | null,
  oldFact: string,
  newFact: string,
  statement: string,
  primaryVersionIds: string[] = [],
) {
  const notes: string[] = [];
  const base = await knowledgeBase(actor.organizationId, scope);
  const all = factOccurrences(await currentTexts(base.map((c) => c.cardId)), oldFact, newFact);
  const primaryCards = new Set<string>([
    ...(primaryCardId ? [primaryCardId] : []),
    ...base.filter((c) => primaryVersionIds.includes(c.versionId)).map((c) => c.cardId),
  ]);
  const now = all.filter((i) => primaryCards.has(i.cardId));
  const later = all.filter((i) => !primaryCards.has(i.cardId));
  if (primaryCardId && now.length === 0) {
    notes.push(`No encontré «${oldFact}» escrito en esa ficha: si es información nueva, contámela y la agrego.`);
  }
  if (now.length) {
    const n = await applyItems(actor, now, `Dato corregido por el gerente: «${oldFact}» → «${newFact}».`, statement);
    notes.push(`Corregí el dato en ${n === 1 ? "la ficha" : `${n} fichas`}: «${oldFact}» → «${newFact}».`);
  }
  if (later.length) {
    const cards = new Set(later.map((i) => i.cardId)).size;
    plan.pendingChanges = [...(plan.pendingChanges ?? []), { id: randomUUID(), oldFact, newFact, statement, items: later }];
    notes.push(`Esto también cambia: ${cards === 1 ? "otra ficha dice" : `otras ${cards} fichas dicen`} «${oldFact}». Confirmalo en la tarjeta del plan.`);
  }
  if (!now.length && !later.length && !primaryCardId) notes.push(`No encontré «${oldFact}» en el material integrado.`);
  return { notes, pending: later.length };
}

/** Applies the confirmed items of a pending «esto también cambia» list (only the ones the manager kept). */
export async function confirmPlanChange(actor: Actor, proposalId: string, changeId: string, cardIds: string[]) {
  const row = await editable(actor, proposalId);
  const plan = structuredClone(row.plan) as PlanDraftWithChanges;
  const change = (plan.pendingChanges ?? []).find((c) => c.id === changeId);
  if (!change) throw new DomainError("NOT_FOUND", "Ese cambio ya no está pendiente.");
  const keep = new Set(cardIds);
  const applied = await applyItems(
    actor,
    change.items.filter((i) => keep.has(i.cardId)),
    `Dato corregido por el gerente (confirmado): «${change.oldFact}» → «${change.newFact}».`,
    change.statement,
  );
  plan.pendingChanges = (plan.pendingChanges ?? []).filter((c) => c.id !== changeId);
  await saveDraft(actor, row.id, plan, row.plan.revision, "plan.change_confirmed", { changeId, applied, skipped: new Set(change.items.map((i) => i.cardId)).size - applied });
  return { applied };
}

export async function discardPlanChange(actor: Actor, proposalId: string, changeId: string) {
  const row = await editable(actor, proposalId);
  const plan = structuredClone(row.plan) as PlanDraftWithChanges;
  if (!(plan.pendingChanges ?? []).some((c) => c.id === changeId)) throw new DomainError("NOT_FOUND", "Ese cambio ya no está pendiente.");
  plan.pendingChanges = (plan.pendingChanges ?? []).filter((c) => c.id !== changeId);
  await saveDraft(actor, row.id, plan, row.plan.revision, "plan.change_discarded", { changeId });
}

async function question(actor: Actor, id: string, productId: string, kind: "contradiction" | "restriction") {
  const [q] = await getDb().select().from(planQuestions).where(eq(planQuestions.id, id)).limit(1);
  if (!q || q.organizationId !== actor.organizationId || q.productId !== productId || q.kind !== kind) throw new DomainError("NOT_FOUND", "Pregunta no encontrada");
  if (q.status !== "open") throw new DomainError("INVALID_STATE", "Esa pregunta ya fue respondida.");
  return q;
}

async function answerQuestion(actor: Actor, q: typeof planQuestions.$inferSelect, answer: string, meta: Meta) {
  const db = getDb();
  await db
    .update(planQuestions)
    .set({ status: "answered", answer: answer.slice(0, 2000), answeredById: actor.userId, answeredAt: new Date(), updatedAt: new Date() })
    .where(eq(planQuestions.id, q.id));
  if (q.conflictId) {
    const { knowledgeConflicts } = await import("@/db/schema");
    await db
      .update(knowledgeConflicts)
      .set({ status: "resolved", resolution: `Respuesta del gerente: ${answer}`.slice(0, 2000), resolvedById: actor.userId, resolvedAt: new Date(), updatedAt: new Date() })
      .where(eq(knowledgeConflicts.id, q.conflictId));
  }
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "plan.question_answered",
    entityType: "plan_question",
    entityId: q.id,
    marketId: q.marketId,
    metadata: { kind: q.kind, answer: answer.slice(0, 300) },
    ipAddress: meta.ipAddress ?? null,
  });
}

