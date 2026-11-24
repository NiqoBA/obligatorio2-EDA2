/**
 * «Coach» (menú lateral) — conversaciones privadas por usuario, alcance producto × mercado, mensaje
 * aprobado vs. explicación interna, sin respaldo, y progreso intacto. Con DOBLES (sin OpenAI).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import {
  auditLogs,
  cardEmbeddings,
  commercialClaims,
  competencyEvidence,
  competencyMastery,
  EMBEDDING_DIMENSIONS,
  knowledgeCardVersions,
  knowledgeCards,
  learningMessages,
  learningSessions,
  objectiveProgress,
  userMarketAssignments,
  users,
} from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import type { EmbeddingProvider } from "@/modules/ai/types";
import type { Actor } from "@/modules/auth/permissions";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { type ConsultAction, createConsultChat, deleteConsultChat, getConsultChat, listConsultChats, withoutManagerReferral, withoutNoShareableSentence, withoutUnbackedSubstitutionClaims } from "@/modules/learning/coach-consult";
import { activeTurns } from "@/modules/learning/active-turns";
import { type CoachStreamEvent, streamCoachTurn } from "@/modules/learning/coach-service";
import { FakeStreamingChatProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

const MODEL = "test-model";
const vec = (a: number, b: number) => {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[0] = a;
  v[1] = b;
  return v;
};
/** Questions about «pCR» land on the card; anything else is orthogonal (no backing). */
const embedder: EmbeddingProvider = {
  name: "test",
  model: MODEL,
  dimensions: EMBEDDING_DIMENSIONS,
  embed: async (texts: string[]) => ({ vectors: texts.map((t) => (/pcr/i.test(t) ? vec(1, 0) : vec(0, 0).map((_, i) => (i === 5 ? 1 : 0)))), usage: {}, provider: "test", model: MODEL }),
};

type Data = { approvedKnowledge: { cardId: string }[]; approvedCommercialClaims: { claimCode: string }[]; evidenceSufficient: boolean };
const question = (user: string) => user.split("Pregunta del representante: ")[1] ?? "";
const data = (user: string) => JSON.parse(user.split('"""')[1]!) as Data;

