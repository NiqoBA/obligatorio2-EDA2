/**
 * Live voice QA report (read-only). Usage, against the ISOLATED QA database only:
 *   DATABASE_URL=postgres://…/sgtraining_qa NODE_OPTIONS=--conditions=react-server \
 *     npx tsx scripts/voice-qa-report.ts <sessionId> [<sessionId> …] [--since=ISO]
 *
 * Reports per practice and in total: turns measured, latency (end of speech → first AUDIBLE audio,
 * and → provider audio start), report time, how HER2DX / pCR / IHC / ISH were transcribed and
 * whether a dubious form reached the evaluation, observed cost (voice by kind + chat/evaluation),
 * the voice → chat continuation and the single-report check.
 */
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { aiInvocations, roleplayEvaluations, roleplayMessages, roleplaySessions, roleplayVoiceEvents } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { diagnoseVoice, type DiagEntry } from "@/modules/roleplay/voice/diagnose";
import { latencyStats, voiceMetrics } from "@/modules/roleplay/voice/report";
import { productVoiceAcronyms } from "@/modules/roleplay/fact-detector";
import { transcriptionForms } from "@/modules/roleplay/voice/terms";

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/sgtraining_qa/.test(url) || !/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
    throw new Error("Este reporte solo corre contra la base aislada de QA (sgtraining_qa local).");
  }
  const ids = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const since = process.argv.find((a) => a.startsWith("--since="))?.slice(8);
  if (!ids.length) throw new Error("Indicá al menos un id de sesión.");
  const env = getEnv();
  const db = getDb();

  const sessions = await db.select().from(roleplaySessions).where(inArray(roleplaySessions.id, ids));
  const allLatAudible: (number | null)[] = [];
  const allLatProvider: (number | null)[] = [];
  const voiceUsd = { response: 0, transcription: 0 };
  const tokens = { textIn: 0, audioIn: 0, cachedTextIn: 0, cachedAudioIn: 0, textOut: 0, audioOut: 0 };
  const out: Record<string, unknown>[] = [];

  for (const s of sessions) {
    const [msgs, events, evals] = await Promise.all([
      db.select().from(roleplayMessages).where(eq(roleplayMessages.sessionId, s.id)).orderBy(asc(roleplayMessages.turnIndex)),
      db.select().from(roleplayVoiceEvents).where(eq(roleplayVoiceEvents.sessionId, s.id)).orderBy(asc(roleplayVoiceEvents.occurredAt)),
      db.select().from(roleplayEvaluations).where(eq(roleplayEvaluations.sessionId, s.id)),
    ]);
    const phys = msgs.filter((m) => m.modality === "voice" && m.speaker === "physician");
    const audible = phys.map((m) => m.voiceMeta?.audibleLatencyMs ?? null);
    const provider = phys.map((m) => m.voiceMeta?.latencyMs ?? null);
    allLatAudible.push(...audible);
    allLatProvider.push(...provider);
    for (const e of events.filter((x) => x.type === "usage_server")) {
      const p = e.payload as { kind?: string; usd?: number; tokens?: typeof tokens | null };
      if (p.kind === "response") voiceUsd.response += p.usd ?? 0;
      else voiceUsd.transcription += p.usd ?? 0;
      if (p.tokens) for (const k of Object.keys(tokens) as (keyof typeof tokens)[]) tokens[k] += p.tokens[k] ?? 0;
    }
    const raw = (evals[0]?.llmRaw ?? {}) as {
      timing?: { evaluationMs?: number };
      claimChecks?: { turnIndex: number; verdict: string; propositions?: { text: string; verdict: string; reason: string }[] }[];
      excludedChecks?: { turnIndex: number; statement: string; reason: string }[];
    };
    const repVoice = msgs.filter((m) => m.modality === "voice" && m.speaker === "representative");
    const dubiousTurns = repVoice.filter((m) => (m.voiceMeta?.uncertainTerms ?? []).some((t) => t.ambiguous)).map((m) => m.turnIndex);
    const firstChat = msgs.find((m, i) => i > 0 && m.modality === "text" && msgs.slice(0, i).some((x) => x.modality === "voice"));
    const objections = (s.physicianState.objections ?? []).map((o) => ({ id: o.id, status: o.status, needsEvidence: o.needsEvidence, history: o.history }));
    // Timelines (no audio): server = sideband (provider truth), client = WebRTC/playback.
    const serverDiag = events.filter((e) => e.type === "diag_server").flatMap((e) => ((e.payload as { entries?: DiagEntry[] }).entries ?? []));
    const clientDiag = events.filter((e) => e.type === "diag").flatMap((e) => ((e.payload as { entries?: DiagEntry[] }).entries ?? []));
    const providerFinal = new Map(serverDiag.filter((d) => d.k === "conversation.item.input_audio_transcription.completed").map((d) => [String(d.item), String(d.text ?? "")]));
    const transcriptChain = repVoice.map((m) => {
      const fin = m.voiceMeta?.itemId ? providerFinal.get(m.voiceMeta.itemId) : undefined;
      return {
        turn: m.turnIndex,
        providerFinal: fin ?? null,
        stored: m.content,
        assemblyOrPersistenceMismatch: fin != null && fin.trim() !== m.content.trim(),
        uncertain: (m.voiceMeta?.uncertainTerms ?? []).map((u) => `${u.heard}→${u.term}${u.ambiguous ? " (no verificable)" : ""}`),
      };
    });
    const findings = diagnoseVoice({ server: serverDiag, client: clientDiag, stored: msgs.map((m) => ({ turnIndex: m.turnIndex, voiceMeta: m.voiceMeta ?? null })) });
    const micSettings = clientDiag.find((d) => d.k === "mic_settings") ?? null;
    out.push({
      sessionId: s.id,
      transcriptChain,
      findings,
      micSettings,
      status: s.status,
      turns: { total: msgs.length, voice: msgs.filter((m) => m.modality === "voice").length, text: msgs.filter((m) => m.modality === "text").length },
      measuredPhysicianTurns: audible.filter((x) => x != null).length,
      latencyAudible: latencyStats(audible),
      latencyProviderAudioStart: latencyStats(provider),
      metrics: voiceMetrics(msgs.map((m) => ({ ...m, voiceMeta: m.voiceMeta ?? null }))),
      interruptions: msgs.filter((m) => m.voiceMeta?.interrupted).map((m) => ({ turn: m.turnIndex, playedMs: m.voiceMeta?.playedMs ?? null, text: m.content.slice(0, 120) })),
      // Acronyms of the session's product (same source as the live app: its approved cards).
      transcriptionForms: transcriptionForms(repVoice.map((m) => m.content), await productVoiceAcronyms(s.organizationId, s.productId)),
      dubiousTurns,
      dubiousInEvaluation: {
        notVerifiable: (raw.claimChecks ?? []).flatMap((c) => (c.propositions ?? []).filter((p) => /Transcripción dudosa/.test(p.reason)).map((p) => ({ turn: c.turnIndex, text: p.text }))),
        excluded: (raw.excludedChecks ?? []).filter((x) => /Transcripción dudosa/.test(x.reason)),
      },
      voiceToChat: firstChat
        ? {
            firstChatTurn: firstChat.turnIndex,
            events: events.filter((e) => ["switched_to_chat", "connection_lost", "budget_exhausted", "call_ended"].includes(e.type)).map((e) => ({ type: e.type, reason: (e.payload as { reason?: string }).reason ?? null })),
            modalitySequence: msgs.map((m) => `${m.turnIndex}:${m.speaker[0]}:${m.modality}`).join(" "),
          }
        : null,
      objections,
      evaluations: evals.length,
      reportTimeMs: raw.timing?.evaluationMs ?? null,
      segments: events.filter((e) => e.type === "segment_opened").map((e) => (e.payload as { callId?: string }).callId),
      callEnds: events.filter((e) => e.type === "call_ended" || e.type === "budget_exhausted").map((e) => e.payload),
    });
  }

  const from = since ? new Date(since) : sessions.reduce((a, s) => (s.startedAt < a ? s.startedAt : a), new Date());
  const inv = await db
    .select()
    .from(aiInvocations)
    .where(and(gte(aiInvocations.createdAt, from)));
  const chatUsd = inv
    .filter((i) => i.purpose !== "roleplay_physician_reference" && !/embedding/.test(i.purpose))
    .reduce((a, i) => a + ((i.inputTokens ?? 0) * env.AI_COST_USD_PER_1M_INPUT + (i.outputTokens ?? 0) * env.AI_COST_USD_PER_1M_OUTPUT) / 1e6, 0);
  const embUsd = inv.filter((i) => /embedding|reference|evidence/.test(i.purpose)).reduce((a, i) => a + ((i.inputTokens ?? 0) * env.AI_EMBEDDING_COST_USD_PER_1M) / 1e6, 0);

  const summary = {
    practices: out,
    total: {
      measuredTurns: allLatAudible.filter((x) => x != null).length,
      latencyAudible: latencyStats(allLatAudible),
      latencyProviderAudioStart: latencyStats(allLatProvider),
      targets: { medianMs: 1500, p95Ms: 3000 },
      cost: {
        voiceResponsesUsd: round(voiceUsd.response),
        transcriptionUsd: round(voiceUsd.transcription),
        voiceTokens: tokens,
        chatAndEvaluationUsd: round(chatUsd),
        embeddingsUsd: round(embUsd),
        invocations: inv.map((i) => ({ purpose: i.purpose, model: i.model, status: i.status, in: i.inputTokens, out: i.outputTokens, latencyMs: i.latencyMs })),
        totalUsd: round(voiceUsd.response + voiceUsd.transcription + chatUsd + embUsd),
      },
    },
  };
  console.log(JSON.stringify(summary, null, 2));
}

const round = (n: number) => Math.round(n * 10_000) / 10_000;

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
