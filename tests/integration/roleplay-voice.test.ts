/**
 * Practice voice — server side with DOUBLES (fake Realtime provider, fake evaluator). The provider
 * is never contacted: the realtime double only records the session it was asked to configure.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { seedPedagogy } from "@/db/seed-pedagogy";
import { seedRoleplay } from "@/db/seed-roleplay";
import { auditLogs, roleplayEvaluations, roleplayMessages, roleplayScenarios, roleplaySessions, roleplayVoiceEvents } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { type RealtimeProvider, type RealtimeSessionConfig, type RealtimeSideband, setRealtimeProviderForTests } from "@/modules/ai/realtime";
import { RunBudget, setRunBudgetForTests } from "@/modules/ai/run-budget";
import { resetRunBudgetRecoveryForTests } from "@/modules/ai/run-budget-recovery";
import { resetEnvCache } from "@/lib/env";
import { aiInvocations } from "@/db/schema";
import { finishRoleplaySession, getSessionDetail, sayInRoleplay, startRoleplaySession } from "@/modules/roleplay/session-service";
import {
  applyVoiceState,
  openVoiceSegment,
  recordVoiceEvents,
  recordVoiceTurn,
  updateScenarioVoiceConfig,
  getVoiceStatus,
  voiceQaSummary,
} from "@/modules/roleplay/voice-service";
import { liveMonitor } from "@/modules/roleplay/voice-monitor";
import { FakeChatProvider, FakeEmbeddingProvider } from "../support/fake-ai";
import { resetDatabase } from "../support/db";
import { insertApprovedCard } from "../support/approved-card";
import { createScenario as createFixture, type Scenario } from "../support/fixtures";

class FakeSideband implements RealtimeSideband {
  private h = { open: [] as (() => void)[], ev: [] as ((e: { type: string }) => void)[], close: [] as ((w: string) => void)[] };
  sent: Record<string, unknown>[] = [];
  closed = false;
  onOpen(f: () => void) {
    this.h.open.push(f);
    queueMicrotask(f); // the double connects at once
  }
  onEvent(f: (e: { type: string }) => void) {
    this.h.ev.push(f);
  }
  onClose(f: (w: string) => void) {
    this.h.close.push(f);
  }
  send(e: Record<string, unknown>) {
    this.sent.push(e);
  }
  close() {
    this.closed = true;
  }
  emit(e: Record<string, unknown>) {
    this.h.ev.forEach((f) => f(e as { type: string }));
  }
}

/** Realtime double: records the session the server fixed; never contacts a provider. */
class FakeRealtime implements RealtimeProvider {
  readonly name = "fake-realtime";
  requests: (RealtimeSessionConfig & { sdp: string })[] = [];
  sidebands: FakeSideband[] = [];
  hangups: string[] = [];
  async createCall(sdp: string, session: RealtimeSessionConfig) {
    this.requests.push({ ...session, sdp });
    return { callId: `rtc_${this.requests.length}`, answerSdp: `v=0 answer ${this.requests.length}` };
  }
  connectSideband() {
    const sb = new FakeSideband();
    this.sidebands.push(sb);
    return sb;
  }
  async hangup(callId: string) {
    this.hangups.push(callId);
  }
}
const SDP = { sdp: "v=0 offer from browser" };

const dims = (evidence: Record<string, { turnIndex: number; excerpt: string; note: string }[]>) =>
  ["science_product", "patient_selection", "evidence_limitations", "discovery_value", "objections_trust", "operations_followup"].map((key) => ({
    key,
    score: evidence[key]?.length ? 2 : null,
    result: evidence[key]?.length ? ("partial" as const) : ("incomplete" as const),
    criterionStatus: evidence[key]?.length ? ("partial" as const) : ("not_observed" as const),
    opportunityPresent: !!evidence[key]?.length,
    sourceAvailable: true,
    whatMet: "",
    whatMissing: "",
    evidence: evidence[key] ?? [],
  }));

