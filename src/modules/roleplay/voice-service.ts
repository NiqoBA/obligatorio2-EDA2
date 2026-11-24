import "server-only";

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  products,
  roleplayMessages,
  roleplayScenarioVersions,
  roleplayScenarios,
  roleplaySessions,
  roleplayVoiceEvents,
} from "@/db/schema";
import type { ScenarioVoiceConfig, VoiceTurnMeta } from "@/db/schema/roleplay";
import { getEnv } from "@/lib/env";
import { DomainError } from "@/lib/errors";
import { getRealtimeProvider } from "@/modules/ai/realtime";
import { getRunBudget } from "@/modules/ai/run-budget";
import { forgetMonitor, liveMonitor, registerMonitor, VoiceCallMonitor } from "./voice-monitor";
import { estimateInstructionTokens, type RealtimeRates, voiceMarginUsd, worstResponseUsd } from "./voice/budget";
import { ensureRunBudgetRecovered } from "@/modules/ai/run-budget-recovery";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { requireAudienceWrite } from "@/modules/catalog/audience";
import { listApprovedClaims } from "@/modules/claims/service";
import { detectPatientIdentifiers } from "@/modules/learning/pii";
import { ensureObjections, objectionCounts } from "./objections";
import { retrieveConsistencyReference } from "./science-evidence";
import { evolvePhysicianState } from "./state-evolution";
import {
  TURN_DETECTION,
  VOICE_OPTIONS,
  buildVoiceInstructions,
  speakable,
  spokenName,
  spokenOpening,
  estimateVoiceUsageCost,
  stateToolDefinition,
  transcriptionConfig,
  voiceStateArgsSchema,
} from "./voice/instructions";
import { latencyStats } from "./voice/report";
import { detectUncertainTerms, transcriptionForms } from "./voice/terms";
import { companyName, marketLocale } from "@/modules/branding/company";
import { productFactDetector, productVoiceAcronyms } from "./fact-detector";

/*
 * Practice voice (Realtime over WebRTC).
 *
 * Security model:
 *  - Access is checked here before any provider session exists; the API key stays on the server
 *    and the browser receives a short-lived client secret for ONE pre-configured session.
 *  - The browser talks to the provider directly (WebRTC), so it receives the session config and
 *    relays the transcript and the physician's state tool calls. That is why voice is offered only
 *    on PRACTICE scenarios: hidden scenario config reaches the rep's browser and turns are
 *    client-relayed. Every relayed value is re-validated here (sizes, ids, clamped deltas, the same
 *    objection rules), and the evaluation records `transcriptSource: client_relay`.
 *  - No audio is stored: only confirmed turns, their voice metadata and session events.
 */

type Meta = { ipAddress?: string | null };

async function loadOwnSession(actor: Actor, sessionId: string) {
  requirePermission(actor, "roleplay:participate");
  const db = getDb();
  const [row] = await db.select().from(roleplaySessions).where(eq(roleplaySessions.id, sessionId)).limit(1);
  // Voice is always the rep's own visit: reviewers can read it, never speak in it.
  if (!row || row.userId !== actor.userId || row.organizationId !== actor.organizationId) {
    throw new DomainError("NOT_FOUND", "Sesión no encontrada");
  }
  requireMarketAccess(actor, row.marketId);
  return row;
}

function assertActive(row: { status: string; hintPaused: boolean }) {
  if (row.status !== "active") throw new DomainError("INVALID_STATE", "La sesión no está activa");
  if (row.hintPaused) throw new DomainError("INVALID_STATE", "La simulación está en pausa de pista. Reanudá antes de seguir.");
}

/* ── Segment (connection) ────────────────────────────────────────────────── */

export const openSegmentInputSchema = z.object({ sdp: z.string().min(10).max(20_000) });

