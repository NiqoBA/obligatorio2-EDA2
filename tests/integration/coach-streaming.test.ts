import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import {
  aiInvocations,
  cardEmbeddings,
  EMBEDDING_DIMENSIONS,
  knowledgeCardVersions,
  knowledgeCards,
  learningMessages,
  learningSessions,
} from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import type { EmbeddingProvider } from "@/modules/ai/types";
import type { Actor } from "@/modules/auth/permissions";
import {
  type CoachStreamEvent,
  getActiveCoachSession,
  getTrainingChat,
  listTrainingChats,
  startCoachSession,
  streamCoachTurn,
} from "@/modules/learning/coach-service";
import { createLearningPlan } from "@/modules/learning/plan-service";
import { FakeStreamingChatProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

const authState: { actor: Actor | null } = { actor: null };
vi.mock("@/lib/auth/current", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/current")>()),
  requireActor: async () => authState.actor!,
}));

const MODEL = "test-model";
const QUERY = (() => {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[0] = 1;
  return v;
})();
const MESSAGE = "**El puntaje pCR** estima la probabilidad de respuesta.\n\n- No es certeza\n- Depende del contexto";

describe("Coach · streaming real de la respuesta", () => {
  let s: Scenario;
  let chat: FakeStreamingChatProvider;
  let cardId: string;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
    await seedPedagogy(getDb(), { organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, actorId: s.admin.userId });
    chat = new FakeStreamingChatProvider((user) => {
      const data = JSON.parse(user.split('"""')[1]!) as { approvedKnowledge: { cardId: string }[] };
      return {
        message: MESSAGE,
        actions: [{ type: "ASK_QUESTION", question: "¿Seguimos?", expectedFocus: null, suggestions: ["Sí", "Repasemos"] }],
        usedCardIds: data.approvedKnowledge.map((k) => k.cardId),
        returnToObjective: true,
      };
    });
    const fixedQuery: EmbeddingProvider = {
      name: "test",
      model: MODEL,
      dimensions: EMBEDDING_DIMENSIONS,
      embed: async (texts: string[]) => ({ vectors: texts.map(() => QUERY), usage: {}, provider: "test", model: MODEL }),
    };
    setAiProvidersForTests({ chat, embedding: fixedQuery });
    cardId = await approvedCard("Ficha aprobada sobre pCR", s.product.id, s.mx.id);
  });

  afterAll(async () => {
    setAiProvidersForTests({ chat: undefined, embedding: undefined });
    await closeDb();
  });

  async function approvedCard(title: string, productId: string, marketId: string) {
    const db = getDb();
    const [c] = await db.insert(knowledgeCards).values({ organizationId: s.org.id, productId, marketId }).returning();
    const [v] = await db
      .insert(knowledgeCardVersions)
      .values({
        cardId: c!.id,
        versionNumber: 1,
        status: "approved",
        origin: "manual",
        title,
        mainConcept: title,
        introExplanation: title,
        advancedExplanation: "",
        difficulty: "basic",
        contentType: "scientific_evidence",
        usageClassification: "scientific_educational",
        reviewerId: s.manager2.userId,
        reviewedAt: new Date(),
        expiresAt: new Date(Date.now() + 86_400_000 * 300),
      })
      .returning();
    await db.update(knowledgeCards).set({ currentVersionId: v!.id, publishedVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
    const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    vec[0] = 0.8;
    vec[1] = 0.6;
    await db.insert(cardEmbeddings).values({
      cardVersionId: v!.id,
      segmentIndex: 0,
      content: title,
      contentSha256: "y".repeat(64),
      provider: "test",
      model: MODEL,
      embedding: vec,
    });
    return c!.id;
  }

  async function session(actor = s.rep) {
    const plan = await createLearningPlan(actor, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
    return startCoachSession(actor, { planId: plan.id });
  }

  async function run(sessionId: string, text: string, clientMessageId: string, signal?: AbortSignal, actor = s.rep) {
    const events: CoachStreamEvent[] = [];
    await streamCoachTurn(actor, sessionId, { text, clientMessageId }, { emit: (e) => events.push(e), signal });
    return events;
  }

  const messages = (sessionId: string) =>
    getDb().select().from(learningMessages).where(eq(learningMessages.sessionId, sessionId));

  it("orden: confirmación del usuario, fragmentos progresivos y respuesta persistida con citas", async () => {
    const sess = await session();
    const id = crypto.randomUUID();
    const events = await run(sess.id, "¿Qué es el pCR?", id);
    expect(events[0]).toEqual({ type: "user_message", id });
    const deltas = events.filter((e) => e.type === "delta");
    expect(deltas.length).toBeGreaterThan(5);
    expect(deltas.map((d) => (d as { text: string }).text).join("")).toBe(MESSAGE);
    const done = events.at(-1) as Extract<CoachStreamEvent, { type: "done" }>;
    expect(done.type).toBe("done");
    expect(done.replayed).toBe(false);
    expect(done.message.content).toBe(MESSAGE);
    expect((done.message.citations as { cardId: string }[]).map((c) => c.cardId)).toEqual([cardId]);
    const rows = await messages(sess.id);
    expect(rows.filter((m) => m.role === "user").map((m) => m.id)).toContain(id);
    expect(rows.filter((m) => m.role === "coach" && m.content === MESSAGE)).toHaveLength(1);
    const inv = await getDb().select().from(aiInvocations).where(eq(aiInvocations.purpose, "coach_turn"));
    expect(inv.at(-1)!.status).toBe("succeeded");
  });

  it("los fragmentos llegan antes de que termine la generación (streaming real, no simulado)", async () => {
    const sess = await session();
    const seen: number[] = [];
    let deltasAtChunk3 = -1;
    const events: CoachStreamEvent[] = [];
    chat.onChunk = (k) => {
      seen.push(k);
      if (k === 3) deltasAtChunk3 = events.filter((e) => e.type === "delta").length;
    };
    await streamCoachTurn(s.rep, sess.id, { text: "hola", clientMessageId: crypto.randomUUID() }, { emit: (e) => events.push(e) });
    // While the provider was still producing chunk 3, deltas had already been emitted.
    expect(deltasAtChunk3).toBeGreaterThan(0);
    expect(seen.length).toBeGreaterThan(10);
  });

  it("error antes del streaming: no persiste respuesta, conserva el mensaje y el reintento no duplica", async () => {
    const sess = await session();
    const id = crypto.randomUUID();
    chat.failBefore = true;
    const events = await run(sess.id, "pregunta", id);
    expect(events.map((e) => e.type)).toEqual(["user_message", "error"]);
    expect((events[1] as { retryable: boolean }).retryable).toBe(true);
    const before = await messages(sess.id);
    const coachBefore = before.filter((m) => m.role === "coach").length;

    chat.failBefore = false;
    const retry = await run(sess.id, "pregunta", id);
    expect(retry.at(-1)!.type).toBe("done");
    const after = await messages(sess.id);
    expect(after.filter((m) => m.id === id)).toHaveLength(1);
    expect(after.filter((m) => m.role === "coach").length).toBe(coachBefore + 1);
  });

  it("error durante el streaming: descarta el texto parcial (nunca se guarda)", async () => {
    const sess = await session();
    chat.failAfterChunks = 6;
    const events = await run(sess.id, "pregunta", crypto.randomUUID());
    expect(events.some((e) => e.type === "delta")).toBe(true);
    const err = events.at(-1) as Extract<CoachStreamEvent, { type: "error" }>;
    expect(err).toMatchObject({ type: "error", retryable: true, partialDiscarded: true });
    const rows = await messages(sess.id);
    expect(rows.filter((m) => m.role === "coach" && m.content.startsWith("**El"))).toHaveLength(0);
  });

  it("cancelación del cliente: no se guarda nada parcial y el reintento regenera una sola vez", async () => {
    const sess = await session();
    const id = crypto.randomUUID();
    const ac = new AbortController();
    chat.onChunk = (k) => {
      if (k === 4) ac.abort();
    };
    const events = await run(sess.id, "pregunta", id, ac.signal);
    expect(events.some((e) => e.type === "done")).toBe(false);
    expect((await messages(sess.id)).filter((m) => m.content === MESSAGE)).toHaveLength(0);
    const inv = await getDb().select().from(aiInvocations).where(eq(aiInvocations.purpose, "coach_turn"));
    expect(inv.at(-1)!.errorMessage).toMatch(/cancelled/);

    chat.onChunk = undefined;
    await run(sess.id, "pregunta", id);
    await run(sess.id, "pregunta", id); // repeated retry after success → replay, no new generation
    const rows = await messages(sess.id);
    expect(rows.filter((m) => m.content === MESSAGE)).toHaveLength(1);
    expect(rows.filter((m) => m.id === id)).toHaveLength(1);
  });

  it("reintento tras una respuesta exitosa: la reproduce sin llamar a la IA", async () => {
    const sess = await session();
    const id = crypto.randomUUID();
    await run(sess.id, "pregunta", id);
    const calls = chat.calls.length;
    const replay = await run(sess.id, "pregunta", id);
    expect(replay.at(-1)).toMatchObject({ type: "done", replayed: true });
    expect(chat.calls.length).toBe(calls);
  });

  it("un turno a la vez por sesión", async () => {
    const sess = await session();
    let release: (() => void) | undefined;
    chat.onChunk = (k) => (k === 0 ? new Promise<void>((r) => (release = r)) : undefined);
    const first = run(sess.id, "uno", crypto.randomUUID());
    // Wait until the first turn is really streaming (not a fixed delay: slower under a full run).
    for (let i = 0; i < 200 && !release; i++) await new Promise((r) => setTimeout(r, 10));
    await expect(run(sess.id, "dos", crypto.randomUUID())).rejects.toThrow(/en curso/);
    release!();
    await first;
  });

  it("aislamiento entre usuarios y sesiones", async () => {
    const mine = await session(s.rep);
    const id = crypto.randomUUID();
    await run(mine.id, "pregunta", id);
    // Another user cannot stream into my session.
    await expect(run(mine.id, "hola", crypto.randomUUID(), undefined, s.manager)).rejects.toThrow();
    // Reusing my message id in another session is rejected (no cross-session replay).
    const other = await session(s.manager);
    await expect(run(other.id, "hola", id, undefined, s.manager)).rejects.toThrow(/inválido/);
  });

  it("usa los filtros RAG actuales: solo fichas aprobadas del producto y mercado", async () => {
    const otherMarket = await approvedCard("Ficha de Colombia", s.product.id, s.co.id);
    const sess = await session();
    const events = await run(sess.id, "pregunta", crypto.randomUUID());
    const done = events.at(-1) as Extract<CoachStreamEvent, { type: "done" }>;
    const cited = (done.message.citations as { cardId: string }[]).map((c) => c.cardId);
    expect(cited).toContain(cardId);
    expect(cited).not.toContain(otherMarket);
    const prompt = chat.calls.at(-1)!.user;
    expect(prompt).toContain("central") ;
    expect(prompt).not.toContain("Ficha de Colombia");
  });

  it("route handler: NDJSON en varios trozos, con cabeceras de streaming", async () => {
    const sess = await session();
    authState.actor = s.rep;
    const { POST } = await import("@/app/api/coach/sessions/[id]/messages/route");
    const res = await POST(
      new Request(`http://localhost/api/coach/sessions/${sess.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "hola", clientMessageId: crypto.randomUUID() }),
      }),
      { params: Promise.resolve({ id: sess.id }) },
    );
    expect(res.headers.get("content-type")).toMatch(/ndjson/);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let chunks = 0;
    let body = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks++;
      body += decoder.decode(value);
    }
    const lines = body.trim().split("\n").map((l) => JSON.parse(l) as { type: string });
    expect(chunks).toBeGreaterThan(3);
    expect(lines[0]!.type).toBe("user_message");
    expect(lines.at(-1)!.type).toBe("done");
    const coach = await getDb()
      .select()
      .from(learningMessages)
      .where(and(eq(learningMessages.sessionId, sess.id), eq(learningMessages.role, "coach")));
    expect(coach.some((m) => m.content === MESSAGE)).toBe(true);
  });

  describe("Coach junto a la presentación (chats de capacitación)", () => {
    const scope = () => ({ productId: s.product.id, marketId: s.mx.id, isDemo: false });
    async function panelTurn(sessionId: string, text: string, clientMessageId = crypto.randomUUID(), actor = s.rep) {
      const events: CoachStreamEvent[] = [];
      await streamCoachTurn(actor, sessionId, { text, clientMessageId, newTraining: true } as never, { emit: (e) => events.push(e), newTrainingScope: scope() });
      return events;
    }
    const sessionsOf = (userId: string) => getDb().select().from(learningSessions).where(eq(learningSessions.userId, userId));

    it("el chat se crea con su primera pregunta (sin bienvenida) y un reintento no duplica", async () => {
      await createLearningPlan(s.rep, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
      // Opening the panel creates nothing: there is no call until the first question.
      expect(await listTrainingChats(s.rep, scope())).toEqual([]);
      expect(await sessionsOf(s.rep.userId)).toEqual([]);

      const id = crypto.randomUUID();
      const clientId = crypto.randomUUID();
      const first = await panelTurn(id, "¿Qué estima el puntaje pCR?", clientId);
      expect(first[0]!.type).toBe("user_message");
      expect(first.at(-1)!.type).toBe("done");
      const replay = await panelTurn(id, "¿Qué estima el puntaje pCR?", clientId);
      expect((replay.at(-1) as Extract<CoachStreamEvent, { type: "done" }>).replayed).toBe(true);

      const rows = await sessionsOf(s.rep.userId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id, kind: "coach", title: "¿Qué estima el puntaje pCR?", productId: s.product.id, marketId: s.mx.id });
      expect((await messages(id)).map((m) => m.role).sort()).toEqual(["coach", "user"]);

      // Follow-ups in the same chat; it is listed and loads only when chosen.
      await run(id, "¿Y qué no indica?", crypto.randomUUID());
      const list = await listTrainingChats(s.rep, scope());
      expect(list.map((c) => [c.id, c.title])).toEqual([[id, "¿Qué estima el puntaje pCR?"]]);
      expect((await getTrainingChat(s.rep, id, scope())).messages).toHaveLength(4);
    });

    it("una pregunta rechazada (datos de pacientes) no crea el chat", async () => {
      await createLearningPlan(s.rep, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
      const id = crypto.randomUUID();
      await expect(panelTurn(id, "Mi paciente Juana Pérez López tiene CURP PELJ800101MDFRPN09")).rejects.toMatchObject({ code: "VALIDATION" });
      expect(await sessionsOf(s.rep.userId)).toEqual([]);
    });

    it("sin plan activo no crea nada y lo explica", async () => {
      await expect(panelTurn(crypto.randomUUID(), "¿Qué es la pCR?")).rejects.toMatchObject({ code: "VALIDATION" });
      expect(await sessionsOf(s.rep.userId)).toEqual([]);
    });

    it("la página del Coach conserva su sesión; el panel lista ambas cuando tienen consultas", async () => {
      const main = await session();
      // The coach page session has only its welcome: not listed yet.
      expect(await listTrainingChats(s.rep, scope())).toEqual([]);
      const panelId = crypto.randomUUID();
      await panelTurn(panelId, "¿Qué estima el puntaje pCR?");
      // The coach page still resumes its own session, never the (newer) panel chat.
      expect((await getActiveCoachSession(s.rep, { ...scope(), planId: main.plan!.id }))!.id).toBe(main.id);
      expect((await startCoachSession(s.rep, { planId: main.plan!.id })).id).toBe(main.id);

      await run(main.id, "Explicame la pCR desde cero", crypto.randomUUID());
      const list = await listTrainingChats(s.rep, scope());
      expect(list.map((c) => c.id).sort()).toEqual([main.id, panelId].sort());
      expect(list.find((c) => c.id === main.id)!.title).toBe("Explicame la pCR desde cero");
    });

    it("privado y dentro del producto y mercado autorizados", async () => {
      await createLearningPlan(s.rep, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
      const id = crypto.randomUUID();
      await panelTurn(id, "¿Qué estima el puntaje pCR?");
      await createLearningPlan(s.manager, { productId: s.product.id, marketId: s.mx.id, route: "from_scratch" });
      // Another user: not listed, not loadable, and the same id cannot be taken over.
      expect(await listTrainingChats(s.manager, scope())).toEqual([]);
      await expect(getTrainingChat(s.manager, id, scope())).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(panelTurn(id, "Hola", crypto.randomUUID(), s.manager)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await messages(id)).toHaveLength(2);
      // Another market (no access) or demo mode: nothing.
      const co = { productId: s.product.id, marketId: s.co.id, isDemo: false };
      await expect(listTrainingChats(s.rep, co)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(getTrainingChat(s.rep, id, co)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await listTrainingChats(s.rep, { ...scope(), isDemo: true })).toEqual([]);
    });
  });
});
