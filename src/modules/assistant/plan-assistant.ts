import "server-only";

import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { knowledgeCardVersions, knowledgeCards, learningProgramVersions, learningPrograms } from "@/db/schema";
import { ownMarketOnly } from "@/modules/catalog/audience";
import { DomainError, errorMessage } from "@/lib/errors";
import type { Actor } from "@/modules/auth/permissions";
import { isPlanMode } from "@/modules/catalog/authoring";
import { type PlanDraft, getPlanDraft, isPlanDraft, knowledgeBase, openPlanDraft } from "@/modules/plan/draft";
import { type PendingPlanChange, type PlanOp, applyPlanOp, ensureEditableDraft } from "@/modules/plan/edit";
import { blockingContradictions, openQuestions } from "@/modules/plan/questions";
import { activeRestrictions } from "@/modules/plan/restrictions";
import type { PlanArtifactView, PlanOpModel } from "./contracts";

type Scope = { productId: string; marketId: string };

/** What the Asistente sees of the plan, with short tags (the model never handles database ids). */
export type PlanContext = {
  proposalId: string | null;
  published: boolean;
  cardByTag: Map<string, string>;
  tagByCard: Map<string, string>;
  questionByTag: Map<string, { id: string; kind: "contradiction" | "restriction" }>;
  topicCodes: Set<string>;
  prompt: Record<string, unknown>;
};

const MAX_CARDS_IN_PROMPT = 160;

/** Plan context of a product × market (null when the product is not in plan mode). */
export async function planContextFor(actor: Actor, scope: Scope): Promise<PlanContext | null> {
  const db = getDb();
  if (!(await isPlanMode(db, scope.productId))) return null;
  const [draft, base, questions, restrictions] = await Promise.all([
    openPlanDraft(actor.organizationId, scope),
    knowledgeBase(actor.organizationId, scope),
    openQuestions(db, scope),
    activeRestrictions({ organizationId: actor.organizationId, ...scope }),
  ]);
  const cardByTag = new Map<string, string>();
  const tagByCard = new Map<string, string>();
  base.forEach((c, i) => {
    cardByTag.set(`C${i + 1}`, c.cardId);
    tagByCard.set(c.cardId, `C${i + 1}`);
  });
  const questionByTag = new Map(questions.map((q, i) => [`P${i + 1}`, { id: q.id, kind: q.kind as "contradiction" | "restriction" }]));
  const plan = draft && isPlanDraft(draft.proposal) ? (draft.proposal as PlanDraft & { pendingChanges?: PendingPlanChange[] }) : null;
  const tags = (ids: string[] | undefined) => (ids ?? []).map((id) => tagByCard.get(id)).filter(Boolean);
  const prompt = {
    planDeCapacitacion: plan
      ? {
          estado: "borrador (sin publicar): los cambios se aplican sobre este borrador",
          fases: plan.phases.map((p) => ({
            numero: p.order,
            titulo: p.title,
            descripcion: p.description,
            temas: plan.objectives.filter((o) => o.phaseCode === `fase-${p.order}`).map((o) => ({ codigo: o.code, titulo: o.title, fichas: tags(o.cardIds) })),
          })),
          materialComplementario: tags(plan.complementaryCardIds),
          huecos: plan.gaps,
          cambiosPorConfirmar: (plan.pendingChanges ?? []).length,
          diapositivas: "Cada ficha se muestra en diapositivas «Cn:1», «Cn:2»… y cada tema abre con «O:<codigo>».",
        }
      : { estado: "publicado o todavía sin plan: el primer cambio abre un borrador nuevo; el publicado sigue vigente" },
    fichasDelConocimientoIntegrado: base.slice(0, MAX_CARDS_IN_PROMPT).map((c) => ({ ficha: tagByCard.get(c.cardId), titulo: c.title, concepto: c.mainConcept.slice(0, 220) })),
    preguntasPendientes: questions.map((q, i) => ({ pregunta: `P${i + 1}`, tipo: q.kind === "contradiction" ? "contradicción entre documentos" : "qué no se puede prometer", texto: q.question })),
    nuncaPrometer: restrictions.map((r) => r.text),
  };
  return {
    proposalId: draft?.id ?? null,
    published: !draft,
    cardByTag,
    tagByCard,
    questionByTag,
    topicCodes: new Set(plan?.objectives.map((o) => o.code) ?? []),
    prompt,
  };
}