export function voiceRates(env = getEnv()): RealtimeRates {
  return {
    audioInPer1M: env.ROLEPLAY_VOICE_COST_AUDIO_IN_PER_1M,
    audioOutPer1M: env.ROLEPLAY_VOICE_COST_AUDIO_OUT_PER_1M,
    textInPer1M: env.ROLEPLAY_VOICE_COST_TEXT_IN_PER_1M,
    textOutPer1M: env.ROLEPLAY_VOICE_COST_TEXT_OUT_PER_1M,
    cachedAudioInPer1M: env.ROLEPLAY_VOICE_COST_CACHED_IN_PER_1M,
    cachedTextInPer1M: env.ROLEPLAY_VOICE_COST_CACHED_TEXT_IN_PER_1M,
    transcribePerMinute: env.ROLEPLAY_VOICE_TRANSCRIBE_USD_PER_MIN,
    transcribeAudioInPer1M: env.ROLEPLAY_VOICE_TRANSCRIBE_AUDIO_IN_PER_1M,
    transcribeTextOutPer1M: env.ROLEPLAY_VOICE_TRANSCRIBE_TEXT_OUT_PER_1M,
    transcribePendingPerMinute: env.ROLEPLAY_VOICE_TRANSCRIBE_PENDING_USD_PER_MIN,
  };
}

const BUDGET_MESSAGE = "Se alcanzó el tope de gasto de voz de esta práctica. Podés seguir por chat en la misma visita.";

/**
 * Open a voice segment: access and budget are checked BEFORE the provider is contacted, the call
 * is created by the server with the browser's SDP offer and a server-side monitor controls it.
 * Returns only the SDP answer (no credential reaches the browser).
 */