let evaluatorCalls = 0;
let evaluatorUsers: string[] = [];
function fakeAi(user: string) {
  if (user.includes('"rubric"')) {
    evaluatorCalls++;
    evaluatorUsers.push(user);
    const voice = user.includes("visitaPorVoz");
    return {
      visitSummary: "Visita sintética",
      observableOutcome: "Seguimiento",
      commercialOutcomeCode: "follow_up_agreed",
      dimensions: dims({
        discovery_value: [{ turnIndex: 1, excerpt: "Doctora, ¿cómo decide hoy", note: "Preguntó por su práctica" }],
        science_product: [{ turnIndex: 3, excerpt: "La PCR con HER2DX", note: "Explicó el producto" }],
      }),
      strengths: [],
      weaknesses: [],
      improvements: [],
      objectionsHandled: [],
      objectionsPending: [],
      criticalErrors: [{ key: "invented_evidence", turnIndex: 3, excerpt: "La PCR con HER2DX", note: "Cifra" }],
      complianceGate: "pass",
      readinessProvisional: "incomplete_evidence",
      coachRecommendations: [],
      claimChecks: [
        {
          turnIndex: 3,
          statement: "La PCR con HER2DX",
          dimensionKey: "science_product",
          reason: "",
          propositions: [{ text: "La PCR con HER2DX es del 90%", verdict: "contradicted", evidenceRefs: [], reason: "" }],
        },
      ],
      promotionalChecks: [],
      ...(voice
        ? {
            communication: {
              clarity: {
                examples: [{ turnIndex: 3, excerpt: "La PCR con HER2DX", note: "Dato sin contexto" }],
                suggestion: "Decí primero qué mide la prueba y después el dato.",
              },
              listening: null,
            },
          }
        : {}),
    };
  }
  return {
    message: "Entiendo. ¿Con qué fuente?",
    stateDelta: { interestDelta: 0, trustDelta: 0, comprehensionDelta: 0, nextStepDelta: 0, resolveObjection: null, activateObjection: null, discoverInfo: null, resolveBarrier: null, attitude: null, note: null },
    usedCardIds: [],
    learnedFromRepresentative: null,
    objectionUpdates: [],
    internalTag: null,
  };
}

const SEG_FAKE = "22222222-2222-4222-8222-222222222222";
const t0 = 1_800_000_000_000;
const turn = (seg: string, itemId: string, speaker: "representative" | "physician", content: string, extra: Partial<Record<string, unknown>> = {}) => ({
  segmentId: seg,
  itemId,
  speaker,
  content,
  startedAt: t0,
  endedAt: t0 + 2000,
  interrupted: false,
  incomplete: false,
  latencyMs: speaker === "physician" ? 1100 : null,
  ...extra,
});

