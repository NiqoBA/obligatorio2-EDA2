/**
 * Server-side control of ONE live voice call (sideband). Fail-closed:
 *  - every `response.done` and transcription is charged to the run budget as it arrives;
 *  - while the call lives, a standing reservation covers the one response that can still be
 *    generated before the next report (+ the longest turn's transcription);
 *  - when what is left (outside that reservation) drops below the reserve kept for chat + the final
 *    evaluation, the call is hung up and any response being created is cancelled;
 *  - a client trying to raise the caps (`session.updated` with other limits) ends the call;
 *  - if the control channel never opens or drops, the call is hung up (no blind spending).
 */

import type { RealtimeSideband } from "@/modules/ai/realtime";
import type { Reservation, RunBudget } from "@/modules/ai/run-budget";
import { type RealtimeRates, type RealtimeResponseUsage, responseCost, transcriptionCost } from "./voice/budget";

export type EndReason =
  | "budget_exhausted"
  | "client_closed"
  | "replaced"
  | "time_limit"
  | "sideband_unavailable"
  | "sideband_lost"
  | "caps_tampered"
  | "turn_too_long"
  | "response_limit"
  | "server_error";

export type MonitorRecord = { type: string; key: string; itemId?: string | null; payload: Record<string, unknown> };

export type MonitorDeps = {
  callId: string;
  segmentId: string;
  sideband: RealtimeSideband;
  hangup: () => Promise<void>;
  budget: RunBudget | null;
  reservation: Reservation | null;
  rates: RealtimeRates;
  /** Part of the run budget that voice must never touch (chat turns + final evaluation). */
  reserveUsd: number;
  caps: { model: string; maxOutputTokens: number; contextTokens: number };
  /** Worst cost of one response under the caps (pending if one is running at the cut). */
  worstResponseUsd: number;
  /** A single representative turn longer than this ends the call (bounds pending transcription). */
  maxTurnMs: number;
  /** Optional hard cap of responses on this call (controlled QA runs). */
  maxResponses?: number | null;
  now?: () => number;
  record: (r: MonitorRecord) => Promise<void> | void;
  maxSegmentMs: number;
  connectTimeoutMs?: number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
  onEnded?: (reason: EndReason) => void;
};

export class VoiceCallMonitor {
  ended: EndReason | null = null;
  connected = false;
  spentUsd = 0;
  responses = 0;
  transcriptions = 0;
  private timers: unknown[] = [];
  private charged = new Set<string>();
  private endPromise: Promise<void> | null = null;
  /** Responses started and not yet reported. */
  private openResponses = new Set<string>();
  /** Speech items not yet transcribed: start / stop times (ms). */
  private speech = new Map<string, { start: number; stop: number | null }>();
  private turnTimers = new Map<string, unknown>();
  private configSeen = 0;
  private errors = 0;
  pendingUsd = 0;
  private diagBuf: Record<string, unknown>[] = [];
  private diagSeq = 0;
  private t0 = 0;

  private now() {
    return (this.d.now ?? Date.now)();
  }

  constructor(private readonly d: MonitorDeps) {}

  start(): void {
    const st = this.d.setTimeout ?? setTimeout;
    this.t0 = this.now();
    this.d.sideband.onOpen(() => {
      this.connected = true;
      void Promise.resolve(
        this.d.record({ type: "sideband_open", key: `sideband:${this.d.callId}:open`, payload: { callId: this.d.callId } }),
      ).catch(() => undefined);
    });
    this.d.sideband.onEvent((ev) => this.handle(ev));
    this.d.sideband.onClose((why) => {
      if (!this.ended) void this.end(this.connected ? "sideband_lost" : "sideband_unavailable", { why });
    });
    this.timers.push(
      st(() => {
        if (!this.connected && !this.ended) void this.end("sideband_unavailable", { why: "timeout" });
      }, this.d.connectTimeoutMs ?? 10_000),
    );
    this.timers.push(st(() => void this.end("time_limit"), this.d.maxSegmentMs));
  }