export async function openVoiceSegment(actor: Actor, sessionId: string, raw: unknown, meta: Meta = {}) {
  const { sdp } = openSegmentInputSchema.parse(raw);
  const row = await loadOwnSession(actor, sessionId);
  assertActive(row);
  const db = getDb();
  const [version] = await db
    .select()
    .from(roleplayScenarioVersions)
    .where(eq(roleplayScenarioVersions.id, row.scenarioVersionId))
    .limit(1);
  if (!version) throw new DomainError("NOT_FOUND", "Versión no encontrada");
  const [scenario] = await db
    .select({ voiceConfig: roleplayScenarios.voiceConfig })
    .from(roleplayScenarios)
    .where(eq(roleplayScenarios.id, version.scenarioId))
    .limit(1);
  const voiceConfig = scenario?.voiceConfig ?? null;
  if (!voiceConfig?.enabled) throw new DomainError("VALIDATION", "Este escenario no tiene práctica por voz.");
  if (version.mode !== "practice") throw new DomainError("VALIDATION", "La voz solo está disponible en escenarios de práctica.");

  const provider = getRealtimeProvider();
  if (!provider) throw new DomainError("AI_UNAVAILABLE", "La práctica por voz no está habilitada en este entorno. Podés seguir por chat.");

  const env = getEnv();
  const [{ count }] = (await db
    .select({ count: sql<number>`count(*)::int` })
    .from(roleplayVoiceEvents)
    .where(and(eq(roleplayVoiceEvents.sessionId, sessionId), eq(roleplayVoiceEvents.type, "segment_opened")))) as [{ count: number }];
  if (count >= env.ROLEPLAY_VOICE_MAX_SEGMENTS) {
    throw new DomainError("CONFLICT", "Se alcanzó el máximo de conexiones de voz de esta visita. Seguí por chat.");
  }

  const msgs = await db
    .select()
    .from(roleplayMessages)
    .where(eq(roleplayMessages.sessionId, sessionId))
    .orderBy(asc(roleplayMessages.turnIndex), asc(roleplayMessages.id));

  // Consistency reference for the whole segment (no per-turn lookup in a live voice turn).
  const lastRep = [...msgs].reverse().find((m) => m.speaker === "representative")?.content ?? "";
  const query = [version.publicConfig.visitObjective, ...(version.publicConfig.explicitNeeds ?? []), lastRep].join(" ").slice(0, 400);
  const [reference, claims, product, company, locale] = await Promise.all([
    retrieveConsistencyReference(actor, { productId: row.productId, marketId: row.marketId }, query, version.approvedCardIds ?? []).catch(() => []),
    listApprovedClaims(actor, { productId: row.productId, marketId: row.marketId })
      .then((c) => c.slice(0, 8).map((x) => ({ claimCode: x.claimCode, exactText: x.exactText })))
      .catch(() => []),
    // Catalog name of the visit's product: the transcriber is primed with it (never a fixed product).
    db
      .select({ name: products.name, slug: products.slug })
      .from(products)
      .where(eq(products.id, row.productId))
      .limit(1)
      .then((r) => r[0] ?? { name: "", slug: "" }),
    companyName(row.organizationId),
    marketLocale(row.marketId),
  ]);

  const { learnedFromRep: learned = [], objections: _o, ...stateForPrompt } = row.physicianState;
  void _o;
  const resumed = msgs.some((m) => m.speaker === "representative");
  const instructions = buildVoiceInstructions(
    {
      nombreHablado: spokenName(version.publicConfig.physicianDisplayName),
      public: version.publicConfig as unknown as Record<string, unknown>,
      hidden: version.hiddenConfig as unknown as Record<string, unknown>,
      tuConocimiento: {
        especialidad: version.publicConfig.specialty,
        conocimientoPrevioDelProducto: version.publicConfig.priorProductKnowledge,
        limitesDeConocimiento: version.hiddenConfig.knowledgeLimits,
        loQueTeExplicoElRepresentante: learned,
      },
      physicianState: stateForPrompt as unknown as Record<string, unknown>,
      tusPreocupaciones: ensureObjections(row.physicianState).map((o) => ({
        id: o.id,
        preocupacion: o.text,
        estado: o.status,
        requiereEvidencia: o.needsEvidence,
      })),
      conversacionHastaAhora: msgs
        .filter((m) => m.speaker !== "system")
        .slice(-16)
        // Her own past lines without labels/parentheses, so she does not learn to read them aloud.
        .map((m) => ({ turn: m.turnIndex, speaker: m.speaker, content: (m.speaker === "physician" ? speakable(m.content) : m.content).slice(0, 1200) })),
      referenciaDeVerificacion: {
        uso: "SOLO para notar si una afirmación del representante es dudosa o exagerada. NO es tu conocimiento.",
        fragmentos: reference.map((h) => ({ title: h.title, excerpt: h.matchedSegment })),
        claimsComercialesAutorizados: claims,
      },
    },
    { resumed, company, locale },
  );

  const model = env.ROLEPLAY_VOICE_MODEL;
  const voice = VOICE_OPTIONS.includes(voiceConfig.voice as (typeof VOICE_OPTIONS)[number]) ? voiceConfig.voice : "marin";
  const tools = [stateToolDefinition];
  const caps = {
    maxOutputTokens: env.ROLEPLAY_VOICE_MAX_OUTPUT_TOKENS,
    contextTokens: env.ROLEPLAY_VOICE_CONTEXT_TOKENS,
    // Instructions + tool definition, over-estimated.
    instructionTokens: estimateInstructionTokens(instructions + JSON.stringify(tools)) + 200,
    maxTurnMinutes: env.ROLEPLAY_VOICE_MAX_TURN_MINUTES,
  };
  const rates = voiceRates(env);
  const marginUsd = voiceMarginUsd(caps, rates);

  // Budget gate BEFORE any provider call (also on every reconnect). After a restart, the spend
  // already recorded for this run is recovered first.
  await ensureRunBudgetRecovered();
  const budget = getRunBudget(env);
  if (budget && budget.remainingUsd - marginUsd - env.ROLEPLAY_VOICE_RESERVE_USD < 0) {
    await recordServerEvent(row, "budget_exhausted", `budget:refused:${Date.now()}`, null, {
      reason: "refused_before_call",
      remainingUsd: budget.remainingUsd,
      marginUsd,
      reserveUsd: env.ROLEPLAY_VOICE_RESERVE_USD,
    });
    throw new DomainError("CONFLICT", BUDGET_MESSAGE, { reason: "voice_budget" });
  }
  // One call at a time per visit: a reconnect replaces (hangs up) the previous one.
  const previous = liveMonitor(sessionId);
  if (previous) await previous.monitor.end("replaced");

  const reservation = budget ? budget.reserveFixed(marginUsd, "roleplay_voice_margin") : null;
  let call: { callId: string; answerSdp: string };
  try {
    call = await provider.createCall(sdp, {
      model,
      voice,
      instructions,
      tools,
      transcription: transcriptionConfig(
        env.ROLEPLAY_VOICE_TRANSCRIBE_MODEL,
        product,
        company,
        await productVoiceAcronyms(row.organizationId, row.productId),
      ),
      turnDetection: TURN_DETECTION,
      maxOutputTokens: caps.maxOutputTokens,
      contextTokens: caps.contextTokens,
    });
  } catch (e) {
    if (budget && reservation) budget.release(reservation);
    throw e;
  }

  const segmentId = randomUUID();
  await db.insert(roleplayVoiceEvents).values({
    sessionId,
    organizationId: row.organizationId,
    segmentId,
    eventKey: `segment:${segmentId}:opened`,
    type: "segment_opened",
    payload: { model, voice, resumed, transcribeModel: env.ROLEPLAY_VOICE_TRANSCRIBE_MODEL, callId: call.callId, caps, marginUsd, budgetRemainingUsd: budget?.remainingUsd ?? null },
  });

  const monitor = new VoiceCallMonitor({
    callId: call.callId,
    segmentId,
    sideband: provider.connectSideband(call.callId),
    hangup: () => provider.hangup(call.callId),
    budget,
    reservation,
    rates,
    reserveUsd: env.ROLEPLAY_VOICE_RESERVE_USD,
    caps: { model, maxOutputTokens: caps.maxOutputTokens, contextTokens: caps.contextTokens },
    worstResponseUsd: worstResponseUsd(caps, rates),
    maxTurnMs: env.ROLEPLAY_VOICE_MAX_TURN_MINUTES * 60_000,
    maxResponses: env.ROLEPLAY_VOICE_QA_MAX_RESPONSES ?? null,
    maxSegmentMs: env.ROLEPLAY_VOICE_MAX_SEGMENT_MINUTES * 60_000,
    record: (r) =>
      db
        .insert(roleplayVoiceEvents)
        .values({
          sessionId,
          organizationId: row.organizationId,
          segmentId,
          eventKey: r.key,
          type: r.type,
          itemId: r.itemId ?? null,
          payload: r.payload,
        })
        .onConflictDoNothing()
        .then(() => undefined),
    onEnded: () => forgetMonitor(sessionId, monitor),
  });
  registerMonitor(sessionId, segmentId, monitor);
  monitor.start();

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "roleplay.voice_segment_opened",
    entityType: "roleplay_session",
    entityId: sessionId,
    metadata: { segmentId, model, voice, resumed, segment: count + 1, callId: call.callId, marginUsd },
    ipAddress: meta.ipAddress ?? null,
  });

  // Spoken opening only on a fresh visit (the stored turn 0 is replayed, never re-stored).
  // Spoken version of the opening: brief and oral (the written one stays in the interface).
  const opening = !resumed && msgs.length === 1 && msgs[0]!.speaker === "physician" ? spokenOpening(version.publicConfig) : null;
  return {
    segmentId,
    answerSdp: call.answerSdp,
    model,
    voice,
    maxSegmentMinutes: env.ROLEPLAY_VOICE_MAX_SEGMENT_MINUTES,
    opening,
  };
}

