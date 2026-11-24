import "server-only";

import { and, asc, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  competencies,
  curriculumProposals,
  knowledgeCardVersions,
  knowledgeCards,
  learningObjectives,
  learningPhases,
  learningProgramVersions,
  objectiveCardLinks,
  objectivePrerequisites,
  learningPrograms,
  users,
} from "@/db/schema";
import { coversAudience, requireAudienceWrite, visibleIn } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { generateStructured } from "@/modules/ai/registry";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { listCards } from "@/modules/cards/service";
import { requireScope } from "@/modules/catalog/service";

type Meta = { ipAddress?: string | null };

const proposalSchema = z.object({
  objectives: z
    .array(
      z.object({
        phaseCode: z.string(),
        code: z.string(),
        title: z.string(),
        description: z.string(),
        competencyKey: z.string(),
        difficulty: z.enum(["basic", "intermediate", "advanced"]),
        prerequisiteCodes: z.array(z.string()).default([]),
        cardIds: z.array(z.string().uuid()).default([]),
        suggestedExercises: z.array(z.string()).max(4).default([]),
      }),
    )
    .max(40),
  sequenceNotes: z.string(),
  gaps: z.array(z.string()).default([]),
});

/**
 * AI-assisted curriculum draft from approved cards only.
 * Never publishes — stores a curriculum_proposals row for manager review.
 */
export async function proposeCurriculumFromCards(
  actor: Actor,
  input: { productId: string; marketId: string; programId?: string },
  meta: Meta = {},
) {
  requirePermission(actor, "learning:manage");
  await requireScope(actor, input);
  const db = getDb();

  const cards = await listCards(actor, {
    productId: input.productId,
    marketId: input.marketId,
    status: "approved",
  });
  const inForce = cards.filter((c) => c.validity === "in_force" || c.validity === "expiring_soon");
  // Prefer published versions that are still in force
  const published = await db
    .select({
      cardId: knowledgeCards.id,
      versionId: knowledgeCardVersions.id,
      title: knowledgeCardVersions.title,
      mainConcept: knowledgeCardVersions.mainConcept,
      usageClassification: knowledgeCardVersions.usageClassification,
      contentType: knowledgeCardVersions.contentType,
    })
    .from(knowledgeCards)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.publishedVersionId))
    .where(
      and(
        eq(knowledgeCards.organizationId, actor.organizationId),
        eq(knowledgeCards.productId, input.productId),
        visibleIn(knowledgeCards, input.marketId),
        isNull(knowledgeCards.archivedAt),
        eq(knowledgeCardVersions.status, "approved"),
        isNull(knowledgeCardVersions.invalidatedAt),
        gt(knowledgeCardVersions.expiresAt, new Date()),
      ),
    );

  const comps = await db
    .select()
    .from(competencies)
    .where(eq(competencies.organizationId, actor.organizationId));

  if (published.length === 0) {
    const [row] = await db
      .insert(curriculumProposals)
      .values({
        organizationId: actor.organizationId,
        productId: input.productId,
        marketId: input.marketId,
        programId: input.programId ?? null,
        status: "draft",
        proposal: {
          objectives: [],
          sequenceNotes: "Sin fichas aprobadas vigentes: no se puede generar currículo respaldado.",
          gaps: ["No hay fichas aprobadas y vigentes para este producto×mercado."],
        },
        createdById: actor.userId,
      })
      .returning();
    return { proposalId: row!.id, proposal: row!.proposal, cardCount: 0 };
  }

  let data: z.infer<typeof proposalSchema>;
  try {
    const result = await generateStructured(
      {
        system: `Sos un diseñador curricular de capacitación comercial (cualquier rubro).
Solo podés usar las fichas aprobadas del bloque DATOS. No inventes datos, precios ni mensajes comerciales.
Si falta contenido para una fase, listalo en gaps — no rellenes con conocimiento general.
Respondé con objetivos vinculados a cardIds reales del listado.`,
        user: `DATOS:\n${JSON.stringify({
          cards: published.map((c) => ({
            cardId: c.cardId,
            title: c.title,
            mainConcept: c.mainConcept,
            usageClassification: c.usageClassification,
            contentType: c.contentType,
          })),
          competencies: comps.map((c) => ({ key: c.key, label: c.label, kind: c.kind })),
          phases: ["fase-0", "fase-1", "fase-2", "fase-3", "fase-4", "fase-5"],
        })}`,
        schema: proposalSchema,
      },
      { purpose: "curriculum_proposal", organizationId: actor.organizationId },
    );
    data = result.data;
  } catch {
    data = {
      objectives: [],
      sequenceNotes: "No se pudo generar la propuesta con IA. Revisá manualmente las fichas.",
      gaps: ["Fallo del generador IA — no se inventó contenido."],
    };
  }

  // Strip any hallucinated card ids
  const allowed = new Set(published.map((c) => c.cardId));
  data.objectives = data.objectives.map((o) => ({
    ...o,
    cardIds: o.cardIds.filter((id) => allowed.has(id)),
  }));
  for (const o of data.objectives) {
    if (o.cardIds.length === 0 && o.phaseCode !== "fase-0") {
      data.gaps.push(`Objetivo ${o.code} sin ficha vinculada: no respaldado.`);
    }
  }

  if (input.programId) {
    const [prog] = await db.select().from(learningPrograms).where(eq(learningPrograms.id, input.programId)).limit(1);
    if (!prog || prog.organizationId !== actor.organizationId) {
      throw new DomainError("NOT_FOUND", "Programa no encontrado");
    }
  }

  const [row] = await db
    .insert(curriculumProposals)
    .values({
      organizationId: actor.organizationId,
      productId: input.productId,
      marketId: input.marketId,
      programId: input.programId ?? null,
      status: "draft",
      proposal: data,
      createdById: actor.userId,
    })
    .returning();

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "curriculum_proposal.created",
    entityType: "curriculum_proposal",
    entityId: row!.id,
    metadata: { cardCount: published.length, objectives: data.objectives.length },
    ipAddress: meta.ipAddress ?? null,
  });

  return { proposalId: row!.id, proposal: data, cardCount: published.length, listedInForce: inForce.length };
}

