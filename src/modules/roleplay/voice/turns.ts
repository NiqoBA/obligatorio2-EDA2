/**
 * Voice visit event reducer (pure; runs in the browser, unit-tested with doubles).
 *
 * Turns Realtime server events into CONFIRMED turns in speaking order:
 *  - Representative turns open on `speech_started` and are confirmed by the transcription
 *    (`…input_audio_transcription.completed`), which may arrive after the physician already
 *    answered: order follows speech, not finalization.
 *  - Physician turns are confirmed when their audio stops. If the audio was cleared/truncated by
 *    an interruption, what was actually heard cannot be verified against the text: the turn is
 *    kept but marked interrupted + incomplete. A response whose audio never started was never
 *    heard and is dropped.
 *  - Latency = estimated end of representative speech → start of physician audio.
 *  - Every handler is idempotent (a repeated event never creates a second turn).
 */

import { isAnnouncementOnly } from "./instructions";

export type VoiceSpeaker = "representative" | "physician";

export type VoiceSlot = {
  itemId: string;
  speaker: VoiceSpeaker;
  responseId: string | null;
  text: string;
  /** Final (confirmed or abandoned); `dropped` slots are never committed. */
  final: boolean;
  dropped: boolean;
  startedAt: number;
  endedAt: number | null;
  interrupted: boolean;
  incomplete: boolean;
  latencyMs: number | null;
  /** End of representative speech → first AUDIBLE physician audio, measured on the device. */
  audibleLatencyMs: number | null;
  audibleAt: number | null;
  playedMs: number | null;
  committed: boolean;
  // physician bookkeeping
  audioStartedAt: number | null;
  audioDone: boolean;
  transcriptDone: boolean;
  responseDone: boolean;
  cancelled: boolean;
  /** Replay of an already stored line (e.g. the spoken opening): shown, never committed. */
  replay: boolean;
};

export type VoiceToolCall = { callId: string; name: string; arguments: string; responseId: string | null; physicianItemId: string | null };

export type VoiceUsage = {
  responseId: string;
  inputTokens: number;
  outputTokens: number;
  inputAudioTokens: number;
  outputAudioTokens: number;
  inputTextTokens: number;
  outputTextTokens: number;
  cachedTokens: number;
};

export type VoiceState = {
  segmentId: string;
  slots: VoiceSlot[];
  /** Client time of input-buffer ms 0 (estimated from the first speech_started). */
  bufferOriginAt: number | null;
  /** Last representative speech end not yet answered. */
  pendingSpeechEnd: { itemId: string; at: number } | null;
  repSpeaking: boolean;
  /** Provider says physician audio is being sent (output buffer started, not stopped/cleared). */
  physicianSpeaking: boolean;
  /** The physician's voice is actually AUDIBLE on the device (level detector). */
  physicianAudible: boolean;
  /** The representative finished a turn and no physician audio has started yet. */
  awaitingResponse: boolean;
  /**
   * Responses that ended with only the state tool call and no speech (the physician would stay
   * silent). The controller asks once for the spoken reply.
   */
  silentToolResponses: string[];
  /** Responses that only announced what she would do («Claro, lo repito…») and stopped. */
  announceOnlyResponses: string[];
  replayResponses: string[];
  toolCalls: VoiceToolCall[];
  seenToolCalls: string[];
  usage: VoiceUsage[];
  errors: { at: number; code: string | null; message: string }[];
};

export type RealtimeEvent = { type: string; [k: string]: unknown };