function slideKey(tag: string | null, ctx: PlanContext): string | null {
  const t = (tag ?? "").trim().toUpperCase();
  const card = /^(C\d+):(\d+)$/.exec(t);
  if (card) {
    const id = ctx.cardByTag.get(card[1]!);
    return id ? `card:${id}:${Number(card[2])}` : null;
  }
  const obj = /^O:(.+)$/.exec(t);
  return obj ? `obj:${obj[1]}` : null;
}

/** Turns the model's tagged operations into plan operations (unknown tags are reported, not guessed). */
export function resolvePlanOps(models: PlanOpModel[], ctx: PlanContext): { ops: PlanOp[]; problems: string[] } {
  const ops: PlanOp[] = [];
  const problems: string[] = [];
  const card = (t: string | null) => (t ? (ctx.cardByTag.get(t.trim().toUpperCase()) ?? null) : null);
  const q = (t: string | null) => (t ? (ctx.questionByTag.get(t.trim().toUpperCase()) ?? null) : null);
  for (const m of models) {
    switch (m.op) {
      case "rename_phase":
        if (m.phase == null) problems.push("No entendí qué fase renombrar.");
        else ops.push({ op: "rename_phase", phaseOrder: m.phase, title: m.title ?? m.text, description: m.title ? m.text : null });
        break;
      case "slide_title":
      case "hide_slide":
      case "show_slide": {
        const key = slideKey(m.slide, ctx);
        if (!key) problems.push(`No encontré la diapositiva ${m.slide ?? ""}.`);
        else if (m.op === "slide_title") ops.push({ op: "slide_title", slideKey: key, title: m.text ?? m.title ?? "" });
        else ops.push({ op: "hide_slide", slideKey: key, hidden: m.op === "hide_slide" });
        break;
      }
      case "move_card": {
        const id = card(m.card);
        if (!id) problems.push(`No encontré la ficha ${m.card ?? ""}.`);
        else ops.push({ op: "move_card", cardId: id, toObjectiveCode: m.topic && m.topic !== "complementario" ? m.topic : null });
        break;
      }
      case "add_topic":
        if (m.phase == null || !(m.title ?? m.text)) problems.push("Para agregar un tema necesito la fase y el título.");
        else ops.push({ op: "add_topic", phaseOrder: m.phase, title: (m.title ?? m.text)!, description: m.title ? m.text : null });
        break;
      case "remove_topic":
        if (!m.topic) problems.push("No entendí qué tema quitar.");
        else ops.push({ op: "remove_objective", objectiveCode: m.topic });
        break;
      case "wording": {
        const id = card(m.card);
        if (!id || !m.field || !m.text) problems.push("No pude identificar la ficha o el texto nuevo.");
        else ops.push({ op: "wording", cardId: id, field: m.field, text: m.text });
        break;
      }
      case "fact_change":
        if (!m.oldFact || !m.newFact) problems.push("Para cambiar un dato necesito el dato actual y el nuevo.");
        else ops.push({ op: "fact_change", cardId: card(m.card), oldFact: m.oldFact, newFact: m.newFact, statement: m.statement ?? m.text ?? `${m.oldFact} → ${m.newFact}` });
        break;
      case "add_info":
        if (!(m.text ?? m.statement)) problems.push("No entendí qué información agregar.");
        else
          ops.push({
            op: "add_info",
            title: (m.title ?? (m.text ?? m.statement)!.split(/[.:]/)[0]!).slice(0, 120),
            mainConcept: (m.text ?? m.statement)!,
            statement: m.statement ?? m.text!,
            objectiveCode: m.topic && ctx.topicCodes.has(m.topic) ? m.topic : null,
          });
        break;
      case "answer_contradiction": {
        const found = q(m.question);
        if (!found || found.kind !== "contradiction") problems.push("No encontré esa pregunta.");
        else ops.push({ op: "answer_contradiction", questionId: found.id, answer: m.text ?? m.statement ?? m.newFact ?? "", oldFact: m.oldFact, newFact: m.newFact });
        break;
      }
      case "add_restrictions": {
        const found = q(m.question);
        const items = m.items ?? (m.text ? [m.text] : []);
        if (items.length === 0) problems.push("No entendí qué no se puede prometer.");
        else ops.push({ op: "add_restrictions", questionId: found?.kind === "restriction" ? found.id : null, items });
        break;
      }
      case "no_restrictions": {
        const found = q(m.question);
        if (found?.kind === "restriction") ops.push({ op: "no_restrictions", questionId: found.id });
        break;
      }
    }
  }
  return { ops, problems };
}