  /** Remaining budget for voice, outside the standing reservation and the chat/evaluation reserve. */
  get headroomUsd(): number {
    return this.d.budget ? this.d.budget.remainingUsd - this.d.reserveUsd : Number.POSITIVE_INFINITY;
  }

  get exhausted(): boolean {
    return this.headroomUsd < 0;
  }

  /** Server-side timeline (sideband = provider truth): kinds, ids, ms, statuses, final transcripts. */
  private diagEvent(ev: { type: string; [k: string]: unknown }) {
    const keep = [
      "input_audio_buffer.speech_started",
      "input_audio_buffer.speech_stopped",
      "input_audio_buffer.committed",
      "conversation.item.input_audio_transcription.completed",
      "conversation.item.input_audio_transcription.failed",
      "response.created",
      "response.done",
      "output_audio_buffer.started",
      "output_audio_buffer.stopped",
      "output_audio_buffer.cleared",
      "conversation.item.truncated",
      "response.output_audio_transcript.done",
      "error",
    ];
    if (!keep.includes(ev.type)) return;
    const r = ev.response as { id?: string; status?: string; status_details?: { reason?: string; type?: string } | null; usage?: { output_token_details?: { audio_tokens?: number } }; output?: { type?: string }[] } | undefined;
    const entry: Record<string, unknown> = { t: this.now() - this.t0, k: ev.type };
    if (ev.item_id) entry.item = ev.item_id;
    if (ev.response_id ?? r?.id) entry.resp = ev.response_id ?? r?.id;
    if (typeof ev.audio_start_ms === "number") entry.audioStartMs = ev.audio_start_ms;
    if (typeof ev.audio_end_ms === "number") entry.audioEndMs = ev.audio_end_ms;
    if (r?.status) entry.status = r.status;
    if (r?.status_details) entry.reason = r.status_details.reason ?? r.status_details.type;
    if (r?.usage) entry.audioOut = r.usage.output_token_details?.audio_tokens ?? null;
    if (r?.output) entry.outputs = r.output.map((o) => o.type).join(",");
    if (typeof ev.transcript === "string") entry.text = ev.transcript.slice(0, 600);
    if (ev.type === "error") entry.err = (ev.error as { code?: string; message?: string } | undefined)?.code ?? null;
    this.diagBuf.push(entry);
    if (this.diagBuf.length >= 20) this.flushDiag();
  }

  private flushDiag() {
    if (!this.diagBuf.length) return;
    const entries = this.diagBuf.splice(0, this.diagBuf.length);
    void Promise.resolve(
      this.d.record({ type: "diag_server", key: `srv:${this.d.callId}:${++this.diagSeq}`, payload: { entries } }),
    ).catch(() => undefined);
  }

