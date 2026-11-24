import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import {
  EMBEDDING_DIMENSIONS,
  cardEmbeddings,
  cardStudyProgress,
  competencyEvidence,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
  learningPlans,
  learningSessions,
  objectiveCardLinks,
  objectiveProgress,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import type { EmbeddingProvider } from "@/modules/ai/types";
import { COACH_SYSTEM, replyInSession, startCoachSession } from "@/modules/learning/coach-service";
import { createLearningPlan } from "@/modules/learning/plan-service";
import {
  getLessonComplementary,
  getStudyCard,
  getStudyLesson,
  getStudyProgram,
  recordCardOpened,
  recordStudyCardOpened,
  setCardStudied,
} from "@/modules/learning/study-service";
import { getActivePlan, getPlan } from "@/modules/learning/plan-service";
import { listCards, listHomeCards } from "@/modules/cards/service";
import { FakeChatProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

const MODEL = getEnv().AI_EMBEDDING_MODEL;
let axis = 1;
function vec(c: number) {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[0] = c;
  v[axis++] = Math.sqrt(1 - c * c);
  return v;
}

describe("Capacitación · estudio estructurado y coach consultor", () => {
  let s: Scenario;
  let scope: { productId: string; marketId: string; isDemo: boolean };
  let planId: string;
  let current: string;
  let other: string;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
    axis = 1;
    scope = { productId: s.product.id, marketId: s.mx.id, isDemo: false };
    await seedPedagogy(getDb(), { organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, actorId: s.admin.userId });
    const plan = await createLearningPlan(s.rep, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
    planId = plan.id;
    const [row] = await getDb().select().from(learningPlans).where(eq(learningPlans.id, planId));
    current = row!.currentObjectiveId!;
    other = row!.objectiveQueue.find((id) => id !== current)!;
  });

  afterAll(async () => {
    setAiProvidersForTests({ chat: undefined, embedding: undefined });
    await closeDb();
  });

  async function card(
    title: string,
    o: {
      similarity?: number;
      usage?: "scientific_educational" | "internal_operational";
      status?: "approved" | "pending_review";
      sparse?: boolean;
    } = {},
  ) {
    const db = getDb();
    const status = o.status ?? "approved";
    const [c] = await db
      .insert(knowledgeCards)
      .values({ organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id })
      .returning();
    const [v] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: c!.id,
        versionNumber: 1,
        status,
        origin: "manual",
        title,
        mainConcept: `Concepto de ${title}`,
        introExplanation: o.sparse ? "" : `Explicación de ${title}`,
        advancedExplanation: "",
        keyPoints: o.sparse ? [] : ["Punto clave"],
        limitations: o.sparse ? [] : ["No aplica a pacientes sin tumor HER2+"],
        difficulty: "basic",
        contentType: "scientific_evidence",
        usageClassification: status === "approved" ? (o.usage ?? "scientific_educational") : "pending_review",
        ...(status === "approved"
          ? { reviewerId: s.manager2.userId, reviewedAt: new Date(), expiresAt: new Date(Date.now() + 365 * 86_400_000) }
          : {}),
      })
      .returning();
    await db
      .update(knowledgeCards)
      .set({ currentVersionId: v!.id, publishedVersionId: status === "approved" ? v!.id : null })
      .where(eq(knowledgeCards.id, c!.id));
    await db.insert(cardEmbeddings).values({
      cardVersionId: v!.id,
      segmentIndex: 0,
      content: title,
      contentSha256: "x".repeat(64),
      provider: "test",
      model: MODEL,
      embedding: vec(o.similarity ?? 0.8),
    });
    return { cardId: c!.id, versionId: v!.id };
  }

  const link = (objectiveId: string, cardId: string) =>
    getDb().insert(objectiveCardLinks).values({ objectiveId, cardId });

  it("programa por fases con objetivos y material vinculado; sin chat", async () => {
    const a = await card("Ficha A");
    await link(current, a.cardId);
    const p = await getStudyProgram(s.rep, scope);
    expect(p.phases.length).toBeGreaterThan(0);
    const all = p.phases.flatMap((ph) => ph.objectives);
    const cur = all.find((o) => o.id === current)!;
    expect(cur).toMatchObject({ isCurrent: true, cardsTotal: 1, cardsStudied: 0, practiced: false, mastery: "pending" });
    expect(p.totals.cards).toBeGreaterThanOrEqual(1);
  });

  it("lección: solo fichas oficiales como principal; excluye pendientes, incorporadas y con conflicto", async () => {
    const ok = await card("Aprobada");
    const internal = await card("Circuito interno", { usage: "internal_operational" });
    const pending = await card("Pendiente", { status: "pending_review" });
    const superseded = await card("Incorporada");
    const conflicted = await card("Con conflicto");
    for (const c of [ok, internal, pending, superseded, conflicted]) await link(current, c.cardId);
    await getDb()
      .update(knowledgeCards)
      .set({ supersededByCardId: ok.cardId, supersededReason: "consolidation", supersededAt: new Date() })
      .where(eq(knowledgeCards.id, superseded.cardId));
    await getDb().insert(knowledgeConflicts).values({
      organizationId: s.org.id,
      productId: s.product.id,
      marketId: s.mx.id,
      kind: "other",
      summary: "x",
      claimA: "a",
      claimB: "b",
      sourceCardVersionIds: [conflicted.versionId],
    });
    const lesson = await getStudyLesson(s.rep, scope, current);
    expect(lesson.cards.map((c) => c.cardId).sort()).toEqual([ok.cardId, internal.cardId].sort());
    expect(lesson.cards.find((c) => c.cardId === internal.cardId)!.internalUse).toBe(true);
    expect(lesson.cards.find((c) => c.cardId === ok.cardId)!.internalUse).toBe(false);
  });

  it("material complementario: fichas aprobadas no vinculadas, recuperadas por similitud", async () => {
    const linked = await card("Vinculada", { similarity: 0.9 });
    await link(current, linked.cardId);
    const near = await card("Relacionada no vinculada", { similarity: 0.85 });
    await card("Pendiente cercana", { similarity: 0.88, status: "pending_review" });
    const lesson = await getStudyLesson(s.rep, scope, current);
    const ids = lesson.complementary.map((c) => c.cardId);
    expect(ids).toContain(near.cardId);
    expect(ids).not.toContain(linked.cardId);
    expect(lesson.complementary.every((c) => c.title !== "Pendiente cercana")).toBe(true);
  });

  it("rendimiento: complementario diferido = mismo resultado; sin él, la lección no busca", async () => {
    const linked = await card("Vinculada", { similarity: 0.9 });
    await link(current, linked.cardId);
    await card("Relacionada no vinculada", { similarity: 0.85 });
    const full = await getStudyLesson(s.rep, scope, current);
    const frame = await getStudyLesson(s.rep, scope, current, { complementary: false });
    expect(frame.complementary).toEqual([]);
    expect({ ...frame, complementary: full.complementary }).toEqual(full);
    expect(await getLessonComplementary(s.rep, scope, frame.cards)).toEqual(full.complementary);
  });

  it("rendimiento: plan en lote conserva orden de cola, objetivo actual y fases", async () => {
    const viaId = await getPlan(s.rep, planId);
    const viaActive = await getActivePlan(s.rep, scope);
    expect(viaActive).toEqual(viaId);
    const [row] = await getDb().select().from(learningPlans).where(eq(learningPlans.id, planId));
    expect(viaId.objectives.map((o) => o.id)).toEqual(row!.objectiveQueue);
    expect(viaId.currentObjective?.id).toBe(row!.currentObjectiveId);
    expect(viaId.objectives.every((o) => o.phaseOrder != null)).toBe(true);
  });

  it("rendimiento: inicio liviano = mismo criterio que el filtro sobre listCards", async () => {
    const a = await card("Vigente A");
    await card("Pendiente", { status: "pending_review" });
    const b = await card("Vigente B");
    await getDb().update(knowledgeCards).set({ archivedAt: new Date() }).where(eq(knowledgeCards.id, b.cardId));
    for (const actor of [s.rep, s.admin]) {
      const legacy = (await listCards(actor, { productId: s.product.id, marketId: s.mx.id })).filter(
        (c) => c.versionId === c.publishedVersionId && !c.archivedAt && ["in_force", "expiring_soon"].includes(c.validity),
      );
      const home = await listHomeCards(actor, { productId: s.product.id, marketId: s.mx.id }, 1000);
      expect(home.total).toBe(legacy.length);
      expect(home.items.map((c) => c.cardId)).toEqual(legacy.map((c) => c.cardId));
    }
    expect((await listHomeCards(s.rep, { productId: s.product.id, marketId: s.mx.id })).items.map((c) => c.cardId)).toContain(
      a.cardId,
    );
  });

  it("rendimiento: marcar estudiada valida pertenencia sin cargar la ficha completa", async () => {
    const loose = await card("Suelta");
    await expect(setCardStudied(s.rep, scope, current, loose.cardId, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await getDb().select().from(cardStudyProgress)).toHaveLength(0);
    // Registro de apertura con datos ya validados (lector): mismo efecto que recordCardOpened.
    const a = await card("A");
    await link(current, a.cardId);
    const data = await getStudyCard(s.rep, scope, current, a.cardId);
    await recordStudyCardOpened(s.rep, current, data);
    await recordStudyCardOpened(s.rep, current, data);
    const rows = await getDb().select().from(cardStudyProgress);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ cardId: a.cardId, status: "opened", cardVersionId: a.versionId });
  });

  it("ficha completa: limitaciones visibles y contenido escaso sin completar", async () => {
    const full = await card("Completa");
    const sparse = await card("Escasa", { sparse: true });
    await link(current, full.cardId);
    await link(current, sparse.cardId);
    const f = await getStudyCard(s.rep, scope, current, full.cardId);
    expect(f.version.limitations).toEqual(["No aplica a pacientes sin tumor HER2+"]);
    expect(f.position.total).toBe(2);
    const sp = await getStudyCard(s.rep, scope, current, sparse.cardId);
    expect(sp.version.introExplanation).toBe("");
    expect(sp.version.keyPoints).toEqual([]);
    // Una ficha no vinculada al objetivo no se abre como lectura de la lección.
    const loose = await card("Suelta");
    await expect(getStudyCard(s.rep, scope, current, loose.cardId)).rejects.toThrow();
  });

  it("leer ≠ dominar: abrir/marcar estudiada no toca objective_progress ni evidencia", async () => {
    const a = await card("A");
    await link(current, a.cardId);
    const before = await getDb().select().from(objectiveProgress).where(eq(objectiveProgress.planId, planId));
    await recordCardOpened(s.rep, scope, current, a.cardId);
    await recordCardOpened(s.rep, scope, current, a.cardId); // idempotente
    let rows = await getDb().select().from(cardStudyProgress).where(eq(cardStudyProgress.planId, planId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("opened");
    await setCardStudied(s.rep, scope, current, a.cardId, true);
    rows = await getDb().select().from(cardStudyProgress).where(eq(cardStudyProgress.planId, planId));
    expect(rows[0]!.status).toBe("studied");
    expect(rows[0]!.studiedAt).toBeTruthy();

    const p = await getStudyProgram(s.rep, scope);
    const cur = p.phases.flatMap((ph) => ph.objectives).find((o) => o.id === current)!;
    expect(cur).toMatchObject({ cardsStudied: 1, cardsTotal: 1, mastery: "pending", practiced: false });
    const after = await getDb().select().from(objectiveProgress).where(eq(objectiveProgress.planId, planId));
    expect(after).toEqual(before);
    expect(await getDb().select().from(competencyEvidence)).toHaveLength(0);

    await setCardStudied(s.rep, scope, current, a.cardId, false);
    rows = await getDb().select().from(cardStudyProgress).where(eq(cardStudyProgress.planId, planId));
    expect(rows[0]!.status).toBe("opened");
  });

  it("otro usuario no ve ni registra lectura sobre el plan ajeno", async () => {
    const a = await card("A");
    await link(current, a.cardId);
    await expect(getStudyLesson(s.manager2, scope, current)).rejects.toThrow();
  });

  describe("coach con contexto de estudio", () => {
    let captured = "";
    const feedback = "correct" as const;

    async function session() {
      const fixed: EmbeddingProvider = {
        name: "test",
        model: MODEL,
        dimensions: EMBEDDING_DIMENSIONS,
        embed: async (texts: string[]) => ({
          vectors: texts.map(() => {
            const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
            v[0] = 1;
            return v;
          }),
          usage: {},
          provider: "test",
          model: MODEL,
        }),
      };
      setAiProvidersForTests({
        chat: new FakeChatProvider((user) => {
          captured = user;
          return {
            message: "Explicación",
            actions: [{ type: "PROVIDE_FEEDBACK", tone: "ok", text: "Bien", proposedEvidenceResult: feedback }],
            usedCardIds: [],
            returnToObjective: true,
          };
        }),
        embedding: fixed,
      });
      const sess = await startCoachSession(s.rep, { planId });
      return sess.id;
    }
    const data = () => JSON.parse(captured.split('"""')[1]!) as { consultation: { mode: string; studyingCard: { cardId: string; limitations: string[] } | null } };

    it("consulta desde una ficha: el coach recibe la ficha que se está estudiando", async () => {
      const a = await card("Ficha en estudio");
      await link(current, a.cardId);
      const id = await session();
      await replyInSession(s.rep, id, { text: "Explicámelo desde cero", context: { objectiveId: current, cardId: a.cardId } });
      const d = data();
      expect(d.consultation.mode).toBe("objetivo_activo");
      expect(d.consultation.studyingCard).toMatchObject({ cardId: a.cardId, limitations: ["No aplica a pacientes sin tumor HER2+"] });
      expect(await getDb().select().from(competencyEvidence)).toHaveLength(1);
    });

    it("consulta sobre otro objetivo: modo consulta, sin evidencia ni completitud", async () => {
      const b = await card("Otra ficha");
      await link(other, b.cardId);
      const id = await session();
      await replyInSession(s.rep, id, { text: "Dame un ejemplo", context: { objectiveId: other, cardId: b.cardId } });
      expect(data().consultation.mode).toBe("consulta");
      expect(await getDb().select().from(competencyEvidence)).toHaveLength(0);
      const [row] = await getDb().select().from(learningSessions).where(eq(learningSessions.id, id));
      expect(row!.activeObjectiveId).toBe(current);
    });

    it("contexto inválido (ficha pendiente) se ignora", async () => {
      const pend = await card("Pendiente", { status: "pending_review" });
      const id = await session();
      await replyInSession(s.rep, id, { text: "Hola", context: { objectiveId: current, cardId: pend.cardId } });
      expect(data().consultation.studyingCard).toBeNull();
      const rows = await getDb()
        .select()
        .from(cardStudyProgress)
        .where(and(eq(cardStudyProgress.planId, planId), eq(cardStudyProgress.cardId, pend.cardId)));
      expect(rows).toHaveLength(0);
    });

    it("prompt del coach: explicación sustantiva desde cero, sin inventar evidencia", () => {
      expect(COACH_SYSTEM).toMatch(/desde cero/i);
      expect(COACH_SYSTEM).toMatch(/no hay conocimiento aprobado suficiente/i);
      expect(COACH_SYSTEM).toMatch(/studyingCard/);
    });
  });
});
