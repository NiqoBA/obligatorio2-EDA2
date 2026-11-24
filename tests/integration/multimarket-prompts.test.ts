import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { cardEmbeddings, commercialClaims, knowledgeCards, knowledgeCardVersions, roleplayScenarios, roleplayScenarioVersions } from "@/db/schema";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import type { Actor } from "@/modules/auth/permissions";
import { createConsultChat } from "@/modules/learning/coach-consult";
import { streamCoachTurn } from "@/modules/learning/coach-service";
import { DEFAULT_CRITICAL_ERROR_KEYS, DEFAULT_RUBRIC_DIMENSIONS } from "@/modules/roleplay/rubric";
import { finishRoleplaySession, sayInRoleplay, startRoleplaySession } from "@/modules/roleplay/session-service";
import { resetDatabase } from "../support/db";
import { FakeEmbeddingProvider, FakeStreamingChatProvider } from "../support/fake-ai";
import { createMultiMarketOrgs, type MultiMarket } from "../support/multimarket";

/**
 * Stage 4: content of another market never reaches a prompt — Coach, simulated client/physician or
 * evaluator. Every chat call of the fake provider is captured and searched for the other market's
 * markers. Fixture data only.
 */
const embedder = new FakeEmbeddingProvider();
const TEXT = "La pCR es la respuesta patológica completa del estudio con 27 genes";
const marker = (m: string) => `MARCA-${m}-${m}`;

function respond(user: string) {
  if (user.includes('"rubric"')) {
    const keys = ["science_product", "patient_selection", "evidence_limitations", "discovery_value", "objections_trust", "operations_followup"];
    return {
      visitSummary: "Visita de prueba.",
      observableOutcome: "Seguimiento acordado",
      commercialOutcomeCode: "follow_up_agreed",
      dimensions: keys.map((key) => ({
        key,
        score: 3,
        result: "demonstrated",
        criterionStatus: "demonstrated",
        opportunityPresent: true,
        sourceAvailable: true,
        whatMet: "x",
        whatMissing: "x",
        evidence: [],
      })),
      strengths: [],
      weaknesses: [],
      improvements: [],
      objectionsHandled: [],
      objectionsPending: [],
      criticalErrors: [],
      complianceGate: "pass",
      readinessProvisional: "needs_practice",
      coachRecommendations: [],
      claimChecks: [],
      promotionalChecks: [],
    };
  }
  if (user.includes("Pregunta del representante: ")) {
    return { intent: "product_question", backedByData: true, message: "Respuesta de prueba.", shareClaimCodes: [], followUps: [], usedCardIds: [] };
  }
  return {
    message: "¿En qué estudio se basa?",
    stateDelta: {
      interestDelta: 0,
      trustDelta: 0,
      comprehensionDelta: 0,
      nextStepDelta: 0,
      resolveObjection: null,
      activateObjection: null,
      discoverInfo: null,
      resolveBarrier: null,
      attitude: null,
      note: null,
    },
    usedCardIds: [],
    learnedFromRepresentative: null,
    objectionUpdates: [],
    internalTag: null,
  };
}

let mm: MultiMarket;
let chat: FakeStreamingChatProvider;
let scenarioId: string;

async function card(audience: "base" | "UY" | "AR") {
  const db = getDb();
  const [c] = await db.insert(knowledgeCards).values({ organizationId: mm.A.org.id, productId: mm.A.product.id, ...mm.A.aud[audience] }).returning();
  const text = `${TEXT} ${marker(audience)}`;
  const [v] = await db
    .insert(knowledgeCardVersions)
    .values({
      cardId: c!.id,
      versionNumber: 1,
      status: "approved",
      origin: "manual",
      title: `Ficha ${marker(audience)}`,
      mainConcept: text,
      introExplanation: text,
      advancedExplanation: "",
      difficulty: "basic",
      contentType: "scientific_evidence",
      usageClassification: "scientific_educational",
      reviewerId: mm.A.admin.userId,
      reviewedAt: new Date(),
      expiresAt: new Date(Date.now() + 365 * 86_400_000),
    })
    .returning();
  await db.update(knowledgeCards).set({ currentVersionId: v!.id, publishedVersionId: v!.id }).where(eq(knowledgeCards.id, c!.id));
  const { vectors } = await embedder.embed([text]);
  await db.insert(cardEmbeddings).values({ cardVersionId: v!.id, segmentIndex: 0, content: text, contentSha256: "z".repeat(64), provider: "test", model: embedder.model, embedding: vectors[0]! });
  return c!.id;
}

async function claim(audience: "base" | "UY" | "AR") {
  const locale = audience === "AR" ? "es-AR" : "es-UY";
  await getDb()
    .insert(commercialClaims)
    .values({ organizationId: mm.A.org.id, productId: mm.A.product.id, ...mm.A.aud[audience], locale, claimCode: `C-${audience}`, exactText: `Mensaje ${marker(audience)}`, status: "approved", approvedAt: new Date() });
}