describe("Coach · conversaciones generales", () => {
  let s: Scenario;
  let cardId: string;
  let claimId: string;

  beforeEach(async () => {
    await resetDatabase();
    s = await createScenario();
    const chat = new FakeStreamingChatProvider((user) => {
      const q = question(user);
      const d = data(user);
      if (/decir/i.test(q)) {
        return {
          intent: "what_to_say",
          backedByData: true,
          // Without an applicable claim the model restates «no approved message» (the UI already says it once).
          message: d.approvedCommercialClaims.length
            ? "Uso interno: usalo solo si pregunta por la respuesta patológica completa."
            : "No hay un mensaje aprobado para compartir sobre esto en México; consultalo con tu gerente.\n\n- Uso interno: la pCR es la respuesta patológica completa.",
          // One real code and one INVENTED: only the approved one may reach the screen.
          shareClaimCodes: [...d.approvedCommercialClaims.map((c) => c.claimCode), "INVENTADO-1"],
          followUps: [],
          usedCardIds: d.approvedKnowledge.map((k) => k.cardId),
        };
      }
      return {
        intent: "product_question",
        // The double always CLAIMS support: the server must still require real backing.
        backedByData: true,
        message: d.approvedKnowledge.length ? "La pCR es la respuesta patológica completa." : "Respuesta sin fuentes.",
        shareClaimCodes: [],
        followUps: ["¿Qué limitaciones tiene?"],
        usedCardIds: d.approvedKnowledge.map((k) => k.cardId),
      };
    });
    setAiProvidersForTests({ chat, embedding: embedder });
    cardId = await approvedCard("Qué es la pCR", s.mx.id);
    claimId = await claim("HER2DX-MX-01", "HER2DX informa la probabilidad de pCR.", s.mx.id);
    await claim("HER2DX-CO-01", "Texto aprobado solo para Colombia.", s.co.id);
  });

  afterAll(async () => {
    setAiProvidersForTests({ chat: undefined, embedding: undefined });
    await closeDb();
  });

  async function approvedCard(title: string, marketId: string) {
    const db = getDb();
    const [c] = await db.insert(knowledgeCards).values({ organizationId: s.org.id, productId: s.product.id, marketId }).returning();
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
    await db.insert(cardEmbeddings).values({ cardVersionId: v!.id, segmentIndex: 0, content: title, contentSha256: "y".repeat(64), provider: "test", model: MODEL, embedding: vec(0.8, 0.6) });
    return c!.id;
  }

  async function claim(code: string, exactText: string, marketId: string) {
    const [c] = await getDb()
      .insert(commercialClaims)
      // A claim is approved in its market's language (CO = es-CO), as createClaimDraft stores it.
      .values({ organizationId: s.org.id, productId: s.product.id, marketId, locale: marketId === s.co.id ? "es-CO" : "es-MX", claimCode: code, exactText, allowedContext: "Si el médico pregunta por pCR.", mandatoryLimitations: "No es una garantía de respuesta.", status: "approved", approvedAt: new Date() })
      .returning();
    return c!.id;
  }

  async function rep(label: string, marketIds: string[]): Promise<Actor> {
    const authUserId = randomUUID();
    const [u] = await getDb().insert(users).values({ authUserId, organizationId: s.org.id, email: `${label}-${authUserId}@test.local`, name: label, role: "representative" }).returning();
    for (const marketId of marketIds) await getDb().insert(userMarketAssignments).values({ userId: u!.id, marketId });
    return (await loadActorByAuthUserId(authUserId))!;
  }

  async function ask(actor: Actor, chatId: string, text: string, clientMessageId = randomUUID()) {
    const events: CoachStreamEvent[] = [];
    await streamCoachTurn(actor, chatId, { text, clientMessageId }, { emit: (e) => events.push(e) });
    return events;
  }
  const mxScope = () => ({ productId: s.product.id, marketId: s.mx.id });
  const done = (events: CoachStreamEvent[]) => events.find((e) => e.type === "done") as Extract<CoachStreamEvent, { type: "done" }>;

  it("abre sin plan, responde con fuentes, permite un segundo chat y retomar el primero donde quedó", async () => {
    const first = await createConsultChat(s.rep, mxScope());
    const e1 = await ask(s.rep, first.id, "¿Qué es la pCR?");
    expect(e1[0]!.type).toBe("user_message");
    expect(e1.some((e) => e.type === "delta")).toBe(true);
    const a1 = done(e1).message;
    expect(a1.content).toBe("La pCR es la respuesta patológica completa.");
    expect((a1.action as ConsultAction).status).toBe("answered");
    expect((a1.citations as { cardId: string }[]).map((c) => c.cardId)).toEqual([cardId]);

    // «Nuevo chat»: a second conversation; an empty one is reused, never duplicated.
    const second = await createConsultChat(s.rep, mxScope());
    expect(second.id).not.toBe(first.id);
    expect((await createConsultChat(s.rep, mxScope())).id).toBe(second.id);
    await ask(s.rep, second.id, "¿Qué le puedo decir a la doctora sobre la pCR?");

    const list = await listConsultChats(s.rep, mxScope());
    expect(list.map((c) => c.id)).toEqual([second.id, first.id]);
    expect(list[1]!.title).toBe("¿Qué es la pCR?");

    // Resume the first one where it was left.
    await ask(s.rep, first.id, "¿Y la pCR qué limitaciones tiene?");
    const resumed = await getConsultChat(s.rep, first.id);
    expect(resumed.messages.map((m) => m.role)).toEqual(["user", "coach", "user", "coach"]);
    expect((await listConsultChats(s.rep, mxScope()))[0]!.id).toBe(first.id);
  });

  it("mensaje aprobado para compartir: solo el texto exacto vigente del mercado; lo inventado no aparece", async () => {
    const chat = await createConsultChat(s.rep, mxScope());
    const a = done(await ask(s.rep, chat.id, "¿Qué le puedo decir a la doctora sobre la pCR?")).message;
    const action = a.action as ConsultAction;
    expect(action.intent).toBe("what_to_say");
    expect(action.shareClaims).toEqual([
      expect.objectContaining({ id: claimId, claimCode: "HER2DX-MX-01", exactText: "HER2DX informa la probabilidad de pCR.", mandatoryLimitations: "No es una garantía de respuesta.", current: true }),
    ]);
    expect(action.noShareableMessage).toBe(false);
    expect(a.content).toMatch(/^Uso interno/);

    // Withdrawn later: the history no longer shows its text.
    await getDb().update(commercialClaims).set({ status: "revoked" }).where(eq(commercialClaims.id, claimId));
    const again = await getConsultChat(s.rep, chat.id);
    const stored = again.messages.find((m) => m.role === "coach")!.action as ConsultAction;
    expect(stored.shareClaims).toEqual([expect.objectContaining({ claimCode: "HER2DX-MX-01", exactText: "", current: false })]);

    // Without an approved message for the market: said explicitly, nothing shareable.
    const b = done(await ask(s.rep, chat.id, "¿Qué le puedo decir a la doctora sobre la pCR ahora?")).message;
    expect((b.action as ConsultAction).shareClaims).toEqual([]);
    expect((b.action as ConsultAction).noShareableMessage).toBe(true);
    // …but the internal explanation backed by the market's cards keeps its sources, and the
    // «no approved message» line is not repeated inside the answer.
    expect((b.action as ConsultAction).status).toBe("answered");
    expect((b.citations as { cardId: string }[]).map((c) => c.cardId)).toEqual([cardId]);
    expect(b.content).toBe("- Uso interno: la pCR es la respuesta patológica completa.");
  });

  it("deja una sola derivación al gerente (la del aviso)", () => {
    expect(
      withoutManagerReferral(
        "No hay respaldo aprobado sobre el precio de HER2DX para la paciente ni sobre qué aseguradoras lo reembolsan en México; consultalo con tu gerente antes de responderle al médico.",
      ),
    ).toBe("No hay respaldo aprobado sobre el precio de HER2DX para la paciente ni sobre qué aseguradoras lo reembolsan en México.");
    expect(withoutManagerReferral("No hay respaldo aprobado para esto en México. Consultalo con tu gerente antes de responder.")).toBe("No hay respaldo aprobado para esto en México.");
    expect(withoutManagerReferral("HER2DX integra genes y variables clínicas.")).toBe("HER2DX integra genes y variables clínicas.");
  });

  it("chat nuevo: se crea con su primera pregunta en el mismo envío; un reintento no duplica nada", async () => {
    const chatId = randomUUID();
    const clientMessageId = randomUUID();
    const scope = { productId: s.product.id, marketId: s.mx.id, productName: "HER2DX", marketName: "México" };
    const send = (actor: Actor, id = chatId, msgId = clientMessageId) => {
      const events: CoachStreamEvent[] = [];
      return streamCoachTurn(actor, id, { text: "¿Qué es la pCR?", clientMessageId: msgId, newConsult: true } as never, {
        emit: (e) => events.push(e),
        newChatScope: scope,
      }).then(() => events);
    };
    const first = done(await send(s.rep));
    expect(first.replayed).toBe(false);
    expect((first.message.citations as { cardId: string }[]).map((c) => c.cardId)).toEqual([cardId]);
    const again = done(await send(s.rep));
    expect(again.replayed).toBe(true);
    expect(again.message.id).toBe(first.message.id);
    const sessions = await getDb().select().from(learningSessions).where(eq(learningSessions.id, chatId));
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ userId: s.rep.userId, kind: "consult", marketId: s.mx.id, title: "¿Qué es la pCR?" });
    expect(await getDb().select().from(learningMessages).where(eq(learningMessages.sessionId, chatId))).toHaveLength(2);
    expect((await listConsultChats(s.rep, mxScope())).map((c) => c.id)).toEqual([chatId]);

    // Someone else reusing that id cannot take over or read it.
    const other = await rep("rep-otro-id", [s.mx.id]);
    await expect(send(other, chatId, randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
    // A market outside the actor's access is refused before anything is written.
    await expect(
      streamCoachTurn(s.rep, randomUUID(), { text: "¿Qué es la pCR?", newConsult: true } as never, {
        emit: () => {},
        newChatScope: { ...scope, marketId: s.co.id },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await getDb().select().from(learningMessages).where(eq(learningMessages.sessionId, chatId))).toHaveLength(2);
  });

  it("«no sustituye…» solo con una ficha citada que lo diga; si no, se omite esa parte", () => {
    const msg =
      "Para tu comprensión interna, distinguí HER2DX de la determinación del estado HER2. El puntaje ERBB2 mide expresión de ARNm y no debe sustituir la confirmación diagnóstica estándar de HER2.\n- HER2DX no reemplaza la IHQ.\n- Integra genes y variables clínicas.";
    expect(withoutUnbackedSubstitutionClaims(msg, ["ERBB2-bajo de HER2DX no equivale a HER2-bajo clinicopatológico"])).toBe(
      "Para tu comprensión interna, distinguí HER2DX de la determinación del estado HER2. El puntaje ERBB2 mide expresión de ARNm.\n- Integra genes y variables clínicas.",
    );
    expect(withoutUnbackedSubstitutionClaims(msg, ["Qué representa ERBB2 mRNA y qué no sustituye: no reemplaza la evaluación clínica de HER2."])).toBe(msg);
  });

  it("quita solo la frase que repite «no hay mensaje aprobado»", () => {
    expect(withoutNoShareableSentence("No hay un mensaje aprobado para compartir sobre esta diferencia en México; consultalo con tu gerente.\n- HER2DX integra…")).toBe("- HER2DX integra…");
    expect(withoutNoShareableSentence("No hay mensaje aprobado.")).toBe("");
    expect(withoutNoShareableSentence("HER2DX integra genes y variables clínicas. No hay un mensaje aprobado.")).toBe("HER2DX integra genes y variables clínicas. No hay un mensaje aprobado.");
  });

  it("sin respaldo aprobado: lo dice y no muestra fuentes aunque el modelo afirme lo contrario", async () => {
    const chat = await createConsultChat(s.rep, mxScope());
    const a = done(await ask(s.rep, chat.id, "¿Cuánto cuesta el envío a Monterrey?")).message;
    expect((a.action as ConsultAction).status).toBe("no_support");
    expect(a.citations).toEqual([]);
  });

  it("privado por usuario: otro representante o un gerente no pueden leer, listar ni escribir en la conversación", async () => {
    const chat = await createConsultChat(s.rep, mxScope());
    await ask(s.rep, chat.id, "¿Qué es la pCR?");
    const other = await rep("rep-otro", [s.mx.id]);
    for (const intruder of [other, s.manager, s.admin]) {
      await expect(getConsultChat(intruder, chat.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await listConsultChats(intruder, mxScope())).toEqual([]);
      await expect(ask(intruder, chat.id, "¿Qué es la pCR?")).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    const rows = await getDb().select().from(learningMessages).where(eq(learningMessages.sessionId, chat.id));
    expect(rows).toHaveLength(2); // nothing was written by the intruders
  });

  it("eliminar: solo el dueño, borra conversación y mensajes, audita sin contenido y no corta una respuesta en curso", async () => {
    const keep = await createConsultChat(s.rep, mxScope());
    await ask(s.rep, keep.id, "¿Qué es la pCR?");
    const gone = await createConsultChat(s.rep, mxScope());
    await ask(s.rep, gone.id, "¿Y la pCR qué limitaciones tiene?");

    // Anyone else: it does not exist for them, and nothing is deleted.
    const other = await rep("rep-otro", [s.mx.id]);
    for (const intruder of [other, s.manager, s.admin]) {
      await expect(deleteConsultChat(intruder, gone.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    await expect(deleteConsultChat(s.rep, "no-es-un-id")).rejects.toMatchObject({ code: "NOT_FOUND" });

    // While the coach is answering in it, it is not deleted.
    activeTurns.add(gone.id);
    try {
      await expect(deleteConsultChat(s.rep, gone.id)).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      activeTurns.delete(gone.id);
    }
    expect(await getDb().select().from(learningMessages).where(eq(learningMessages.sessionId, gone.id))).toHaveLength(2);

    await deleteConsultChat(s.rep, gone.id, { ipAddress: "203.0.113.7" });
    expect(await getDb().select().from(learningSessions).where(eq(learningSessions.id, gone.id))).toEqual([]);
    expect(await getDb().select().from(learningMessages).where(eq(learningMessages.sessionId, gone.id))).toEqual([]);
    await expect(getConsultChat(s.rep, gone.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await listConsultChats(s.rep, mxScope())).map((c) => c.id)).toEqual([keep.id]);
    await expect(deleteConsultChat(s.rep, gone.id)).rejects.toMatchObject({ code: "NOT_FOUND" });

    const [audit] = await getDb().select().from(auditLogs).where(eq(auditLogs.action, "coach.consult_deleted"));
    expect(audit).toMatchObject({ actorId: s.rep.userId, entityId: gone.id, marketId: s.mx.id, ipAddress: "203.0.113.7" });
    expect(JSON.stringify(audit!.metadata)).not.toContain("pCR");

    // The other conversation is intact; a lost market does not prevent deleting your own chat.
    expect((await getConsultChat(s.rep, keep.id)).messages).toHaveLength(2);
    await deleteConsultChat({ ...s.rep, marketIds: [] }, keep.id);
    expect(await listConsultChats(s.rep, mxScope())).toEqual([]);
  });

  it("respeta producto y mercado autorizados: sin acceso a CO no puede abrir ni seguir un chat de CO", async () => {
    await expect(createConsultChat(s.rep, { productId: s.product.id, marketId: s.co.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const both = await rep("rep-mx-co", [s.mx.id, s.co.id]);
    const coChat = await createConsultChat(both, { productId: s.product.id, marketId: s.co.id });
    const a = done(await ask(both, coChat.id, "¿Qué le puedo decir a la doctora sobre la pCR?")).message;
    // Colombia's claim only; Mexico's card/claim never leak into a CO conversation.
    expect((a.action as ConsultAction).shareClaims.map((c) => c.claimCode)).toEqual(["HER2DX-CO-01"]);
    expect(a.citations).toEqual([]);
    // Access to CO withdrawn → the conversation is no longer reachable.
    const lost = { ...both, marketIds: [s.mx.id] };
    await expect(getConsultChat(lost, coChat.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("consultar al Coach no cambia el progreso, rechaza datos de pacientes y un reintento no duplica", async () => {
    const chat = await createConsultChat(s.rep, mxScope());
    const id = randomUUID();
    await ask(s.rep, chat.id, "¿Qué es la pCR?", id);
    const replay = await ask(s.rep, chat.id, "¿Qué es la pCR?", id);
    expect(done(replay).replayed).toBe(true);
    await expect(ask(s.rep, chat.id, "Mi paciente Juana Pérez López tiene CURP PELJ800101MDFRPN09")).rejects.toMatchObject({ code: "VALIDATION" });
    const db = getDb();
    expect(await db.select().from(learningMessages).where(eq(learningMessages.sessionId, chat.id))).toHaveLength(2);
    expect(await db.select().from(competencyEvidence)).toHaveLength(0);
    expect(await db.select().from(competencyMastery)).toHaveLength(0);
    expect(await db.select().from(objectiveProgress)).toHaveLength(0);
    const [row] = await db.select().from(learningSessions).where(eq(learningSessions.id, chat.id));
    expect(row).toMatchObject({ kind: "consult", planId: null, activeObjectiveId: null });
  });
});