  handle(ev: { type: string; [k: string]: unknown }): void {
    this.diagEvent(ev);
    if (this.ended) {
      // A response the provider still starts after the hang-up request is cancelled.
      if (ev.type === "response.created") this.cancel(ev);
      return;
    }
    switch (ev.type) {
      case "session.created":
        this.recordConfig(ev);
        return;
      case "error": {
        const e = ev.error as { type?: string; code?: string; message?: string; param?: string } | undefined;
        void Promise.resolve(this.d.record({ type: "provider_error", key: `error:${this.d.callId}:${++this.errors}`, payload: { ...e } })).catch(() => undefined);
        return;
      }
      case "response.created": {
        const id = (ev.response as { id?: string } | undefined)?.id;
        if (id) this.openResponses.add(id);
        if (this.d.maxResponses != null && this.responses + this.openResponses.size > this.d.maxResponses) {
          this.cancel(ev);
          if (id) this.openResponses.delete(id);
          void this.end("response_limit");
          return;
        }
        if (this.exhausted) {
          this.cancel(ev);
          void this.end("budget_exhausted");
        }
        return;
      }
      case "input_audio_buffer.speech_started": {
        const id = typeof ev.item_id === "string" ? ev.item_id : `s${this.speech.size}`;
        this.speech.set(id, { start: this.now(), stop: null });
        const st = this.d.setTimeout ?? setTimeout;
        this.turnTimers.set(
          id,
          st(() => {
            if (this.speech.get(id)?.stop == null && !this.ended) void this.end("turn_too_long", { itemId: id });
          }, this.d.maxTurnMs),
        );
        return;
      }
      case "input_audio_buffer.speech_stopped": {
        const id = typeof ev.item_id === "string" ? ev.item_id : null;
        const sp = id ? this.speech.get(id) : null;
        if (sp && id) {
          sp.stop = this.now();
          (this.d.clearTimeout ?? clearTimeout)(this.turnTimers.get(id) as never);
        }
        return;
      }
      case "conversation.item.input_audio_transcription.failed": {
        const id = typeof ev.item_id === "string" ? ev.item_id : null;
        if (id) this.speech.delete(id);
        return;
      }
      case "response.done": {
        const r = ev.response as { id?: string; status?: string; usage?: RealtimeResponseUsage } | undefined;
        if (!r?.id || this.charged.has(`r:${r.id}`)) return;
        this.charged.add(`r:${r.id}`);
        this.openResponses.delete(r.id);
        const line = r.usage ? responseCost(r.usage, this.d.rates) : { usd: 0, tokens: null };
        this.charge(line.usd, "roleplay_voice_response", {
          type: "usage_server",
          key: `usage:${r.id}`,
          payload: { kind: "response", responseId: r.id, status: r.status ?? null, usd: line.usd, tokens: line.tokens, usage: r.usage ?? null },
        });
        this.responses++;
        this.check();
        return;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const itemId = typeof ev.item_id === "string" ? ev.item_id : null;
        const key = `t:${itemId ?? this.transcriptions}`;
        if (this.charged.has(key)) return;
        this.charged.add(key);
        if (itemId) this.speech.delete(itemId);
        const usage = (ev.usage ?? null) as Parameters<typeof transcriptionCost>[0];
        const usd = transcriptionCost(usage, this.d.rates);
        this.charge(usd, "roleplay_voice_transcription", {
          type: "usage_server",
          key: `transcription:${itemId ?? this.transcriptions}`,
          itemId,
          payload: { kind: "transcription", usd, usage },
        });
        this.transcriptions++;
        this.check();
        return;
      }
      case "session.updated": {
        this.recordConfig(ev);
        const s = ev.session as
          | { model?: string; max_output_tokens?: number | string; truncation?: { token_limits?: { post_instructions?: number } } | string }
          | undefined;
        const limit = typeof s?.truncation === "object" ? s.truncation?.token_limits?.post_instructions : undefined;
        const tampered =
          (s?.model != null && s.model !== this.d.caps.model) ||
          (s?.max_output_tokens != null && s.max_output_tokens !== this.d.caps.maxOutputTokens) ||
          (s?.truncation != null && limit !== this.d.caps.contextTokens);
        if (tampered) void this.end("caps_tampered", { session: { model: s?.model, max_output_tokens: s?.max_output_tokens, contextTokens: limit ?? null } });
        return;
      }
      default:
        return;
    }
  }

  /** What the provider actually applied (model, transcription model, caps): evidence for QA. */
  private recordConfig(ev: { type: string; [k: string]: unknown }) {
    const s = (ev.session ?? {}) as {
      model?: string;
      max_output_tokens?: unknown;
      truncation?: unknown;
      audio?: { input?: { transcription?: unknown; turn_detection?: unknown }; output?: { voice?: string } };
    };
    void Promise.resolve(
      this.d.record({
        type: "session_config",
        key: `config:${this.d.callId}:${ev.type}:${++this.configSeen}`,
        payload: {
          event: ev.type,
          model: s.model ?? null,
          voice: s.audio?.output?.voice ?? null,
          transcription: s.audio?.input?.transcription ?? null,
          turnDetection: s.audio?.input?.turn_detection ?? null,
          maxOutputTokens: s.max_output_tokens ?? null,
          truncation: s.truncation ?? null,
        },
      }),
    ).catch(() => undefined);
  }