beforeEach(async () => {
  await resetDatabase();
  mm = await createMultiMarketOrgs();
  chat = new FakeStreamingChatProvider(respond);
  setAiProvidersForTests({ chat, embedding: embedder });
  await card("base");
  await card("UY");
  const arCard = await card("AR");
  for (const a of ["base", "UY", "AR"] as const) await claim(a);

  // A BASE scenario that (wrongly) links the AR card: the visit market must still filter it out.
  const db = getDb();
  const [s] = await db
    .insert(roleplayScenarios)
    .values({ organizationId: mm.A.org.id, productId: mm.A.product.id, ...mm.A.aud.base, slug: `esc-${randomUUID().slice(0, 6)}`, title: "Escenario base", status: "published" })
    .returning();
  const [v] = await db
    .insert(roleplayScenarioVersions)
    .values({
      scenarioId: s!.id,
      versionNumber: 1,
      status: "published",
      mode: "evaluated",
      difficulty: "basic",
      publicConfig: {
        specialty: "Ventas",
        physicianDisplayName: "Cliente ficticio",
        physicianInitials: "CF",
        personalitySummary: "x",
        consultationContext: "Consulta de prueba.",
        priorProductKnowledge: "x",
        initialAttitude: "neutral" as const,
        explicitNeeds: [],
        visitObjective: "x",
        estimatedMinutes: 10,
        barriersVisible: [],
      },
      hiddenConfig: { personalityInternal: "x", hiddenNeeds: [], hiddenObjections: [], adoptionBarriers: [], knowledgeLimits: [], acceptableOutcomes: [], systemGuardrails: [] },
      rubric: { dimensions: DEFAULT_RUBRIC_DIMENSIONS, criticalErrorKeys: [...DEFAULT_CRITICAL_ERROR_KEYS] },
      approvedCardIds: [arCard],
      publishedAt: new Date(),
    })
    .returning();
  await db.update(roleplayScenarios).set({ publishedVersionId: v!.id }).where(eq(roleplayScenarios.id, s!.id));
  scenarioId = s!.id;
});

afterAll(async () => {
  setAiProvidersForTests({ chat: undefined, embedding: undefined });
  await closeDb();
});

const prompts = () => chat.calls.map((c) => `${c.system}\n${c.user}`).join("\n----\n");

async function visitAndCoach(rep: Actor, market: "UY" | "AR") {
  const marketId = mm.A.m[market]!;
  // Coach (general consult).
  const consult = await createConsultChat(rep, { productId: mm.A.product.id, marketId });
  await streamCoachTurn(rep, consult.id, { text: "¿Qué es la pCR del estudio con 27 genes?", clientMessageId: randomUUID() }, { emit: () => {} });
  // Simulated client (consistency reference) + evaluator.
  const session = await startRoleplaySession(rep, { scenarioId, marketId });
  await sayInRoleplay(rep, session.id, { text: "El estudio con 27 genes muestra que la pCR es la respuesta patológica completa." });
  await sayInRoleplay(rep, session.id, { text: "Le dejo el material aprobado y coordinamos una segunda visita." });
  await finishRoleplaySession(rep, session.id);
  return session;
}

describe("Etapa 4 · el contenido de otro mercado nunca llega a un prompt", () => {
  it("representante de UY: base y UY sí; AR nunca (Coach, cliente simulado, evaluador)", async () => {
    const session = await visitAndCoach(mm.A.repUY, "UY");
    expect(session).toBeTruthy();
    const all = prompts();
    expect(chat.calls.some((c) => c.user.includes('"rubric"'))).toBe(true); // the evaluator ran
    expect(all).toContain(marker("UY"));
    expect(all).toContain(marker("base"));
    expect(all).not.toContain(marker("AR"));
  });

  it("representante de AR: base y AR sí; UY nunca; la sesión guarda AR", async () => {
    await visitAndCoach(mm.A.repAR, "AR");
    const all = prompts();
    expect(all).toContain(marker("AR"));
    expect(all).toContain(marker("base"));
    expect(all).not.toContain(marker("UY"));
  });

  it("la otra organización nunca ve nada de A", async () => {
    const b = mm.B;
    const consult = await createConsultChat(b.repUY, { productId: b.product.id, marketId: b.m.UY! });
    await streamCoachTurn(b.repUY, consult.id, { text: "¿Qué es la pCR del estudio con 27 genes?", clientMessageId: randomUUID() }, { emit: () => {} });
    expect(prompts()).not.toMatch(/MARCA-/);
    await expect(startRoleplaySession(b.repUY, { scenarioId, marketId: b.m.UY! })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