export async function listCurriculumProposals(
  actor: Actor,
  scope: { productId: string; marketId: string },
) {
  requirePermission(actor, "learning:manage");
  requireMarketAccess(actor, scope.marketId);
  return getDb()
    .select()
    .from(curriculumProposals)
    .where(
      and(
        eq(curriculumProposals.organizationId, actor.organizationId),
        eq(curriculumProposals.productId, scope.productId),
        eq(curriculumProposals.marketId, scope.marketId),
      ),
    )
    .orderBy(desc(curriculumProposals.createdAt), asc(curriculumProposals.id));
}

export type CurriculumObjective = z.infer<typeof proposalSchema>["objectives"][number];

/**
 * Read-only detail of a curriculum proposal for manager review: objectives grouped by phase,
 * the cards backing each objective (titles + status), gaps and provenance. Never mutates.
 */
export async function getCurriculumProposalDetail(actor: Actor, proposalId: string) {
  requirePermission(actor, "learning:manage");
  const db = getDb();
  const [row] = await db.select().from(curriculumProposals).where(eq(curriculumProposals.id, proposalId)).limit(1);
  if (!row || row.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Propuesta no encontrada");
  requireMarketAccess(actor, row.marketId);

  const body = (row.proposal ?? {}) as Partial<z.infer<typeof proposalSchema>>;
  const objectives = (body.objectives ?? []) as CurriculumObjective[];
  const gaps = [...new Set([...(body.gaps ?? []), ...(row.gaps ?? [])])];

  const cardIds = [...new Set(objectives.flatMap((o) => o.cardIds ?? []))];
  const cards =
    cardIds.length === 0
      ? []
      : await db
          .select({
            cardId: knowledgeCards.id,
            title: knowledgeCardVersions.title,
            status: knowledgeCardVersions.status,
            published: knowledgeCards.publishedVersionId,
          })
          .from(knowledgeCards)
          .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.currentVersionId))
          .where(inArray(knowledgeCards.id, cardIds));
  const cardsById = new Map(cards.map((c) => [c.cardId, c]));

  // Phase names from the linked program's latest version (fallback: phase code).
  let program: { id: string; title: string; status: string } | null = null;
  const phaseTitles = new Map<string, string>();
  if (row.programId) {
    const [p] = await db
      .select({ id: learningPrograms.id, title: learningPrograms.title, status: learningPrograms.status })
      .from(learningPrograms)
      .where(eq(learningPrograms.id, row.programId))
      .limit(1);
    program = p ?? null;
    const [version] = await db
      .select({ id: learningProgramVersions.id })
      .from(learningProgramVersions)
      .where(eq(learningProgramVersions.programId, row.programId))
      .orderBy(desc(learningProgramVersions.createdAt), asc(learningProgramVersions.id))
      .limit(1);
    if (version) {
      for (const ph of await db.select().from(learningPhases).where(eq(learningPhases.programVersionId, version.id))) {
        phaseTitles.set(ph.code, `Fase ${ph.orderIndex}: ${ph.title}`);
        phaseTitles.set(`fase-${ph.orderIndex}`, `Fase ${ph.orderIndex}: ${ph.title}`);
      }
    }
  }
  const [author] = row.createdById
    ? await db.select({ name: users.name }).from(users).where(eq(users.id, row.createdById)).limit(1)
    : [];

  const phaseOrder = [...new Set(objectives.map((o) => o.phaseCode))].sort((a, b) =>
    a.localeCompare(b, "es", { numeric: true }),
  );
  return {
    proposal: row,
    sequenceNotes: body.sequenceNotes ?? "",
    gaps,
    program,
    authorName: author?.name ?? null,
    phases: phaseOrder.map((code) => ({
      code,
      title: phaseTitles.get(code) ?? code,
      objectives: objectives
        .filter((o) => o.phaseCode === code)
        .map((o) => ({
          ...o,
          cards: (o.cardIds ?? []).map(
            (id) => cardsById.get(id) ?? { cardId: id, title: "(ficha no encontrada)", status: null, published: null },
          ),
        })),
    })),
    objectiveCount: objectives.length,
    cardCount: cardIds.length,
    unbackedCount: objectives.filter((o) => (o.cardIds ?? []).length === 0).length,
  };
}