  /** What may still be billed but was not reported at the cut (charged conservatively). */
  private computePending(reason: EndReason): { usd: number; openResponses: number; untranscribedMs: number; blind: boolean } {
    // The server never saw the call (or lost sight of it before hanging up): whatever happened
    // there is unknown, so the whole margin is charged.
    if ((!this.connected || reason === "sideband_lost" || reason === "sideband_unavailable") && this.d.reservation) {
      return { usd: this.d.reservation.maxCostUsd, openResponses: this.openResponses.size, untranscribedMs: 0, blind: true };
    }
    const now = this.now();
    let untranscribedMs = 0;
    for (const sp of this.speech.values()) untranscribedMs += Math.min(this.d.maxTurnMs, (sp.stop ?? now) - sp.start);
    const usd = this.openResponses.size * this.d.worstResponseUsd + (untranscribedMs / 60_000) * this.d.rates.transcribePendingPerMinute;
    return { usd, openResponses: this.openResponses.size, untranscribedMs, blind: false };
  }

  private cancel(ev: { [k: string]: unknown }) {
    const id = (ev.response as { id?: string } | undefined)?.id;
    this.d.sideband.send({ type: "response.cancel", ...(id ? { response_id: id } : {}) });
  }

  private charge(usd: number, purpose: string, rec: MonitorRecord) {
    this.spentUsd += usd;
    this.d.budget?.chargeExternal(usd, purpose);
    void Promise.resolve(this.d.record(rec)).catch(() => undefined);
  }

  private check() {
    if (this.exhausted) void this.end("budget_exhausted");
  }

  /** Hang up (idempotent), release the reservation and record why. */
  end(reason: EndReason, extra: Record<string, unknown> = {}): Promise<void> {
    if (this.endPromise) return this.endPromise;
    this.ended = reason;
    const ct = this.d.clearTimeout ?? clearTimeout;
    for (const t of this.timers) ct(t as never);
    for (const t of this.turnTimers.values()) ct(t as never);
    this.endPromise = (async () => {
      let hangupError: string | null = null;
      try {
        await this.d.hangup();
      } catch (e) {
        hangupError = e instanceof Error ? e.message : String(e);
      }
      this.d.sideband.close();
      this.flushDiag();
      // Anything still running or untranscribed at the cut is charged now (it may be billed later
      // without a report reaching us). It always fits: the margin was reserved for exactly this.
      const pending = this.computePending(reason);
      this.pendingUsd = pending.usd;
      if (pending.usd > 0) this.d.budget?.chargeExternal(pending.usd, "roleplay_voice_pending_at_cut", "pending");
      if (this.d.budget && this.d.reservation) this.d.budget.release(this.d.reservation);
      await Promise.resolve(
        this.d.record({
          type: reason === "budget_exhausted" ? "budget_exhausted" : "call_ended",
          key: `call:${this.d.callId}:ended`,
          payload: {
            reason,
            callId: this.d.callId,
            spentUsd: this.spentUsd,
            responses: this.responses,
            transcriptions: this.transcriptions,
            pendingUsd: pending.usd,
            pendingOpenResponses: pending.openResponses,
            pendingUntranscribedMs: pending.untranscribedMs,
            pendingBlind: pending.blind,
            budgetRemainingUsd: this.d.budget ? this.d.budget.remainingUsd : null,
            hangupError,
            ...extra,
          },
        }),
      ).catch(() => undefined);
      this.d.onEnded?.(reason);
    })();
    return this.endPromise;
  }
}

/** Live monitors by roleplay session (one call at a time per visit). Survives dev hot reloads. */
const registry = ((globalThis as unknown as { __sgVoiceMonitors?: Map<string, { segmentId: string; monitor: VoiceCallMonitor }> }).__sgVoiceMonitors ??=
  new Map());

export function liveMonitor(sessionId: string) {
  const m = registry.get(sessionId);
  return m && !m.monitor.ended ? m : null;
}
export function registerMonitor(sessionId: string, segmentId: string, monitor: VoiceCallMonitor) {
  registry.set(sessionId, { segmentId, monitor });
}
export function forgetMonitor(sessionId: string, monitor: VoiceCallMonitor) {
  if (registry.get(sessionId)?.monitor === monitor) registry.delete(sessionId);
}