/**
 * Applies the plan changes of one Asistente turn on the editable draft (a published plan gets a new
 * draft first). Each failure becomes a note for the manager; nothing is guessed.
 */
export async function applyPlanTurn(actor: Actor, scope: Scope, models: PlanOpModel[], ctx: PlanContext) {
  const notes: string[] = [];
  const { ops, problems } = resolvePlanOps(models, ctx);
  notes.push(...problems);
  if (ops.length === 0) return { proposalId: ctx.proposalId, notes };
  const needsDraft = ops.some((o) => !["add_restrictions", "no_restrictions"].includes(o.op));
  const proposalId = needsDraft ? await ensureEditableDraft(actor, scope) : (ctx.proposalId ?? (await ensureEditableDraft(actor, scope)));
  if (!proposalId) {
    notes.push("Todavía no hay un plan: se arma solo cuando termina de integrarse la documentación que subas.");
    return { proposalId: null, notes };
  }
  for (const op of ops) {
    try {
      const r = await applyPlanOp(actor, proposalId, op);
      notes.push(...r.notes);
    } catch (e) {
      notes.push(e instanceof DomainError ? e.message : `No pude aplicar un cambio (${errorMessage(e).slice(0, 120)}).`);
    }
  }
  return { proposalId, notes };
}

/** The card of the plan (draft, or the published version when there is no open draft). */
export async function planView(actor: Actor, artifact: { id: string; revision: number; data: Record<string, unknown>; productId: string; marketId: string }, scopeLabel: { productName: string; marketCode: string }): Promise<PlanArtifactView | null> {
  const db = getDb();
  const scope = { productId: artifact.productId, marketId: artifact.marketId };
  const open = await openPlanDraft(actor.organizationId, scope);
  const proposalId = open?.id ?? (artifact.data.proposalId as string | undefined);
  if (!proposalId) return null;
  const row = await getPlanDraft(actor, proposalId).catch(() => null);
  if (!row) return null;
  const plan = row.plan as PlanDraft & { pendingChanges?: PendingPlanChange[] };
  const ids = [...new Set([...plan.objectives.flatMap((o) => o.cardIds ?? []), ...plan.complementaryCardIds])];
  const cards = ids.length
    ? await db
        .select({ id: knowledgeCards.id, title: knowledgeCardVersions.title, status: knowledgeCardVersions.status })
        .from(knowledgeCards)
        .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
        .where(inArray(knowledgeCards.id, ids))
    : [];
  const cardInfo = new Map(cards.map((c) => [c.id, c]));
  const [questions, restrictions] = await Promise.all([openQuestions(db, scope), activeRestrictions({ organizationId: actor.organizationId, ...scope })]);
  const isDraft = ["draft", "pending_review"].includes(row.status);
  const blockers: string[] = [];
  if (isDraft) {
    const versionIds = await db
      .select({ v: knowledgeCards.currentVersionId })
      .from(knowledgeCards)
      .where(inArray(knowledgeCards.id, ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]));
    const blocking = await blockingContradictions(db, { productId: scope.productId, cardVersionIds: versionIds.map((x) => x.v!).filter(Boolean) });
    if (blocking.length) blockers.push(`Hay ${blocking.length === 1 ? "una contradicción" : `${blocking.length} contradicciones`} entre documentos sin responder.`);
    if ((plan.pendingChanges ?? []).length) blockers.push("Hay cambios de datos por confirmar («esto también cambia»).");
    if (!plan.objectives.some((o) => (o.cardIds ?? []).length > 0)) blockers.push("El plan todavía no tiene temas con material.");
  }
  let published: PlanArtifactView["published"] = null;
  let basedOnVersion: number | null = null;
  if (plan.basedOnVersionId || !isDraft) {
    const [prog] = await db
      .select({ v: learningPrograms.publishedVersionId })
      .from(learningPrograms)
      .where(eq(learningPrograms.id, row.programId ?? "00000000-0000-0000-0000-000000000000"))
      .limit(1);
    const versionId = !isDraft ? prog?.v : plan.basedOnVersionId;
    if (versionId) {
      const [v] = await db.select({ n: learningProgramVersions.versionNumber, at: learningProgramVersions.publishedAt }).from(learningProgramVersions).where(eq(learningProgramVersions.id, versionId)).limit(1);
      if (v && !isDraft) published = { versionNumber: v.n, at: (v.at ?? new Date()).toISOString() };
      if (v && isDraft) basedOnVersion = v.n;
    }
  }
  const base = `/gerente/programa/propuestas/${proposalId}/presentacion`;
  return {
    id: artifact.id,
    kind: "plan",
    status: isDraft ? "draft" : "published",
    revision: plan.revision,
    proposalId,
    scope: scopeLabel,
    basedOnVersion,
    phases: plan.phases.map((p) => ({
      order: p.order,
      title: p.title,
      description: p.description,
      previewHref: `${base}/${p.order}`,
      topics: plan.objectives
        .filter((o) => o.phaseCode === `fase-${p.order}`)
        .map((o) => ({
          code: o.code,
          title: o.title,
          cards: (o.cardIds ?? []).map((id) => ({ cardId: id, title: cardInfo.get(id)?.title ?? "Ficha", pending: cardInfo.get(id)?.status !== "approved" })),
        })),
    })),
    complementary: { count: plan.complementaryCardIds.length, previewHref: plan.complementaryCardIds.length ? `${base}/complementario` : null },
    gaps: plan.gaps,
    questions: questions.map((q, i) => ({ id: q.id, tag: `P${i + 1}`, kind: q.kind as "contradiction" | "restriction", question: q.question })),
    pendingChanges: (plan.pendingChanges ?? []).map((c) => {
      const byCard = new Map<string, { cardId: string; title: string; before: string; after: string }>();
      for (const i of c.items) if (!byCard.has(i.cardId)) byCard.set(i.cardId, { cardId: i.cardId, title: i.title, before: i.before, after: i.after });
      return { id: c.id, oldFact: c.oldFact, newFact: c.newFact, cards: [...byCard.values()] };
    }),
    restrictions: restrictions.map((r) => r.text),
    blockers,
    canPublish: isDraft && blockers.length === 0,
    published,
  };
}

/** The next thing the Asistente asks (the only interruptions): an open contradiction first. */
export function nextQuestionText(view: PlanArtifactView): string | null {
  const q = view.questions.find((x) => x.kind === "contradiction") ?? view.questions[0];
  if (!q) return null;
  return q.kind === "contradiction" ? `**Antes de publicar necesito que me aclares algo (${q.tag}):** ${q.question}` : `**Una pregunta (${q.tag}):** ${q.question}`;
}

/** Product × market has a plan (draft or published plan-mode version). */
export async function hasPlan(actor: Actor, scope: Scope) {
  if (await openPlanDraft(actor.organizationId, scope)) return true;
  const db = getDb();
  const rows = await db
    .select({ layout: learningProgramVersions.planLayout })
    .from(learningPrograms)
    .innerJoin(learningProgramVersions, eq(learningProgramVersions.id, learningPrograms.publishedVersionId))
    .where(and(eq(learningPrograms.organizationId, actor.organizationId), eq(learningPrograms.productId, scope.productId), ownMarketOnly(learningPrograms, scope.marketId)))
    .orderBy(asc(learningPrograms.id));
  return rows.some((r) => r.layout != null);
}