async function recordServerEvent(
  row: { id: string; organizationId: string },
  type: string,
  key: string,
  segmentId: string | null,
  payload: Record<string, unknown>,
) {
  await getDb()
    .insert(roleplayVoiceEvents)
    .values({ sessionId: row.id, organizationId: row.organizationId, segmentId: segmentId ?? "server", eventKey: key, type, payload })
    .onConflictDoNothing();
}

/** What the browser needs after a drop: is a call still live, and can voice continue at all? */
export async function getVoiceStatus(actor: Actor, sessionId: string) {
  await loadOwnSession(actor, sessionId);
  const env = getEnv();
  const live = liveMonitor(sessionId);
  const budget = getRunBudget(env);
  const db = getDb();
  const [last] = await db
    .select({ type: roleplayVoiceEvents.type, payload: roleplayVoiceEvents.payload })
    .from(roleplayVoiceEvents)
    .where(and(eq(roleplayVoiceEvents.sessionId, sessionId), inArray(roleplayVoiceEvents.type, ["budget_exhausted", "call_ended"])))
    .orderBy(sql`${roleplayVoiceEvents.occurredAt} desc`, asc(roleplayVoiceEvents.id))
    .limit(1);
  // Voice can continue only if a new call would fit (same rule as the gate in openVoiceSegment).
  const canContinue = !budget || budget.remainingUsd - env.ROLEPLAY_VOICE_RESERVE_USD > 0.01;
  return {
    live: !!live,
    lastEnd: last ? { type: last.type, reason: (last.payload as { reason?: string }).reason ?? null } : null,
    budgetExhausted: !canContinue || last?.type === "budget_exhausted",
    message: !canContinue || last?.type === "budget_exhausted" ? BUDGET_MESSAGE : null,
  };
}