export function initialVoiceState(segmentId: string): VoiceState {
  return {
    segmentId,
    slots: [],
    bufferOriginAt: null,
    pendingSpeechEnd: null,
    repSpeaking: false,
    physicianSpeaking: false,
    physicianAudible: false,
    awaitingResponse: false,
    silentToolResponses: [],
    announceOnlyResponses: [],
    replayResponses: [],
    toolCalls: [],
    seenToolCalls: [],
    usage: [],
    errors: [],
  };
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function newSlot(itemId: string, speaker: VoiceSpeaker, at: number, responseId: string | null, replay = false): VoiceSlot {
  return {
    itemId,
    speaker,
    responseId,
    text: "",
    final: false,
    dropped: false,
    startedAt: at,
    endedAt: null,
    interrupted: false,
    incomplete: false,
    latencyMs: null,
    audibleLatencyMs: null,
    audibleAt: null,
    playedMs: null,
    committed: false,
    audioStartedAt: null,
    audioDone: false,
    transcriptDone: false,
    responseDone: false,
    cancelled: false,
    replay,
  };
}

function patch(state: VoiceState, itemId: string, fn: (s: VoiceSlot) => VoiceSlot): VoiceState {
  const i = state.slots.findIndex((s) => s.itemId === itemId);
  if (i < 0) return state;
  const slots = state.slots.slice();
  slots[i] = settle(fn({ ...slots[i]! }));
  return { ...state, slots };
}

function ensure(state: VoiceState, itemId: string, speaker: VoiceSpeaker, at: number, responseId: string | null = null): VoiceState {
  if (state.slots.some((s) => s.itemId === itemId)) return state;
  const replay = !!responseId && state.replayResponses.includes(responseId);
  return { ...state, slots: [...state.slots, newSlot(itemId, speaker, at, responseId, replay)] };
}

/** Physician finalization rule (see header). Representative slots finalize on transcription. */
function settle(s: VoiceSlot): VoiceSlot {
  if (s.final || s.speaker !== "physician") return s;
  if (s.audioDone && (s.transcriptDone || s.responseDone)) {
    return { ...s, final: true, dropped: s.replay || !s.text.trim() };
  }
  // A response cancelled before any audio played was never heard.
  if (s.responseDone && s.cancelled && s.audioStartedAt == null) {
    return { ...s, final: true, dropped: true };
  }
  return s;
}

function slotsOfResponse(state: VoiceState, responseId: string | null): VoiceSlot[] {
  if (!responseId) return [];
  return state.slots.filter((s) => s.speaker === "physician" && s.responseId === responseId);
}

/**
 * Apply one Realtime server event. `now` is the client receive time (ms). Unknown events are
 * ignored. Pure: returns a new state object.
 */
export function reduceVoiceEvent(state: VoiceState, ev: RealtimeEvent, now: number): VoiceState {
  switch (ev.type) {
    case "input_audio_buffer.speech_started": {
      const itemId = str(ev.item_id);
      if (!itemId) return state;
      const startMs = num(ev.audio_start_ms);
      const origin = state.bufferOriginAt ?? (startMs != null ? now - startMs : null);
      const startedAt = origin != null && startMs != null ? origin + startMs : now;
      const next = ensure({ ...state, bufferOriginAt: origin, repSpeaking: true, awaitingResponse: false }, itemId, "representative", startedAt);
      return next;
    }
    case "input_audio_buffer.speech_stopped": {
      const itemId = str(ev.item_id);
      if (!itemId) return state;
      const endMs = num(ev.audio_end_ms);
      const at = state.bufferOriginAt != null && endMs != null ? Math.min(now, state.bufferOriginAt + endMs) : now;
      let next = ensure(state, itemId, "representative", at);
      next = patch(next, itemId, (s) => ({ ...s, endedAt: s.endedAt ?? at }));
      return { ...next, repSpeaking: false, awaitingResponse: true, pendingSpeechEnd: { itemId, at } };
    }
    case "conversation.item.input_audio_transcription.delta": {
      const itemId = str(ev.item_id);
      if (!itemId) return state;
      const next = ensure(state, itemId, "representative", now);
      return patch(next, itemId, (s) => (s.final ? s : { ...s, text: s.text + (str(ev.delta) ?? "") }));
    }
    case "conversation.item.input_audio_transcription.completed": {
      const itemId = str(ev.item_id);
      if (!itemId) return state;
      const next = ensure(state, itemId, "representative", now);
      const text = (str(ev.transcript) ?? "").trim();
      return patch(next, itemId, (s) =>
        s.final && !s.dropped ? s : { ...s, text, final: true, dropped: !text, incomplete: false, endedAt: s.endedAt ?? now },
      );
    }
    case "conversation.item.input_audio_transcription.failed": {
      const itemId = str(ev.item_id);
      if (!itemId) return state;
      const next = ensure(state, itemId, "representative", now);
      return patch(next, itemId, (s) =>
        s.final ? s : { ...s, final: true, incomplete: true, text: s.text.trim() || "[Intervención no transcrita]", endedAt: s.endedAt ?? now },
      );
    }
    case "response.created": {
      const r = ev.response as { id?: string; metadata?: Record<string, unknown> | null } | undefined;
      if (r?.id && r.metadata?.kind === "replay" && !state.replayResponses.includes(r.id)) {
        return { ...state, replayResponses: [...state.replayResponses, r.id] };
      }
      return state;
    }
    case "response.output_item.added":
    case "conversation.item.added": {
      const item = ev.item as { id?: string; type?: string; role?: string } | undefined;
      if (!item?.id || item.type !== "message" || item.role !== "assistant") return state;
      return ensure(state, item.id, "physician", now, str(ev.response_id));
    }
    case "response.output_audio_transcript.delta": {
      const itemId = str(ev.item_id);
      if (!itemId) return state;
      const next = ensure(state, itemId, "physician", now, str(ev.response_id));
      return patch(next, itemId, (s) => (s.transcriptDone ? s : { ...s, responseId: s.responseId ?? str(ev.response_id), text: s.text + (str(ev.delta) ?? "") }));
    }
    case "response.output_audio_transcript.done": {
      const itemId = str(ev.item_id);
      if (!itemId) return state;
      const next = ensure(state, itemId, "physician", now, str(ev.response_id));
      return patch(next, itemId, (s) => ({ ...s, text: (str(ev.transcript) ?? s.text).trim(), transcriptDone: true }));
    }
    case "output_audio_buffer.started": {
      const responseId = str(ev.response_id);
      let next: VoiceState = { ...state, physicianSpeaking: true, awaitingResponse: false };
      // Chained responses (e.g. the automatic continuation after «Claro, lo repito…») play back to
      // back in the same output buffer: the provider sends no «stopped» for the earlier one. Its
      // audio ended when this one began, so it closes as COMPLETE (seen live: it stayed open until
      // «Finalizar visita», was marked interrupted, and blocked storing every later turn).
      for (const prev of next.slots) {
        if (prev.speaker === "physician" && prev.responseId !== responseId && prev.audioStartedAt != null && !prev.audioDone) {
          next = patch(next, prev.itemId, (x) => ({ ...x, audioDone: true, endedAt: now }));
        }
      }
      const pending = state.pendingSpeechEnd;
      let consumed = false;
      for (const s of slotsOfResponse(next, responseId)) {
        next = patch(next, s.itemId, (x) => {
          if (x.audioStartedAt != null) return x;
          const latency = !x.replay && pending && !consumed ? Math.max(0, Math.round(now - pending.at)) : null;
          if (latency != null) consumed = true;
          return { ...x, audioStartedAt: now, startedAt: now, latencyMs: latency };
        });
      }
      return consumed ? { ...next, pendingSpeechEnd: null } : next;
    }
    case "output_audio_buffer.stopped":
    case "output_audio_buffer.cleared": {
      const responseId = str(ev.response_id);
      const cleared = ev.type === "output_audio_buffer.cleared";
      let next: VoiceState = { ...state, physicianSpeaking: false, physicianAudible: false };
      for (const s of slotsOfResponse(next, responseId)) {
        next = patch(next, s.itemId, (x) =>
          x.audioDone
            ? x
            : {
                ...x,
                audioDone: true,
                endedAt: x.audioStartedAt != null ? now : x.endedAt,
                interrupted: x.interrupted || cleared,
                incomplete: x.incomplete || cleared,
              },
        );
      }
      return next;
    }
    case "conversation.item.truncated": {
      const itemId = str(ev.item_id);
      if (!itemId) return state;
      return patch(state, itemId, (s) => ({ ...s, interrupted: true, incomplete: true, playedMs: num(ev.audio_end_ms) }));
    }
    case "response.done": {
      const r = ev.response as
        | {
            id?: string;
            status?: string;
            output?: { type?: string; role?: string }[];
            usage?: {
              input_tokens?: number;
              output_tokens?: number;
              input_token_details?: { audio_tokens?: number; text_tokens?: number; cached_tokens?: number };
              output_token_details?: { audio_tokens?: number; text_tokens?: number };
            };
          }
        | undefined;
      if (!r?.id) return state;
      let next = state;
      const cancelled = r.status === "cancelled" || r.status === "incomplete";
      for (const s of slotsOfResponse(next, r.id)) {
        next = patch(next, s.itemId, (x) => ({
          ...x,
          responseDone: true,
          cancelled,
          interrupted: x.interrupted || (cancelled && x.audioStartedAt != null),
          incomplete: x.incomplete || (cancelled && x.audioStartedAt != null),
        }));
      }
      // Tool call without speech: the physician would stay silent (seen live: a response with 0 audio
      // tokens right after the representative spoke). Flag it once for a spoken follow-up.
      const output = r.output ?? [];
      const hasTool = output.some((o) => o.type === "function_call");
      const spoke =
        output.some((o) => o.type === "message") &&
        (r.usage?.output_token_details?.audio_tokens ?? 1) > 0;
      if (
        r.status === "completed" &&
        hasTool &&
        !spoke &&
        !state.replayResponses.includes(r.id) &&
        !next.silentToolResponses.includes(r.id)
      ) {
        next = { ...next, silentToolResponses: [...next.silentToolResponses, r.id] };
      }
      // Announcement without content: she said she would repeat / think and her turn ended.
      if (r.status === "completed" && !state.replayResponses.includes(r.id) && !next.announceOnlyResponses.includes(r.id)) {
        const spoken = slotsOfResponse(next, r.id)
          .map((x) => x.text)
          .join(" ")
          .trim();
        if (spoken && isAnnouncementOnly(spoken)) next = { ...next, announceOnlyResponses: [...next.announceOnlyResponses, r.id] };
      }
      if (r.usage && !next.usage.some((u) => u.responseId === r.id)) {
        const u = r.usage;
        next = {
          ...next,
          usage: [
            ...next.usage,
            {
              responseId: r.id,
              inputTokens: u.input_tokens ?? 0,
              outputTokens: u.output_tokens ?? 0,
              inputAudioTokens: u.input_token_details?.audio_tokens ?? 0,
              inputTextTokens: u.input_token_details?.text_tokens ?? 0,
              cachedTokens: u.input_token_details?.cached_tokens ?? 0,
              outputAudioTokens: u.output_token_details?.audio_tokens ?? 0,
              outputTextTokens: u.output_token_details?.text_tokens ?? 0,
            },
          ],
        };
      }
      return next;
    }
    case "response.function_call_arguments.done": {
      const callId = str(ev.call_id);
      if (!callId || state.seenToolCalls.includes(callId)) return state;
      const responseId = str(ev.response_id);
      const phys = slotsOfResponse(state, responseId)[0] ?? null;
      return {
        ...state,
        seenToolCalls: [...state.seenToolCalls, callId],
        toolCalls: [
          ...state.toolCalls,
          { callId, name: str(ev.name) ?? "", arguments: str(ev.arguments) ?? "{}", responseId, physicianItemId: phys?.itemId ?? null },
        ],
      };
    }
    case "client.silent":
      return state.physicianAudible ? { ...state, physicianAudible: false } : state;
    case "client.audible": {
      // Emitted by the browser when the remote audio actually becomes audible (level detector).
      const audibleState = state.physicianAudible ? state : { ...state, physicianAudible: true, awaitingResponse: false };
      const target = [...state.slots].reverse().find((x) => x.speaker === "physician" && x.audioStartedAt != null && x.audibleAt == null && !x.replay);
      if (!target) return audibleState;
      return patch(audibleState, target.itemId, (x) => ({
        ...x,
        audibleAt: now,
        audibleLatencyMs: x.latencyMs != null && x.audioStartedAt != null ? Math.round(x.latencyMs + (now - x.audioStartedAt)) : null,
      }));
    }
    case "error": {
      const e = ev.error as { code?: string; message?: string } | undefined;
      return { ...state, errors: [...state.errors, { at: now, code: e?.code ?? null, message: e?.message ?? "error" }] };
    }
    default:
      return state;
  }
}

/**
 * Confirmed turns ready to persist, in speaking order. Stops at the first turn that is still
 * open, so a late transcription never lets a later turn take its place.
 */
export function committableSlots(state: VoiceState): VoiceSlot[] {
  const out: VoiceSlot[] = [];
  for (const s of state.slots) {
    if (s.committed || (s.final && s.dropped)) continue;
    if (!s.final) break;
    out.push(s);
  }
  return out;
}

export function markCommitted(state: VoiceState, itemIds: string[]): VoiceState {
  if (!itemIds.length) return state;
  return { ...state, slots: state.slots.map((s) => (itemIds.includes(s.itemId) ? { ...s, committed: true } : s)) };
}

/** Hand the silent tool-only responses to the controller (each is followed up once). */
export function takeSilentToolResponses(state: VoiceState): { ids: string[]; state: VoiceState } {
  return { ids: state.silentToolResponses, state: { ...state, silentToolResponses: [] } };
}

export function takeToolCalls(state: VoiceState): { calls: VoiceToolCall[]; state: VoiceState } {
  return { calls: state.toolCalls, state: { ...state, toolCalls: [] } };
}

/**
 * Close of a segment (switch to chat, finish, disconnect): whatever is still open is settled —
 * partial representative text becomes an incomplete turn, physician audio that started becomes an
 * interrupted/incomplete turn, and anything never heard or never said is dropped.
 */
export function forceFinalize(state: VoiceState, now: number): VoiceState {
  return {
    ...state,
    repSpeaking: false,
    physicianSpeaking: false,
    physicianAudible: false,
    awaitingResponse: false,
    slots: state.slots.map((s) => {
      if (s.final) return s;
      if (s.speaker === "representative") {
        const text = s.text.trim();
        return { ...s, final: true, dropped: !text, incomplete: true, text, endedAt: s.endedAt ?? now };
      }
      const heard = s.audioStartedAt != null && !!s.text.trim() && !s.replay;
      return {
        ...s,
        final: true,
        dropped: !heard,
        interrupted: heard && !s.audioDone ? true : s.interrupted,
        incomplete: heard && !s.audioDone ? true : s.incomplete,
        text: s.text.trim(),
        endedAt: s.endedAt ?? (heard ? now : null),
      };
    }),
  };
}

/** Live subtitles: the open (not yet confirmed) text of each party. */
export function liveCaptions(state: VoiceState): { representative: string; physician: string } {
  const open = state.slots.filter((s) => !s.committed && !s.dropped);
  const last = (sp: VoiceSpeaker) => [...open].reverse().find((s) => s.speaker === sp)?.text ?? "";
  return { representative: last("representative"), physician: last("physician") };
}