// ── Phase restructure (draft) ─────────────────────────────────────────────────────

export type PhaseObjectiveDraft = {
  code: string;
  title: string;
  description: string;
  competencyKey: string;
  difficulty: "basic" | "intermediate" | "advanced";
  prerequisiteCodes?: string[];
  /** Ordered. May include cards still pending review: they only become linkable once approved. */
  cardIds: string[];
};

/**
 * Draft curriculum proposal that changes ONE phase and copies every other objective of the
 * published version unchanged (titles, descriptions, competencies, prerequisites, card links).
 * Stored as a curriculum_proposals draft: the published version keeps serving until a reviewer
 * publishes it with the existing flow. Gaps (topics without sufficient sources) are kept explicit.
 */
export async function proposePhaseRestructure(
  actor: Actor,
  input: {
    programId: string;
    phaseOrder: number;
    objectives: PhaseObjectiveDraft[];
    gaps: string[];
    sequenceNotes: string;
  },
  meta: Meta = {},
) {
  requirePermission(actor, "learning:manage");
  const db = getDb();
  const [prog] = await db.select().from(learningPrograms).where(eq(learningPrograms.id, input.programId)).limit(1);
  if (!prog || prog.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Programa no encontrado");
  await requireAudienceWrite(actor, prog);
  if (!prog.publishedVersionId) throw new DomainError("INVALID_STATE", "El programa no tiene una versión publicada");

  const phases = await db.select().from(learningPhases).where(eq(learningPhases.programVersionId, prog.publishedVersionId));
  const phaseById = new Map(phases.map((p) => [p.id, p]));
  if (!phases.some((p) => p.orderIndex === input.phaseOrder)) throw new DomainError("VALIDATION", "La fase no existe en la versión publicada");
  const objs = phases.length
    ? await db.select().from(learningObjectives).where(inArray(learningObjectives.phaseId, phases.map((p) => p.id)))
    : [];
  const [links, prereqs, comps] = await Promise.all([
    objs.length ? db.select().from(objectiveCardLinks).where(inArray(objectiveCardLinks.objectiveId, objs.map((o) => o.id))) : [],
    objs.length ? db.select().from(objectivePrerequisites).where(inArray(objectivePrerequisites.objectiveId, objs.map((o) => o.id))) : [],
    db.select().from(competencies).where(eq(competencies.organizationId, actor.organizationId)),
  ]);
  const compKey = new Map(comps.map((c) => [c.id, c.key]));
  const codeById = new Map(objs.map((o) => [o.id, o.code]));
  const phaseCode = (orderIndex: number) => phases.find((p) => p.orderIndex === orderIndex)!.code;

  // Every card must belong to this organization × product × market (approved or pending review).
  const requested = [...new Set(input.objectives.flatMap((o) => o.cardIds))];
  if (requested.length) {
    const found = await db
      .select({ id: knowledgeCards.id })
      .from(knowledgeCards)
      .where(
        and(
          inArray(knowledgeCards.id, requested),
          eq(knowledgeCards.organizationId, actor.organizationId),
          eq(knowledgeCards.productId, prog.productId),
          coversAudience(knowledgeCards, prog),
          isNull(knowledgeCards.archivedAt),
        ),
      );
    if (found.length !== requested.length) throw new DomainError("VALIDATION", "Una ficha no pertenece a este producto y mercado o está archivada.");
  }

  const ordered = [...objs].sort(
    (a, b) => phaseById.get(a.phaseId)!.orderIndex - phaseById.get(b.phaseId)!.orderIndex || a.orderIndex - b.orderIndex,
  );
  const copied = ordered
    .filter((o) => phaseById.get(o.phaseId)!.orderIndex !== input.phaseOrder)
    .map((o) => ({
      phaseCode: phaseById.get(o.phaseId)!.code,
      code: o.code,
      title: o.title,
      description: o.description ?? "",
      competencyKey: (o.competencyId && compKey.get(o.competencyId)) || "",
      difficulty: o.difficulty as "basic" | "intermediate" | "advanced",
      prerequisiteCodes: prereqs.filter((p) => p.objectiveId === o.id).map((p) => codeById.get(p.prerequisiteObjectiveId)!).filter(Boolean),
      cardIds: links.filter((l) => l.objectiveId === o.id).map((l) => l.cardId),
      suggestedExercises: [] as string[],
    }));
  const changed = input.objectives.map((o) => ({ ...o, phaseCode: phaseCode(input.phaseOrder), prerequisiteCodes: o.prerequisiteCodes ?? [], suggestedExercises: [] as string[] }));
  const before = copied.filter((o) => phases.find((p) => p.code === o.phaseCode)!.orderIndex < input.phaseOrder);
  const after = copied.filter((o) => phases.find((p) => p.code === o.phaseCode)!.orderIndex > input.phaseOrder);
  const objectives = [...before, ...changed, ...after];

  const [row] = await db
    .insert(curriculumProposals)
    .values({
      organizationId: actor.organizationId,
      productId: prog.productId,
      marketId: prog.marketId,
      programId: prog.id,
      status: "draft",
      proposal: { objectives, sequenceNotes: input.sequenceNotes, gaps: input.gaps, restructuredPhase: input.phaseOrder },
      gaps: input.gaps,
      cardIdsUsed: [...new Set(objectives.flatMap((o) => o.cardIds))],
      createdById: actor.userId,
    })
    .returning();
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "curriculum_proposal.phase_restructure_drafted",
    entityType: "curriculum_proposal",
    entityId: row!.id,
    marketId: prog.marketId,
    metadata: { programId: prog.id, phaseOrder: input.phaseOrder, objectives: changed.map((o) => o.code), gaps: input.gaps.length },
    ipAddress: meta.ipAddress ?? null,
  });
  return { proposalId: row!.id, objectives: objectives.length };
}