/* ── Confirmed turns ─────────────────────────────────────────────────────── */

const ts = z.number().int().min(0).max(8_640_000_000_000).nullable();

export const voiceTurnInputSchema = z.object({
  segmentId: z.string().uuid(),
  itemId: z.string().min(1).max(120),
  speaker: z.enum(["representative", "physician"]),
  content: z.string().max(8000),
  startedAt: ts,
  endedAt: ts,
  interrupted: z.boolean(),
  incomplete: z.boolean(),
  latencyMs: z.number().int().min(0).max(600_000).nullable(),
  audibleLatencyMs: z.number().int().min(0).max(600_000).nullable().optional(),
  playedMs: z.number().int().min(0).max(3_600_000).nullable().optional(),
});
export type VoiceTurnInput = z.infer<typeof voiceTurnInputSchema>;

const PII_PLACEHOLDER = "[Contenido omitido: parecía incluir datos personales reales. Usá casos ficticios.]";

/**
 * Persist one confirmed voice turn. Idempotent per provider item: a retry, a duplicated event or a
 * reconnect returns the turn already stored. Turn numbers are taken under a per-session lock, so
 * concurrent posts never collide or reorder.
 */
export async function recordVoiceTurn(actor: Actor, sessionId: string, raw: unknown) {
  const input = voiceTurnInputSchema.parse(raw);
  const row = await loadOwnSession(actor, sessionId);
  if (row.status !== "active") throw new DomainError("INVALID_STATE", "La sesión no está activa");
  const db = getDb();

  let content = input.content.trim();
  let incomplete = input.incomplete;
  if (!content) {
    if (input.speaker === "physician") throw new DomainError("VALIDATION", "Turno vacío");
    content = "[Intervención no transcrita]";
    incomplete = true;
  }
  let piiRedacted = false;
  if (input.speaker === "representative" && detectPatientIdentifiers(content).length) {
    content = PII_PLACEHOLDER;
    incomplete = true;
    piiRedacted = true;
  }
  const voiceMeta: VoiceTurnMeta = {
    itemId: input.itemId,
    segmentId: input.segmentId,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    interrupted: input.speaker === "physician" ? input.interrupted : false,
    incomplete,
    latencyMs: input.speaker === "physician" ? input.latencyMs : null,
    audibleLatencyMs: input.speaker === "physician" ? (input.audibleLatencyMs ?? null) : null,
    playedMs: input.playedMs ?? null,
    uncertainTerms:
      input.speaker === "representative" && !piiRedacted
        ? detectUncertainTerms(content, await productVoiceAcronyms(row.organizationId, row.productId))
        : [],
  };

  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`roleplay-voice:${sessionId}`}, 0))`);
    const [existing] = await tx
      .select({ turnIndex: roleplayMessages.turnIndex })
      .from(roleplayMessages)
      .where(and(eq(roleplayMessages.sessionId, sessionId), sql`${roleplayMessages.voiceMeta} ->> 'itemId' = ${input.itemId}`))
      .limit(1);
    if (existing) return { turnIndex: existing.turnIndex, duplicate: true };
    const [last] = await tx
      .select({ turnIndex: roleplayMessages.turnIndex })
      .from(roleplayMessages)
      .where(eq(roleplayMessages.sessionId, sessionId))
      .orderBy(sql`${roleplayMessages.turnIndex} desc`, asc(roleplayMessages.id))
      .limit(1);
    const [current] = await tx
      .select({ physicianState: roleplaySessions.physicianState })
      .from(roleplaySessions)
      .where(eq(roleplaySessions.id, sessionId))
      .limit(1);
    const turnIndex = (last?.turnIndex ?? -1) + 1;
    await tx.insert(roleplayMessages).values({
      sessionId,
      turnIndex,
      speaker: input.speaker,
      content,
      modality: "voice",
      assisted: false,
      physicianStateAfter: input.speaker === "physician" ? (current?.physicianState ?? null) : null,
      citations: [],
      voiceMeta,
    });
    // Events received before their turn existed are now linked to it.
    await tx
      .update(roleplayVoiceEvents)
      .set({ turnIndex })
      .where(and(eq(roleplayVoiceEvents.sessionId, sessionId), eq(roleplayVoiceEvents.itemId, input.itemId)));
    return { turnIndex, duplicate: false };
  });
  return { ...result, uncertainTerms: voiceMeta.uncertainTerms, incomplete, piiRedacted };
}

/* ── Physician state (tool call) ─────────────────────────────────────────── */

export const voiceStateInputSchema = z.object({
  segmentId: z.string().uuid(),
  callId: z.string().min(1).max(120),
  physicianItemId: z.string().max(120).nullable(),
  arguments: z.string().max(8000),
});

/**
 * Apply the physician's `registrar_estado` call. Deduplicated by call id (a resend applies nothing),
 * and validated exactly like a chat turn: clamped deltas, known objection ids only, and a
 * scientific concern is not resolved without substance in the representative's last STORED turn.
 */
export async function applyVoiceState(actor: Actor, sessionId: string, raw: unknown, meta: Meta = {}) {
  const input = voiceStateInputSchema.parse(raw);
  const row = await loadOwnSession(actor, sessionId);
  if (row.status !== "active") throw new DomainError("INVALID_STATE", "La sesión no está activa");
  let parsedJson: unknown = {};
  try {
    parsedJson = JSON.parse(input.arguments);
  } catch {
    parsedJson = {};
  }
  const args = voiceStateArgsSchema.parse(parsedJson ?? {});
  const db = getDb();

  const outcome = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(roleplayVoiceEvents)
      .values({
        sessionId,
        organizationId: row.organizationId,
        segmentId: input.segmentId,
        eventKey: `state:${input.callId}`,
        type: "state_applied",
        itemId: input.physicianItemId,
        payload: { callId: input.callId },
      })
      .onConflictDoNothing()
      .returning({ id: roleplayVoiceEvents.id });
    if (!inserted.length) return { applied: false, changes: [] as { id: string; to: string }[] };

    const locked = await tx.execute<{ physician_state: typeof row.physicianState }>(
      sql`select physician_state from roleplay_sessions where id = ${sessionId} for update`,
    );
    const prev = locked.rows[0]?.physician_state ?? row.physicianState;
    const msgs = await tx
      .select({ turnIndex: roleplayMessages.turnIndex, speaker: roleplayMessages.speaker, content: roleplayMessages.content, voiceMeta: roleplayMessages.voiceMeta })
      .from(roleplayMessages)
      .where(eq(roleplayMessages.sessionId, sessionId))
      .orderBy(asc(roleplayMessages.turnIndex), asc(roleplayMessages.id));
    const physTurn = input.physicianItemId ? msgs.find((m) => m.voiceMeta?.itemId === input.physicianItemId) : undefined;
    const turn = physTurn?.turnIndex ?? (msgs.at(-1)?.turnIndex ?? 0) + 1;
    const repText = [...msgs].reverse().find((m) => m.speaker === "representative" && m.turnIndex < turn)?.content ?? "";
    const { state, changes } = evolvePhysicianState(
      prev,
      {
        stateDelta: {
          interestDelta: args.interestDelta,
          trustDelta: args.trustDelta,
          comprehensionDelta: args.comprehensionDelta,
          nextStepDelta: args.nextStepDelta,
          discoverInfo: args.discoverInfo,
          attitude: args.attitude,
          resolveObjection: null,
          activateObjection: null,
          resolveBarrier: null,
          note: null,
        },
        objectionUpdates: args.objectionUpdates,
        learnedFromRepresentative: args.learnedFromRepresentative,
      },
      { turn, repText, detector: await productFactDetector(row.organizationId, row.productId) },
    );
    await tx.update(roleplaySessions).set({ physicianState: state, updatedAt: new Date() }).where(eq(roleplaySessions.id, sessionId));
    if (physTurn) {
      await tx
        .update(roleplayMessages)
        .set({ physicianStateAfter: state })
        .where(and(eq(roleplayMessages.sessionId, sessionId), eq(roleplayMessages.turnIndex, physTurn.turnIndex)));
    }
    if (changes.length) {
      await recordAudit(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: "roleplay.objections_updated",
        entityType: "roleplay_session",
        entityId: sessionId,
        metadata: { changes, modality: "voice" },
        ipAddress: meta.ipAddress ?? null,
      });
    }
    return { applied: true, changes: changes.map((c) => ({ id: c.id, to: c.to })), state };
  });
  const state = "state" in outcome && outcome.state ? outcome.state : null;
  return {
    applied: outcome.applied,
    objectionStatus: state ? objectionCounts(ensureObjections(state)) : null,
  };
}

/* ── Session events ──────────────────────────────────────────────────────── */

export const VOICE_EVENT_TYPES = [
  "segment_connected",
  "segment_closed",
  "mic_denied",
  "mic_muted",
  "mic_unmuted",
  "connection_lost",
  "reconnect_requested",
  "switched_to_chat",
  "finish_requested",
  "interruption",
  "usage",
  "provider_error",
  "diag",
] as const;

const CLOSING_EVENTS = new Set<string>(["segment_closed", "switched_to_chat", "finish_requested", "connection_lost"]);

export const voiceEventsInputSchema = z.object({
  segmentId: z.string().uuid(),
  events: z
    .array(
      z.object({
        key: z.string().min(1).max(160),
        type: z.enum(VOICE_EVENT_TYPES),
        itemId: z.string().max(120).nullable().optional(),
        occurredAt: z.number().int().min(0).max(8_640_000_000_000),
        payload: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .min(1)
    .max(50),
});

/** Store session events once (key per session); each event is linked to its turn when known. */
export async function recordVoiceEvents(actor: Actor, sessionId: string, raw: unknown) {
  const input = voiceEventsInputSchema.parse(raw);
  const row = await loadOwnSession(actor, sessionId);
  if (row.status === "completed" || row.status === "abandoned") return { stored: 0 };
  const db = getDb();
  const itemIds = [...new Set(input.events.map((e) => e.itemId).filter((x): x is string => !!x))];
  const turns = itemIds.length
    ? await db
        .select({ turnIndex: roleplayMessages.turnIndex, itemId: sql<string>`${roleplayMessages.voiceMeta} ->> 'itemId'` })
        .from(roleplayMessages)
        .where(and(eq(roleplayMessages.sessionId, sessionId), inArray(sql`${roleplayMessages.voiceMeta} ->> 'itemId'`, itemIds)))
    : [];
  const turnOf = new Map(turns.map((t) => [t.itemId, t.turnIndex]));
  const values = input.events.map((e) => {
    const limit = e.type === "diag" ? 12_000 : 4000;
    const payload = JSON.stringify(e.payload).length <= limit ? e.payload : { truncated: true };
    return {
      sessionId,
      organizationId: row.organizationId,
      segmentId: input.segmentId,
      eventKey: `${input.segmentId}:${e.key}`,
      type: e.type,
      itemId: e.itemId ?? null,
      turnIndex: e.itemId ? (turnOf.get(e.itemId) ?? null) : null,
      payload,
      occurredAt: new Date(e.occurredAt),
    };
  });
  const stored = await db.insert(roleplayVoiceEvents).values(values).onConflictDoNothing().returning({ id: roleplayVoiceEvents.id });
  // The browser closed its side (chat, finish, unmount, drop): the server hangs up too.
  const live = liveMonitor(sessionId);
  if (live && live.segmentId === input.segmentId && input.events.some((e) => CLOSING_EVENTS.has(e.type))) {
    await live.monitor.end("client_closed");
  }
  return { stored: stored.length };
}

/* ── QA summary (managers / QA scripts) ──────────────────────────────────── */

export async function voiceQaSummary(actor: Actor, sessionId: string) {
  requirePermission(actor, "roleplay:participate");
  const db = getDb();
  const [row] = await db.select().from(roleplaySessions).where(eq(roleplaySessions.id, sessionId)).limit(1);
  const canReview = actor.role === "admin" || actor.role === "manager";
  if (!row || (row.userId !== actor.userId && !canReview) || row.organizationId !== actor.organizationId) {
    throw new DomainError("NOT_FOUND", "Sesión no encontrada");
  }
  requireMarketAccess(actor, row.marketId);
  const [msgs, events] = await Promise.all([
    db.select().from(roleplayMessages).where(eq(roleplayMessages.sessionId, sessionId)).orderBy(asc(roleplayMessages.turnIndex), asc(roleplayMessages.id)),
    db.select().from(roleplayVoiceEvents).where(eq(roleplayVoiceEvents.sessionId, sessionId)).orderBy(asc(roleplayVoiceEvents.occurredAt), asc(roleplayVoiceEvents.id)),
  ]);
  const env = getEnv();
  const usage = events
    .filter((e) => e.type === "usage")
    .map((e) => e.payload as { inputAudioTokens?: number; outputAudioTokens?: number; inputTextTokens?: number; outputTextTokens?: number; cachedTokens?: number })
    .map((u) => ({
      inputAudioTokens: u.inputAudioTokens ?? 0,
      outputAudioTokens: u.outputAudioTokens ?? 0,
      inputTextTokens: u.inputTextTokens ?? 0,
      outputTextTokens: u.outputTextTokens ?? 0,
      cachedTokens: u.cachedTokens ?? 0,
    }));
  const voiceTurns = msgs.filter((m) => m.modality === "voice");
  return {
    voiceTurns: voiceTurns.length,
    latency: latencyStats(voiceTurns.filter((m) => m.speaker === "physician").map((m) => m.voiceMeta?.latencyMs)),
    audibleLatency: latencyStats(voiceTurns.filter((m) => m.speaker === "physician").map((m) => m.voiceMeta?.audibleLatencyMs)),
    segments: events.filter((e) => e.type === "segment_opened").length,
    cost: estimateVoiceUsageCost(usage, {
      audioInPer1M: env.ROLEPLAY_VOICE_COST_AUDIO_IN_PER_1M,
      audioOutPer1M: env.ROLEPLAY_VOICE_COST_AUDIO_OUT_PER_1M,
      textInPer1M: env.ROLEPLAY_VOICE_COST_TEXT_IN_PER_1M,
      textOutPer1M: env.ROLEPLAY_VOICE_COST_TEXT_OUT_PER_1M,
      cachedInPer1M: env.ROLEPLAY_VOICE_COST_CACHED_IN_PER_1M,
    }),
    transcriptionForms: transcriptionForms(
      voiceTurns.filter((m) => m.speaker === "representative").map((m) => m.content),
      await productVoiceAcronyms(row.organizationId, row.productId),
    ),
    events: events.map((e) => ({ type: e.type, turnIndex: e.turnIndex, at: e.occurredAt })),
  };
}

/* ── Scenario voice config (managers) ────────────────────────────────────── */

export const scenarioVoiceConfigSchema = z.object({
  enabled: z.boolean(),
  voice: z.enum(VOICE_OPTIONS),
});

export async function updateScenarioVoiceConfig(actor: Actor, scenarioId: string, raw: unknown, meta: Meta = {}) {
  requirePermission(actor, "roleplay:manage");
  const config: ScenarioVoiceConfig = scenarioVoiceConfigSchema.parse(raw);
  const db = getDb();
  const [scenario] = await db.select().from(roleplayScenarios).where(eq(roleplayScenarios.id, scenarioId)).limit(1);
  if (!scenario || scenario.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Escenario no encontrado");
  await requireAudienceWrite(actor, scenario);
  await db.update(roleplayScenarios).set({ voiceConfig: config, updatedAt: new Date() }).where(eq(roleplayScenarios.id, scenarioId));
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "roleplay.voice_config_updated",
    entityType: "roleplay_scenario",
    entityId: scenarioId,
    metadata: { before: scenario.voiceConfig ?? null, after: config },
    ipAddress: meta.ipAddress ?? null,
  });
  return config;
}
