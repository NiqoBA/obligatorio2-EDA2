import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import {
  cardEmbeddings,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeConflicts,
  learningSessions,
  objectiveCardLinks,
  products,
} from "@/db/schema";
import { EMBEDDING_DIMENSIONS } from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import type { EmbeddingProvider } from "@/modules/ai/types";
import { replyInSession, startCoachSession } from "@/modules/learning/coach-service";
import { createLearningPlan } from "@/modules/learning/plan-service";
import { retrieveCoachKnowledgeByVector } from "@/modules/retrieval/coach-retrieval";
import { FakeChatProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

const MODEL = "test-model";
/** Query direction = axis 0. A card with similarity c gets c·e0 + √(1−c²)·e_k (own axis k). */
const QUERY = unit(0);
let axis = 1;
function unit(i: number) {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[i] = 1;
  return v;
}
function withSimilarity(c: number) {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[0] = c;
  v[axis++] = Math.sqrt(1 - c * c);
  return v;
}

describe("Coach · recuperación de conocimiento (vinculadas = prioridad, no filtro)", () => {
  let s: Scenario;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
    axis = 1;
  });

  afterAll(async () => {
    setAiProvidersForTests({ chat: undefined, embedding: undefined });
    await closeDb();
  });

  type CardOpts = {
    similarity: number;
    usage?: "scientific_educational" | "internal_operational" | "commercial_authorized";
    status?: "approved" | "pending_review" | "rejected";
    marketId?: string;
    productId?: string;
  };

  async function card(title: string, o: CardOpts) {
    const db = getDb();
    const status = o.status ?? "approved";
    const [c] = await db
      .insert(knowledgeCards)
      .values({ organizationId: s.org.id, productId: o.productId ?? s.product.id, marketId: o.marketId ?? s.mx.id })
      .returning();
    const usage = status === "approved" ? (o.usage ?? "scientific_educational") : "pending_review";
    const [v] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: c!.id,
        versionNumber: 1,
        status,
        origin: "manual",
        title,
        mainConcept: title,
        introExplanation: title,
        advancedExplanation: "",
        difficulty: "basic",
        contentType: "scientific_evidence",
        usageClassification: usage,
        ...(status === "approved"
          ? { reviewerId: s.manager2.userId, reviewedAt: new Date(), expiresAt: new Date(Date.now() + 365 * 86_400_000) }
          : {}),
        ...(usage === "commercial_authorized"
          ? { commercialAuthorizedAt: new Date(), commercialAuthorizedById: s.admin.userId }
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
      embedding: withSimilarity(o.similarity),
    });
    return { cardId: c!.id, versionId: v!.id };
  }

  const retrieve = (priorityCardIds: string[], actor = s.rep) =>
    retrieveCoachKnowledgeByVector(
      actor,
      { query: "pregunta del representante", productId: s.product.id, marketId: s.mx.id, priorityCardIds },
      QUERY,
      MODEL,
    );

  it("pregunta sobre una ficha vinculada al objetivo: aparece como central", async () => {
    const linked = await card("Vinculada", { similarity: 0.8 });
    await card("Otra", { similarity: 0.5 });
    const r = await retrieve([linked.cardId]);
    expect(r.hits[0]).toMatchObject({ cardId: linked.cardId, role: "central" });
    expect(r.sufficient).toBe(true);
  });

  it("pregunta sobre una ficha aprobada NO vinculada: se recupera como complementaria", async () => {
    const linked = await card("Vinculada poco relevante", { similarity: 0.35 });
    const unlinked = await card("No vinculada que responde", { similarity: 0.85 });
    const r = await retrieve([linked.cardId]);
    expect(r.hits.find((h) => h.cardId === unlinked.cardId)).toMatchObject({ role: "complementario" });
    expect(r.hits[0]!.cardId).toBe(unlinked.cardId);
  });

  it("fichas prioritarias fuera del top global igual se consideran", async () => {
    for (let i = 0; i < 15; i++) await card(`Global ${i}`, { similarity: 0.9 - i * 0.01 });
    const linked = await card("Vinculada fuera del top", { similarity: 0.6 });
    const r = await retrieve([linked.cardId]);
    expect(r.hits.find((h) => h.cardId === linked.cardId)).toMatchObject({ role: "central" });
    expect(r.consideredCards).toBeGreaterThan(12);
  });

  it("pregunta sin evidencia suficiente: no devuelve ruido y lo señala", async () => {
    const linked = await card("Lejana", { similarity: 0.2 });
    await card("Otra lejana", { similarity: 0.15 });
    const r = await retrieve([linked.cardId]);
    expect(r.hits).toHaveLength(0);
    expect(r.sufficient).toBe(false);
  });

  it("contenido interno operativo: disponible y rotulado, nunca como autorizado comercial", async () => {
    const op = await card("Circuito operativo interno", { similarity: 0.8, usage: "internal_operational" });
    const r = await retrieve([]);
    expect(r.hits[0]).toMatchObject({ cardId: op.cardId, internalUse: true, usageClassification: "internal_operational" });
  });

  it("excluye pendientes, rechazadas, incorporadas (supersedidas) y con conflicto abierto", async () => {
    const ok = await card("Aprobada", { similarity: 0.6 });
    const pending = await card("Pendiente", { similarity: 0.95, status: "pending_review" });
    const rejected = await card("Rechazada", { similarity: 0.95, status: "rejected" });
    const superseded = await card("Incorporada", { similarity: 0.95 });
    await getDb()
      .update(knowledgeCards)
      .set({ supersededByCardId: ok.cardId, supersededReason: "consolidation", supersededAt: new Date() })
      .where(eq(knowledgeCards.id, superseded.cardId));
    const conflicted = await card("Con conflicto", { similarity: 0.95 });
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
    const r = await retrieve([pending.cardId, rejected.cardId, superseded.cardId, conflicted.cardId]);
    expect(r.hits.map((h) => h.cardId)).toEqual([ok.cardId]);
  });

  it("aísla producto y mercado", async () => {
    const [other] = await getDb()
      .insert(products)
      .values({ organizationId: s.org.id, slug: "otro", name: "Otro producto" })
      .returning();
    const mine = await card("Mía", { similarity: 0.6 });
    const co = await card("Colombia", { similarity: 0.95, marketId: s.co.id });
    const otherProduct = await card("Otro producto", { similarity: 0.95, productId: other!.id });
    const r = await retrieve([co.cardId, otherProduct.cardId]);
    expect(r.hits.map((h) => h.cardId)).toEqual([mine.cardId]);
    // Un usuario sin acceso al mercado no puede consultar.
    await expect(
      retrieveCoachKnowledgeByVector(
        s.rep,
        { query: "pregunta", productId: s.product.id, marketId: s.co.id, priorityCardIds: [] },
        QUERY,
        MODEL,
      ),
    ).rejects.toThrow();
  });

  it("sin autorización comercial nada se presenta como comercial autorizado", async () => {
    await card("Educativa", { similarity: 0.8 });
    await card("Interna", { similarity: 0.75, usage: "internal_operational" });
    const r = await retrieve([]);
    expect(r.hits).toHaveLength(2);
    expect(r.hits.some((h) => h.usageClassification === "commercial_authorized")).toBe(false);
    // Control positivo: solo con autorización comercial registrada aparece como tal.
    const authorized = await card("Autorizada comercialmente", { similarity: 0.7, usage: "commercial_authorized" });
    const r2 = await retrieve([]);
    expect(r2.hits.find((h) => h.cardId === authorized.cardId)!.usageClassification).toBe("commercial_authorized");
  });

  it("de punta a punta: el coach recibe la vinculada (central) y la no vinculada (complementaria)", async () => {
    await seedPedagogy(getDb(), { organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, actorId: s.admin.userId });
    let captured = "";
    const fixedQuery: EmbeddingProvider = {
      name: "test",
      model: MODEL,
      dimensions: EMBEDDING_DIMENSIONS,
      embed: async (texts: string[]) => ({ vectors: texts.map(() => QUERY), usage: {}, provider: "test", model: MODEL }),
    };
    setAiProvidersForTests({
      chat: new FakeChatProvider((user) => {
        captured = user;
        return {
          message: "Respuesta",
          actions: [{ type: "ASK_QUESTION", question: "¿Seguimos?", expectedFocus: null, suggestions: [] }],
          usedCardIds: [],
          returnToObjective: true,
        };
      }),
      embedding: fixedQuery,
    });
    const plan = await createLearningPlan(s.rep, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
    const session = await startCoachSession(s.rep, { planId: plan.id });
    const [row] = await getDb().select().from(learningSessions).where(eq(learningSessions.id, session.id));
    expect(row!.activeObjectiveId).toBeTruthy();
    const linked = await card("Ficha vinculada al objetivo", { similarity: 0.5 });
    const unlinked = await card("Ficha aprobada no vinculada", { similarity: 0.85 });
    await getDb().insert(objectiveCardLinks).values({ objectiveId: row!.activeObjectiveId!, cardId: linked.cardId });

    await replyInSession(s.rep, session.id, { text: "Pregunta sobre un tema aprobado no vinculado" });
    const data = JSON.parse(captured.split('"""')[1]!) as {
      approvedKnowledge: { cardId: string; role: string }[];
      evidenceSufficient: boolean;
    };
    const roles = Object.fromEntries(data.approvedKnowledge.map((k) => [k.cardId, k.role]));
    expect(roles[linked.cardId]).toMatch(/^central/);
    expect(roles[unlinked.cardId]).toMatch(/^complementaria/);
    expect(data.evidenceSufficient).toBe(true);
  });
});