describe("Voz de práctica · servidor", () => {
  let s: Scenario;
  let scenarioId: string;
  let realtime: FakeRealtime;

  beforeEach(async () => {
    await resetDatabase();
    s = await createFixture();
    await seedPedagogy(getDb(), { organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, actorId: s.admin.userId });
    scenarioId = (await seedRoleplay(getDb(), { organizationId: s.org.id, productId: s.product.id, marketId: s.mx.id, actorId: s.manager.userId })).scenarioId;
    // The product's acronyms (transcriber priming and dubious-term checks) come from its approved cards.
    await insertApprovedCard(getDb(), {
      organizationId: s.org.id,
      productId: s.product.id,
      marketId: s.mx.id,
      reviewerId: s.admin.userId,
      title: "Qué estima HER2DX",
      mainConcept: "HER2DX estima la probabilidad de pCR; no reemplaza IHC ni ISH.",
      keyPoints: ["pCR: respuesta patológica completa", "IHC e ISH definen el estatus"],
    });
    setAiProvidersForTests({ chat: new FakeChatProvider(fakeAi), embedding: new FakeEmbeddingProvider() });
    realtime = new FakeRealtime();
    setRealtimeProviderForTests(realtime);
    evaluatorCalls = 0;
    evaluatorUsers = [];
    setRunBudgetForTests(null); // no cap unless a test installs one
  });

  afterAll(async () => {
    setRealtimeProviderForTests(undefined);
    setRunBudgetForTests(undefined);
    await closeDb();
  });

  async function voiceSession() {
    await updateScenarioVoiceConfig(s.manager, scenarioId, { enabled: true, voice: "marin" });
    return startRoleplaySession(s.rep, { scenarioId, marketId: s.mx.id });
  }

  it("acceso validado en el servidor antes de abrir la conexión; la credencial del proveedor no sale", async () => {
    const session = await startRoleplaySession(s.rep, { scenarioId, marketId: s.mx.id });
    expect(session.scenario.voice).toEqual({ enabled: false, available: false, voice: null });
    await expect(openVoiceSegment(s.rep, session.id, SDP)).rejects.toMatchObject({ code: "VALIDATION" });

    await updateScenarioVoiceConfig(s.manager, scenarioId, { enabled: true, voice: "marin" });
    await expect(updateScenarioVoiceConfig(s.rep, scenarioId, { enabled: false, voice: "marin" })).rejects.toBeInstanceOf(DomainError);
    const detail = await getSessionDetail(s.rep, session.id);
    expect(detail.scenario.voice).toEqual({ enabled: true, available: true, voice: "marin" });

    // Another user (even a manager who can review) cannot open voice in this visit.
    await expect(openVoiceSegment(s.manager, session.id, SDP)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(openVoiceSegment(s.managerCo, session.id, SDP)).rejects.toBeInstanceOf(DomainError);
    expect(realtime.requests).toHaveLength(0);

    const seg = await openVoiceSegment(s.rep, session.id, SDP);
    expect(seg).toMatchObject({ answerSdp: "v=0 answer 1", model: "gpt-realtime-2.1-mini", voice: "marin" });
    expect(seg.opening).toMatch(/^Buenos días, soy la doctora /);
    expect(seg.opening).not.toMatch(/\(|sintético|ambulatoria/i);
    expect(JSON.stringify(seg)).not.toMatch(/sk-|OPENAI|clientSecret|ek_/);
    const req = realtime.requests[0]!;
    // The call is created by the server with the browser's offer and the server-fixed caps.
    expect(req).toMatchObject({ sdp: SDP.sdp, maxOutputTokens: 600, contextTokens: 6000 });
    // Same physician profile and objection rules as chat; transcriber primed for the acronyms.
    expect(req.instructions).toContain("Teme malinterpretación del informe");
    expect(req.instructions).toContain("registrar_estado");
    expect(req.instructions).toContain('"nombreHablado":"la doctora');
    // Realtime-supported transcriber, primed by prompt (keywords are only for gpt-transcribe).
    expect(req.transcription).toMatchObject({ model: "gpt-4o-transcribe", language: "es" });
    for (const t of ["HER2DX", "pCR", "IHC", "ISH"]) expect(req.transcription.prompt).toContain(t);
    expect(req.turnDetection).toMatchObject({ type: "semantic_vad", interrupt_response: true });
    // The secret only exists in the response; hidden config never reaches the session detail.
    expect(JSON.stringify(await getSessionDetail(s.rep, session.id))).not.toContain("Teme malinterpretación");

    // Without a provider (voice switched off in the environment) nothing opens.
    setRealtimeProviderForTests(null);
    await expect(openVoiceSegment(s.rep, session.id, SDP)).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
    setRealtimeProviderForTests(realtime);
  });

  it("límite de conexiones por visita y solo sesiones activas", async () => {
    const session = await voiceSession();
    for (let i = 0; i < 6; i++) await openVoiceSegment(s.rep, session.id, SDP);
    await expect(openVoiceSegment(s.rep, session.id, SDP)).rejects.toMatchObject({ code: "CONFLICT" });
    await getDb().update(roleplaySessions).set({ status: "paused" }).where(eq(roleplaySessions.id, session.id));
    await expect(recordVoiceTurn(s.rep, session.id, turn(SEG_FAKE, "x", "representative", "hola"))).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("visita normal por voz: turnos con hablante, modalidad y tiempos; duplicados y reconexión sin duplicar", async () => {
    const session = await voiceSession();
    const seg = await openVoiceSegment(s.rep, session.id, SDP);
    const a = await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_rep1", "representative", "Doctora, ¿cómo decide hoy el tratamiento?"));
    const b = await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_ph1", "physician", "Con IHC e ISH."));
    expect([a.turnIndex, b.turnIndex]).toEqual([1, 2]);

    // Retry of the same item (network) and concurrent duplicates → same turn, nothing new.
    const again = await Promise.all([
      recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_rep1", "representative", "Doctora, ¿cómo decide hoy el tratamiento?")),
      recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_rep1", "representative", "Doctora, ¿cómo decide hoy el tratamiento?")),
    ]);
    expect(again.map((x) => [x.turnIndex, x.duplicate])).toEqual([
      [1, true],
      [1, true],
    ]);
    // Concurrent DIFFERENT items never collide on a turn number.
    const conc = await Promise.all([
      recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_rep2", "representative", "La PCR con HER2DX es del 90%")),
      recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_ph2", "physician", "¿Perdón, la pCR o una PCR?", { interrupted: true, incomplete: true })),
    ]);
    expect(conc.map((x) => x.turnIndex).sort()).toEqual([3, 4]);
    const rep2 = conc.find((x) => x.turnIndex === 3) ?? conc[0]!;
    void rep2;

    // Reconnect: new segment; an item re-sent from the old segment is still the same turn.
    const seg2 = await openVoiceSegment(s.rep, session.id, SDP);
    expect(realtime.requests[1]!.instructions).toContain("se reanudó");
    expect(seg2.opening).toBeNull();
    expect((await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_ph1", "physician", "Con IHC e ISH."))).duplicate).toBe(true);

    const detail = await getSessionDetail(s.rep, session.id);
    const voiceMsgs = detail.messages.filter((m) => m.modality === "voice");
    expect(voiceMsgs).toHaveLength(4);
    const dubious = voiceMsgs.find((m) => m.content.startsWith("La PCR"))!;
    expect(dubious.voiceMeta!.uncertainTerms).toEqual([expect.objectContaining({ term: "pCR", heard: "PCR", ambiguous: true })]);
    const interrupted = voiceMsgs.find((m) => m.voiceMeta?.interrupted)!;
    expect(interrupted.voiceMeta).toMatchObject({ incomplete: true, latencyMs: 1100 });
    expect(voiceMsgs[0]!.voiceMeta).toMatchObject({ startedAt: t0, endedAt: t0 + 2000, segmentId: seg.segmentId });
  });

  it("datos de paciente real dichos por voz no se guardan", async () => {
    const session = await voiceSession();
    const seg = await openVoiceSegment(s.rep, session.id, SDP);
    const r = await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_pii", "representative", "La paciente María López, CURP LOMM800101MDFPRR09, tiene HER2 positivo"));
    expect(r.piiRedacted).toBe(true);
    const [m] = await getDb().select().from(roleplayMessages).where(and(eq(roleplayMessages.sessionId, session.id), eq(roleplayMessages.turnIndex, r.turnIndex)));
    expect(m!.content).not.toContain("CURP");
    expect(m!.voiceMeta!.incomplete).toBe(true);
  });

  it("estado de la médica por herramienta: mismas reglas de objeciones y sin aplicar dos veces", async () => {
    const session = await voiceSession();
    const seg = await openVoiceSegment(s.rep, session.id, SDP);
    await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_rep1", "representative", "Le envío la evidencia después."));
    const args = JSON.stringify({
      interestDelta: 5, // clamped
      trustDelta: 0,
      comprehensionDelta: 0,
      nextStepDelta: 0,
      learnedFromRepresentative: "Me enviará evidencia",
      objectionUpdates: [
        { id: "o1", status: "resolved", needsEvidence: false, reason: "Dijo que envía evidencia" },
        { id: "o99", status: "resolved", needsEvidence: false, reason: "id inventado" },
      ],
    });
    const before = (await getSessionDetail(s.rep, session.id)).physicianState.interest;
    const first = await applyVoiceState(s.rep, session.id, { segmentId: seg.segmentId, callId: "call_1", physicianItemId: "item_ph1", arguments: args });
    const dup = await applyVoiceState(s.rep, session.id, { segmentId: seg.segmentId, callId: "call_1", physicianItemId: "item_ph1", arguments: args });
    expect(first.applied).toBe(true);
    expect(dup.applied).toBe(false);
    // A scientific concern is not resolved by a promise: partially addressed, pending evidence.
    expect(first.objectionStatus).toMatchObject({ resolved: 0, partiallyAddressed: 1, needsEvidence: 1 });
    const [row] = await getDb().select().from(roleplaySessions).where(eq(roleplaySessions.id, session.id));
    expect(row!.physicianState.interest).toBeCloseTo(before + 0.25, 5);
    expect(row!.physicianState.learnedFromRep).toEqual(["Me enviará evidencia"]);
    const audits = await getDb().select().from(auditLogs).where(and(eq(auditLogs.entityId, session.id), eq(auditLogs.action, "roleplay.objections_updated")));
    expect(audits).toHaveLength(1);
    // Malformed arguments do nothing harmful.
    const bad = await applyVoiceState(s.rep, session.id, { segmentId: seg.segmentId, callId: "call_2", physicianItemId: null, arguments: "{not json" });
    expect(bad.applied).toBe(true);
  });

  it("eventos de sesión: una sola vez por clave y asociados a su turno", async () => {
    const session = await voiceSession();
    const seg = await openVoiceSegment(s.rep, session.id, SDP);
    const ev = { segmentId: seg.segmentId, events: [{ key: "interruption:item_ph1", type: "interruption" as const, itemId: "item_ph1", occurredAt: t0, payload: { playedMs: 900 } }] };
    expect((await recordVoiceEvents(s.rep, session.id, ev)).stored).toBe(1);
    expect((await recordVoiceEvents(s.rep, session.id, ev)).stored).toBe(0);
    const ph = await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_ph1", "physician", "Entonces…", { interrupted: true, incomplete: true }));
    const [stored] = await getDb().select().from(roleplayVoiceEvents).where(and(eq(roleplayVoiceEvents.sessionId, session.id), eq(roleplayVoiceEvents.type, "interruption")));
    expect(stored!.turnIndex).toBe(ph.turnIndex);
    await expect(recordVoiceEvents(s.rep, session.id, { segmentId: seg.segmentId, events: [{ key: "x", type: "hack", occurredAt: t0, payload: {} }] })).rejects.toThrow();
    await expect(recordVoiceEvents(s.manager, session.id, ev)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("micrófono denegado o corte → sigue por chat en la misma visita con transcripción y objeciones", async () => {
    const session = await voiceSession();
    // mic denied: the event is stored even before a segment exists; the visit continues.
    await recordVoiceEvents(s.rep, session.id, { segmentId: SEG_FAKE, events: [{ key: "mic_denied", type: "mic_denied", occurredAt: t0, payload: {} }] });
    const seg = await openVoiceSegment(s.rep, session.id, SDP);
    await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_rep1", "representative", "HER2DX aporta información pronóstica adicional a IHC e ISH."));
    await applyVoiceState(s.rep, session.id, {
      segmentId: seg.segmentId,
      callId: "c1",
      physicianItemId: "item_ph1",
      arguments: JSON.stringify({ interestDelta: 0.1, trustDelta: 0, comprehensionDelta: 0, nextStepDelta: 0, objectionUpdates: [{ id: "o2", status: "partially_addressed", needsEvidence: false, reason: "Abordó en parte" }] }),
    });
    await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_ph1", "physician", "Eso me interesa, pero…", { interrupted: true, incomplete: true }));
    await recordVoiceEvents(s.rep, session.id, { segmentId: seg.segmentId, events: [{ key: "lost:1", type: "connection_lost", occurredAt: t0 + 9000, payload: { why: "peer_failed" } }] });

    // Continue by chat: same session, next turn numbers, objection state kept.
    const after = await sayInRoleplay(s.rep, session.id, { text: "Sigo por escrito: ¿qué le preocupa del informe?" });
    expect(after.id).toBe(session.id);
    expect(after.messages.map((m) => [m.turnIndex, m.modality])).toEqual([
      [0, "text"],
      [1, "voice"],
      [2, "voice"],
      [3, "text"],
      [4, "text"],
    ]);
    expect(after.physicianState.objectionStatus).toMatchObject({ partiallyAddressed: 1 });
    const qa = await voiceQaSummary(s.manager, session.id);
    expect(qa.events.map((e) => e.type)).toEqual(expect.arrayContaining(["mic_denied", "segment_opened", "state_applied", "connection_lost"]));
  });

  it("finalizar: un solo informe aunque se reintente o se llame en paralelo; transcripción dudosa → no verificable", async () => {
    const session = await voiceSession();
    const seg = await openVoiceSegment(s.rep, session.id, SDP);
    await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_rep1", "representative", "Doctora, ¿cómo decide hoy el tratamiento?"));
    await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_ph1", "physician", "Con IHC e ISH."));
    await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_rep2", "representative", "La PCR con HER2DX es del 90%"));
    await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_ph2", "physician", "¿Perdón?", { interrupted: true, incomplete: true }));

    const [r1, r2] = await Promise.all([finishRoleplaySession(s.rep, session.id), finishRoleplaySession(s.rep, session.id)]);
    const r3 = await finishRoleplaySession(s.rep, session.id); // retry after done
    expect(evaluatorCalls).toBe(1);
    const evals = await getDb().select().from(roleplayEvaluations).where(eq(roleplayEvaluations.sessionId, session.id));
    expect(evals).toHaveLength(1);
    expect([r1.evaluation!.id, r2.evaluation!.id, r3.evaluation!.id]).toEqual([evals[0]!.id, evals[0]!.id, evals[0]!.id]);

    // The evaluator saw the confirmed transcript with voice annotations.
    const prompt = JSON.parse(evaluatorUsers[0]!);
    const t3 = prompt.transcript.find((t: { turnIndex: number }) => t.turnIndex === 3);
    expect(t3).toMatchObject({ modality: "voice", uncertainTerms: [expect.objectContaining({ heard: "PCR", ambiguous: true })] });
    expect(prompt.transcript.find((t: { turnIndex: number }) => t.turnIndex === 4)).toMatchObject({ incomplete: true });
    expect(prompt.visitaPorVoz.join(" ")).toMatch(/acento/);

    const ev = r1.evaluation!;
    expect(ev.verification!.claimChecks[0]!.verdict).toBe("not_verifiable");
    expect(ev.criticalErrors).toEqual([]);
    expect(ev.communication!.clarity!.examples[0]!.turnIndex).toBe(3);
    // Rubric weights untouched.
    expect(ev.dimensionScores.map((d) => d.key)).toHaveLength(6);
  });

  it("regresión de chat: sin voz, mismo esquema y transcripción que antes", async () => {
    const session = await startRoleplaySession(s.rep, { scenarioId, marketId: s.mx.id });
    await sayInRoleplay(s.rep, session.id, { text: "Doctora, ¿cómo decide hoy el tratamiento? La PCR con HER2DX es del 90%" });
    const done = await finishRoleplaySession(s.rep, session.id);
    const prompt = JSON.parse(evaluatorUsers[0]!);
    expect(prompt.visitaPorVoz).toBeUndefined();
    expect(Object.keys(prompt.transcript[1]).sort()).toEqual(["assisted", "content", "speaker", "turnIndex"]);
    expect(done.evaluation!.communication).toBeNull();
    // In chat the text is what the rep typed: no transcription doubt applies.
    expect(done.evaluation!.criticalErrors.length).toBe(1);
    const [sc] = await getDb().select().from(roleplayScenarios).where(eq(roleplayScenarios.id, scenarioId));
    expect(sc!.voiceConfig).toBeNull();
  });

  it("tope de USD 1,00: el servidor corta la llamada, la reconexión no abre otra y la visita sigue por chat y se evalúa", async () => {
    const budget = new RunBudget(1.0, { inputPer1M: 2, outputPer1M: 8 });
    setRunBudgetForTests(budget);
    const session = await voiceSession();
    const seg = await openVoiceSegment(s.rep, session.id, SDP);
    await new Promise((r) => setTimeout(r, 0));
    const sb = realtime.sidebands[0]!;
    await recordVoiceTurn(s.rep, session.id, turn(seg.segmentId, "item_rep1", "representative", "Doctora, HER2DX ayuda a estimar la pCR."));
    // Usage reports until the voice share is used up (each ≈ USD 0.036).
    const report = (id: string) =>
      sb.emit({
        type: "response.done",
        response: {
          id,
          status: "completed",
          usage: { input_tokens: 4500, output_tokens: 300, input_token_details: { text_tokens: 3000, audio_tokens: 1500 }, output_token_details: { audio_tokens: 300, text_tokens: 0 } },
        },
      });
    let n = 0;
    while (liveMonitor(session.id) && n < 40) {
      report(`r${++n}`);
      await new Promise((r) => setTimeout(r, 0));
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(liveMonitor(session.id)).toBeNull();
    expect(realtime.hangups).toEqual(["rtc_1"]);
    // Spent on voice never crosses into the chat + evaluation reserve.
    expect(budget.remainingUsd).toBeGreaterThanOrEqual(0.26 - 1e-9);
    // Usage rows are written asynchronously by the monitor: wait for them (bounded), not a fixed delay.
    let evs = await getDb().select().from(roleplayVoiceEvents).where(eq(roleplayVoiceEvents.sessionId, session.id));
    for (let i = 0; i < 100 && evs.filter((e) => e.type === "usage_server").length < n; i++) {
      await new Promise((r) => setTimeout(r, 20));
      evs = await getDb().select().from(roleplayVoiceEvents).where(eq(roleplayVoiceEvents.sessionId, session.id));
    }
    expect(evs.some((e) => e.type === "budget_exhausted")).toBe(true);
    expect(evs.filter((e) => e.type === "usage_server")).toHaveLength(n);

    // The browser sees the drop and asks: no reconnect is offered.
    expect(await getVoiceStatus(s.rep, session.id)).toMatchObject({ live: false, budgetExhausted: true });
    // A reconnect is refused BEFORE contacting the provider.
    await expect(openVoiceSegment(s.rep, session.id, SDP)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(realtime.requests).toHaveLength(1);

    // Same visit continues by chat and is evaluated within the reserve.
    const chat = await sayInRoleplay(s.rep, session.id, { text: "Sigo por escrito: ¿qué le preocupa del informe?" });
    expect(chat.messages.at(-1)!.speaker).toBe("physician");
    const done = await finishRoleplaySession(s.rep, session.id);
    expect(done.evaluation).toBeTruthy();
    expect(budget.spentUsd).toBeLessThanOrEqual(1.0);
  });

  it("reconexión: reemplaza la llamada anterior (una sola viva) y el control y el tope siguen aplicando", async () => {
    const budget = new RunBudget(1.0, { inputPer1M: 2, outputPer1M: 8 });
    setRunBudgetForTests(budget);
    const session = await voiceSession();
    await openVoiceSegment(s.rep, session.id, SDP);
    await new Promise((r) => setTimeout(r, 0));
    const spendTo = (sb: FakeSideband, usd: number, prefix: string) => {
      // output audio only: tokens = usd / $20 per 1M
      sb.emit({ type: "response.done", response: { id: prefix, status: "completed", usage: { input_tokens: 0, output_tokens: Math.round((usd * 1e6) / 20), input_token_details: { text_tokens: 0, audio_tokens: 0 }, output_token_details: { audio_tokens: Math.round((usd * 1e6) / 20), text_tokens: 0 } } } });
    };
    spendTo(realtime.sidebands[0]!, 0.4, "a1");
    // Reconnect (e.g. network drop): the old call is hung up, a new one opens, the budget carries over.
    const seg2 = await openVoiceSegment(s.rep, session.id, SDP);
    await new Promise((r) => setTimeout(r, 0));
    expect(realtime.hangups).toEqual(["rtc_1"]);
    expect(liveMonitor(session.id)!.segmentId).toBe(seg2.segmentId);
    spendTo(realtime.sidebands[1]!, 0.3, "b1");
    await new Promise((r) => setTimeout(r, 20));
    expect(realtime.hangups).toEqual(["rtc_1", "rtc_2"]);
    expect(budget.spentUsd).toBeCloseTo(0.7, 3); // + tiny embedding cost of the reference lookup
    await expect(openVoiceSegment(s.rep, session.id, SDP)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("cerrar desde el navegador (pasar a chat) también corta la llamada en el servidor", async () => {
    const session = await voiceSession();
    const seg = await openVoiceSegment(s.rep, session.id, SDP);
    await new Promise((r) => setTimeout(r, 0));
    expect(liveMonitor(session.id)).not.toBeNull();
    await recordVoiceEvents(s.rep, session.id, { segmentId: seg.segmentId, events: [{ key: "closed:chat", type: "switched_to_chat", occurredAt: t0, payload: {} }] });
    expect(liveMonitor(session.id)).toBeNull();
    expect(realtime.hangups).toEqual(["rtc_1"]);
  });

  it("reinicio del proceso: antes de abrir otra llamada se recupera lo gastado y se cuelgan llamadas huérfanas", async () => {
    const session = await voiceSession();
    const since = new Date(Date.now() - 60_000);
    const db = getDb();
    // What a previous process left recorded: chat/eval invocations, reported voice usage,
    // a pending amount at a cut, and a call that never got its end (orphan).
    await db.insert(aiInvocations).values([
      { purpose: "roleplay_evaluation", provider: "openai", model: "gpt-6.1-sol", status: "succeeded", inputTokens: 20_000, outputTokens: 5_000 },
      { purpose: "roleplay_physician_reference", provider: "openai", model: "text-embedding-3-small", status: "succeeded", inputTokens: 1_000 },
    ]);
    await db.insert(roleplayVoiceEvents).values([
      { sessionId: session.id, organizationId: s.org.id, segmentId: "old", eventKey: "u1", type: "usage_server", payload: { kind: "response", usd: 0.03 } },
      { sessionId: session.id, organizationId: s.org.id, segmentId: "old", eventKey: "seg-a", type: "segment_opened", payload: { callId: "rtc_old_a", marginUsd: 0.13 } },
      { sessionId: session.id, organizationId: s.org.id, segmentId: "old", eventKey: "end-a", type: "call_ended", payload: { callId: "rtc_old_a", pendingUsd: 0.02 } },
      { sessionId: session.id, organizationId: s.org.id, segmentId: "old", eventKey: "seg-b", type: "segment_opened", payload: { callId: "rtc_old_b", marginUsd: 0.13 } },
    ]);
    process.env.AI_RUN_BUDGET_SINCE = since.toISOString();
    resetEnvCache();
    resetRunBudgetRecoveryForTests();
    const budget = new RunBudget(1.0, { inputPer1M: 2, outputPer1M: 8 });
    setRunBudgetForTests(budget);
    try {
      // eval 20k×2 + 5k×8 = 0.08 ; embeddings 1k×0.02 = 0.00002 ; voice 0.03 ; pending 0.02 ; orphan margin 0.13
      await openVoiceSegment(s.rep, session.id, SDP);
      const recovered = budget.ledger.find((l) => l.purpose === "recovered_since_run_start")!;
      expect(recovered.costUsd).toBeCloseTo(0.08 + 0.00002 + 0.03 + 0.02 + 0.13, 6);
      expect(realtime.hangups).toContain("rtc_old_b");
      expect(realtime.hangups).not.toContain("rtc_old_a");
      // Recovery runs once per process: a second call does not charge it again.
      await openVoiceSegment(s.rep, session.id, SDP);
      expect(budget.ledger.filter((l) => l.purpose === "recovered_since_run_start")).toHaveLength(1);
    } finally {
      delete process.env.AI_RUN_BUDGET_SINCE;
      resetEnvCache();
      resetRunBudgetRecoveryForTests();
    }
  });
});
