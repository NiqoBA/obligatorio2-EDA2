/**
 * Browser side of a practice-voice segment (WebRTC to the Realtime provider).
 *
 * Framework-free so it can be exercised with doubles (microphone, peer connection, network):
 *  1. ask for the microphone (denied → status "mic_denied", nothing is opened);
 *  2. ask OUR server for a segment (access checked there; it returns a short-lived client secret);
 *  3. WebRTC offer/answer with the provider; events arrive on the `oai-events` data channel;
 *  4. events go through the pure reducer; confirmed turns are posted IN ORDER and idempotently
 *     (provider item id), state tool calls once their preceding turns are stored;
 *  5. close (chat / finish / drop / time limit): settle open turns, post them, stop the mic tracks
 *     and close the peer connection.
 */

import {
  committableSlots,
  forceFinalize,
  initialVoiceState,
  markCommitted,
  reduceVoiceEvent,
  type RealtimeEvent,
  type VoiceSlot,
  type VoiceState,
  type VoiceToolCall,
} from "@/modules/roleplay/voice/turns";
import { CONTINUE_AFTER_ANNOUNCEMENT } from "@/modules/roleplay/voice/instructions";

export type VoiceStatus =
  | "idle"
  | "requesting_mic"
  | "mic_denied"
  | "connecting"
  | "live"
  | "lost"
  | "closing"
  | "closed"
  | "budget_exhausted"
  | "error";

export type CloseReason = "chat" | "finish" | "lost" | "time_limit" | "unmount" | "error";

export interface DataChannelLike {
  readyState: string;
  send(data: string): void;
  close(): void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
}

export interface PeerLike {
  connectionState: string;
  addTrack(track: MediaStreamTrack, stream: MediaStream): unknown;
  createDataChannel(label: string): DataChannelLike;
  createOffer(): Promise<{ sdp?: string; type: string }>;
  setLocalDescription(d: { sdp?: string; type: string }): Promise<void>;
  setRemoteDescription(d: { sdp: string; type: "answer" }): Promise<void>;
  close(): void;
  ontrack: ((ev: { streams: readonly MediaStream[] }) => void) | null;
  onconnectionstatechange: ((ev?: unknown) => void) | null;
}

export type VoiceDeps = {
  getUserMedia: () => Promise<MediaStream>;
  createPeer: () => PeerLike;
  fetch: typeof fetch;
  now: () => number;
  /** Plays the remote audio (an <audio> element in the browser; a no-op in tests). */
  attachRemoteAudio: (stream: MediaStream | null) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
};

export type VoiceSnapshot = {
  status: VoiceStatus;
  muted: boolean;
  error: string | null;
  segmentId: string | null;
  state: VoiceState;
  committedCount: number;
  pendingPosts: number;
  closedReason: CloseReason | null;
  /** Physician voice is being sent but nothing has been audible for a while (device playback). */
  playbackWarning: boolean;
};

/** Compact diagnostic entry (no audio, no transcript text beyond lengths). */
export type DiagEntry = { t: number; k: string; [x: string]: unknown };

/** Realtime events kept in the diagnostic timeline. */
const DIAG_EVENTS = new Set([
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
  "response.function_call_arguments.done",
  "error",
]);


export class VoiceConnection {
  private snapshot: VoiceSnapshot;
  private stream: MediaStream | null = null;
  private peer: PeerLike | null = null;
  private dc: DataChannelLike | null = null;
  private flushing: Promise<void> | null = null;
  private flushAgain = false;
  private pendingToolCalls: VoiceToolCall[] = [];
  private postedUsage = new Set<string>();
  private postedInterruptions = new Set<string>();
  private lostTimer: unknown = null;
  private limitTimer: unknown = null;
  private listeners = new Set<() => void>();
  private closing: Promise<void> | null = null;
  private followedUp = new Set<string>();
  private playbackTimer: unknown = null;
  private diagBuf: DiagEntry[] = [];
  private diagSeq = 0;
  private diagTimer: unknown = null;
  private segmentT0 = 0;
  private firstDelta = new Set<string>();
  /** Bumped by every close: a start still awaiting the mic or the network gives up. */
  private generation = 0;

  constructor(
    private readonly sessionId: string,
    private readonly deps: VoiceDeps,
    private readonly hooks: { onCommitted?: () => void } = {},
  ) {
    this.snapshot = {
      status: "idle",
      muted: false,
      error: null,
      segmentId: null,
      state: initialVoiceState("pending"),
      committedCount: 0,
      pendingPosts: 0,
      closedReason: null,
      playbackWarning: false,
    };
  }

  /* ── observable state (useSyncExternalStore) ── */
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = () => this.snapshot;
  private set(p: Partial<VoiceSnapshot>) {
    this.snapshot = { ...this.snapshot, ...p };
    for (const l of this.listeners) l();
  }

  private api(path: string, body: unknown) {
    return this.deps.fetch(`/api/roleplay/sessions/${this.sessionId}/voice/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  /** Mic → segment → WebRTC. Never throws: failures end in a status the UI can act on. */
  async start(): Promise<void> {
    if (!["idle", "lost", "closed", "error", "mic_denied"].includes(this.snapshot.status)) return; // never after budget_exhausted
    this.closing = null;
    const gen = ++this.generation;
    const stale = () => gen !== this.generation;
    this.set({ status: "requesting_mic", error: null, closedReason: null });
    try {
      const stream = await this.deps.getUserMedia();
      if (stale()) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      this.stream = stream;
      const settings = stream.getAudioTracks()[0]?.getSettings?.() as Record<string, unknown> | undefined;
      this.diag("mic_settings", {
        echoCancellation: settings?.echoCancellation ?? null,
        noiseSuppression: settings?.noiseSuppression ?? null,
        autoGainControl: settings?.autoGainControl ?? null,
        sampleRate: settings?.sampleRate ?? null,
        channelCount: settings?.channelCount ?? null,
      });
    } catch {
      if (stale()) return;
      this.set({ status: "mic_denied", error: "No hay acceso al micrófono. Revisá el permiso del navegador o seguí por chat." });
      await this.event("mic_denied", "mic_denied", {}, true).catch(() => undefined);
      return;
    }
    this.set({ status: "connecting" });
    try {
      const peer = this.deps.createPeer();
      this.peer = peer;
      peer.ontrack = (e) => this.deps.attachRemoteAudio(e.streams[0] ?? null);
      for (const t of this.stream!.getAudioTracks()) peer.addTrack(t, this.stream!);
      const dc = peer.createDataChannel("oai-events");
      this.dc = dc;
      let opening: string | null = null;
      dc.onmessage = (m) => {
        let ev: RealtimeEvent;
        try {
          ev = JSON.parse(m.data) as RealtimeEvent;
        } catch {
          return;
        }
        this.handleEvent(ev);
      };
      dc.onopen = () => {
        this.set({ status: "live" });
        void this.event("connected", "segment_connected", {});
        if (opening) {
          // Speak the stored opening (a replay: shown, never stored again).
          dc.send(
            JSON.stringify({
              type: "response.create",
              response: {
                instructions: `Decí exactamente esto, con naturalidad y sin agregar nada: «${opening}»`,
                metadata: { kind: "replay" },
                tool_choice: "none",
              },
            }),
          );
        }
      };
      dc.onclose = () => {
        this.diag("dc", { state: "closed" });
        this.onLost("data_channel_closed");
      };
      peer.onconnectionstatechange = () => {
        const s = peer.connectionState;
        this.diag("pc", { state: s });
        if (s === "failed" || s === "closed") this.onLost(`peer_${s}`);
        else if (s === "disconnected") {
          // Brief network hiccups recover on their own; give it a few seconds.
          this.clearLostTimer();
          this.lostTimer = (this.deps.setTimeout ?? setTimeout)(() => {
            if (peer.connectionState === "disconnected") this.onLost("peer_disconnected");
          }, 4000);
        } else if (s === "connected") this.clearLostTimer();
      };

      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      if (stale()) return;
      // OUR server creates the call with this offer (access + budget checked there) and keeps
      // control of it; the browser only receives the SDP answer.
      const res = await this.api("segment", { sdp: offer.sdp });
      const seg = (await res.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        segmentId?: string;
        answerSdp?: string;
        maxSegmentMinutes?: number;
        opening?: string | null;
      };
      if (stale()) return;
      if (!res.ok || !seg.segmentId || !seg.answerSdp) {
        if (res.status === 409 && /tope de gasto/i.test(seg.error ?? "")) {
          this.releaseMedia();
          this.set({ status: "budget_exhausted", error: seg.error ?? null });
          return;
        }
        throw new Error(seg.error ?? "No se pudo abrir la voz.");
      }
      opening = seg.opening ?? null;
      this.segmentT0 = this.deps.now();
      this.set({ segmentId: seg.segmentId, state: initialVoiceState(seg.segmentId) });
      this.diagTimer = (this.deps.setTimeout ?? setTimeout)(() => this.diagTick(), 2000);
      await peer.setRemoteDescription({ type: "answer", sdp: seg.answerSdp });
      const minutes = seg.maxSegmentMinutes ?? 15;
      this.limitTimer = (this.deps.setTimeout ?? setTimeout)(() => void this.close("time_limit"), minutes * 60_000);
    } catch (e) {
      if (stale()) return;
      this.releaseMedia();
      this.set({ status: "error", error: e instanceof Error ? e.message : "No se pudo conectar la voz." });
    }
  }

  handleEvent(ev: RealtimeEvent) {
    this.diagEvent(ev);
    const next = reduceVoiceEvent(this.snapshot.state, ev, this.deps.now());
    if (next === this.snapshot.state) return;
    // Tool calls: answer the provider at once (no new response), apply on our server later.
    if (next.toolCalls.length) {
      for (const c of next.toolCalls) {
        this.pendingToolCalls.push(c);
        this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: c.callId, output: '{"ok":true}' } });
      }
    }
    // A response that only called the state tool leaves the physician silent: ask ONCE for the
    // spoken reply (tool_choice none, so it cannot loop).
    for (const id of next.silentToolResponses) {
      if (this.followedUp.has(id)) continue;
      this.followedUp.add(id);
      this.send({ type: "response.create", response: { tool_choice: "none" } });
      this.diag("silent_tool_followup", { responseId: id });
    }
    // «Claro, lo repito…» and nothing else: ask ONCE to do it now. The nudge goes as a system item
    // (response-level instructions would REPLACE her persona and limits for that response).
    for (const id of next.announceOnlyResponses) {
      if (this.followedUp.has(`a:${id}`)) continue;
      this.followedUp.add(`a:${id}`);
      this.send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: CONTINUE_AFTER_ANNOUNCEMENT }] } });
      this.send({ type: "response.create", response: { tool_choice: "none" } });
      this.diag("announcement_followup", { responseId: id });
    }
    // Playback watchdog: voice sent but nothing audible → device/output problem, say so.
    if (ev.type === "output_audio_buffer.started") {
      this.clearPlaybackTimer();
      this.playbackTimer = (this.deps.setTimeout ?? setTimeout)(() => {
        if (this.snapshot.state.physicianSpeaking && !this.snapshot.state.physicianAudible) {
          this.diag("playback_not_audible", {});
          this.set({ playbackWarning: true });
        }
      }, 2500);
    }
    if (ev.type === "client.audible" || ev.type === "output_audio_buffer.stopped" || ev.type === "output_audio_buffer.cleared") {
      this.clearPlaybackTimer();
      if (this.snapshot.playbackWarning && ev.type === "client.audible") this.set({ playbackWarning: false });
    }
    this.set({ state: { ...next, toolCalls: [] } });
    void this.flush();
  }

  private clearPlaybackTimer() {
    if (this.playbackTimer) (this.deps.clearTimeout ?? clearTimeout)(this.playbackTimer as never);
    this.playbackTimer = null;
  }

  /** Diagnostic timeline: event kinds, ids, provider audio ms, statuses and text LENGTHS only. */
  diag(k: string, data: Record<string, unknown> = {}) {
    this.diagBuf.push({ t: Math.round(this.deps.now() - (this.segmentT0 || this.deps.now())), k, ...data });
    if (this.diagBuf.length >= 25) void this.flushDiag();
  }

  private diagEvent(ev: RealtimeEvent) {
    if (ev.type === "conversation.item.input_audio_transcription.delta") {
      const id = String(ev.item_id ?? "");
      if (!this.firstDelta.has(id)) {
        this.firstDelta.add(id);
        this.diag("transcription.first_delta", { item: id });
      }
      return;
    }
    if (ev.type === "client.audible" || ev.type === "client.silent") {
      this.diag(ev.type, {});
      return;
    }
    if (!DIAG_EVENTS.has(ev.type)) return;
    const r = ev.response as { id?: string; status?: string; status_details?: { reason?: string; type?: string } | null; usage?: { output_token_details?: { audio_tokens?: number } }; output?: { type?: string }[] } | undefined;
    this.diag(ev.type, {
      item: ev.item_id ?? undefined,
      resp: ev.response_id ?? r?.id ?? undefined,
      audioStartMs: ev.audio_start_ms ?? undefined,
      audioEndMs: ev.audio_end_ms ?? undefined,
      status: r?.status ?? undefined,
      reason: r?.status_details?.reason ?? r?.status_details?.type ?? undefined,
      audioOut: r?.usage?.output_token_details?.audio_tokens ?? undefined,
      outputs: r?.output?.map((o) => o.type).join(",") || undefined,
      len: typeof ev.transcript === "string" ? ev.transcript.length : undefined,
      words: typeof ev.transcript === "string" ? ev.transcript.trim().split(/\s+/).filter(Boolean).length : undefined,
      err: (ev.error as { code?: string } | undefined)?.code ?? undefined,
    });
  }

  private diagTick() {
    void this.flushDiag();
    if (this.snapshot.status === "live" || this.snapshot.status === "connecting") {
      this.diagTimer = (this.deps.setTimeout ?? setTimeout)(() => this.diagTick(), 2000);
    }
  }

  private async flushDiag() {
    if (!this.diagBuf.length || !this.snapshot.segmentId) return;
    const entries = this.diagBuf.splice(0, this.diagBuf.length);
    const key = `diag:${++this.diagSeq}`;
    try {
      await this.api("events", { segmentId: this.snapshot.segmentId, events: [{ key, type: "diag", occurredAt: Math.round(this.deps.now()), payload: { entries } }] });
    } catch {
      /* diagnostics are best effort */
    }
  }

  private send(ev: Record<string, unknown>) {
    if (this.dc?.readyState === "open") {
      try {
        this.dc.send(JSON.stringify(ev));
      } catch {
        /* channel closing */
      }
    }
  }

  setMuted(muted: boolean) {
    for (const t of this.stream?.getAudioTracks() ?? []) t.enabled = !muted;
    this.set({ muted });
    void this.event(`mute:${this.deps.now()}`, muted ? "mic_muted" : "mic_unmuted", {});
  }

  /** Post confirmed turns in order, then the state calls and session events that depend on them. */
  flush(): Promise<void> {
    if (this.flushing) {
      this.flushAgain = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      do {
        this.flushAgain = false;
        await this.flushTurns();
        await this.flushToolCalls();
        await this.flushSideEvents();
      } while (this.flushAgain);
    })().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async flushTurns() {
    for (const slot of committableSlots(this.snapshot.state)) {
      const ok = await this.postTurn(slot);
      if (!ok) return; // keep order: retry later (on the next event or on close)
      this.set({ state: markCommitted(this.snapshot.state, [slot.itemId]), committedCount: this.snapshot.committedCount + 1 });
      this.hooks.onCommitted?.();
    }
  }

  private async postTurn(s: VoiceSlot): Promise<boolean> {
    const body = {
      segmentId: this.snapshot.segmentId,
      itemId: s.itemId,
      speaker: s.speaker,
      content: s.text,
      startedAt: Math.round(s.startedAt),
      endedAt: s.endedAt != null ? Math.round(s.endedAt) : null,
      interrupted: s.interrupted,
      incomplete: s.incomplete,
      latencyMs: s.latencyMs,
      audibleLatencyMs: s.audibleLatencyMs,
      playedMs: s.playedMs,
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      this.set({ pendingPosts: this.snapshot.pendingPosts + 1 });
      try {
        const res = await this.api("turns", body);
        if (res.ok) return true;
        if (res.status === 422 || res.status === 404 || res.status === 409) return true; // not retryable: skip
      } catch {
        /* network: retry */
      } finally {
        this.set({ pendingPosts: this.snapshot.pendingPosts - 1 });
      }
      await new Promise((r) => (this.deps.setTimeout ?? setTimeout)(() => r(null), 300 * (attempt + 1)));
    }
    return false;
  }

  private async flushToolCalls() {
    const slots = this.snapshot.state.slots;
    const remaining: VoiceToolCall[] = [];
    for (const c of this.pendingToolCalls) {
      const idx = c.physicianItemId ? slots.findIndex((s) => s.itemId === c.physicianItemId) : slots.length;
      // Only once the representative turns before this answer are stored (the server checks the
      // physician's objection changes against the representative's stored words).
      const ready = slots.slice(0, Math.max(0, idx)).every((s) => s.speaker !== "representative" || s.committed || (s.final && s.dropped));
      if (!ready) {
        remaining.push(c);
        continue;
      }
      try {
        const res = await this.api("state", { segmentId: this.snapshot.segmentId, callId: c.callId, physicianItemId: c.physicianItemId, arguments: c.arguments });
        if (!res.ok && res.status >= 500) remaining.push(c);
      } catch {
        remaining.push(c);
      }
    }
    this.pendingToolCalls = remaining;
  }

  private async flushSideEvents() {
    const st = this.snapshot.state;
    const events: { key: string; type: string; itemId?: string | null; occurredAt: number; payload: Record<string, unknown> }[] = [];
    for (const u of st.usage) {
      if (this.postedUsage.has(u.responseId)) continue;
      events.push({ key: `usage:${u.responseId}`, type: "usage", occurredAt: Math.round(this.deps.now()), payload: { ...u } });
    }
    for (const s of st.slots) {
      if (s.speaker === "physician" && s.interrupted && !this.postedInterruptions.has(s.itemId)) {
        events.push({ key: `interruption:${s.itemId}`, type: "interruption", itemId: s.itemId, occurredAt: Math.round(s.endedAt ?? this.deps.now()), payload: { playedMs: s.playedMs } });
      }
    }
    if (!events.length) return;
    try {
      const res = await this.api("events", { segmentId: this.snapshot.segmentId, events });
      if (res.ok) {
        for (const e of events) {
          if (e.type === "usage") this.postedUsage.add(e.key.slice("usage:".length));
          if (e.type === "interruption" && e.itemId) this.postedInterruptions.add(e.itemId);
        }
      }
    } catch {
      /* retried on the next flush */
    }
  }

  private async event(key: string, type: string, payload: Record<string, unknown>, beforeSegment = false) {
    const segmentId = this.snapshot.segmentId;
    if (!segmentId && !beforeSegment) return;
    // Events before a segment exists (mic denied) get a local id; the server stores them once.
    const seg = segmentId ?? (this.localSegment ??= cryptoRandom());
    try {
      await this.api("events", { segmentId: seg, events: [{ key, type, occurredAt: Math.round(this.deps.now()), payload }] });
    } catch {
      /* best effort */
    }
  }
  private localSegment: string | null = null;

  private onLost(why: string) {
    if (this.snapshot.status !== "live" && this.snapshot.status !== "connecting") return;
    void this.event(`lost:${this.deps.now()}`, "connection_lost", { why });
    void this.close("lost");
  }

  private clearLostTimer() {
    if (this.lostTimer) (this.deps.clearTimeout ?? clearTimeout)(this.lostTimer as never);
    this.lostTimer = null;
  }

  /**
   * Wait briefly for transcriptions still in flight (a rep turn just spoken), then close.
   * Used by «Continuar por chat» and «Finalizar visita».
   */
  async drainAndClose(reason: CloseReason, waitMs = 1500): Promise<void> {
    const until = this.deps.now() + waitMs;
    while (
      this.deps.now() < until &&
      this.snapshot.state.slots.some((s) => !s.final && s.speaker === "representative" && s.endedAt != null)
    ) {
      await new Promise((r) => (this.deps.setTimeout ?? setTimeout)(() => r(null), 100));
    }
    await this.close(reason);
  }

  /** Settle open turns, post them, release the microphone and close the connection. Idempotent. */
  close(reason: CloseReason): Promise<void> {
    if (this.closing) return this.closing;
    const wasLost = reason === "lost";
    this.generation++;
    this.closing = (async () => {
      this.set({ status: "closing" });
      this.clearLostTimer();
      if (this.limitTimer) (this.deps.clearTimeout ?? clearTimeout)(this.limitTimer as never);
      this.releaseMedia();
      this.set({ state: forceFinalize(this.snapshot.state, this.deps.now()) });
      await this.flush();
      // One more pass for anything a failed post left behind.
      if (committableSlots(this.snapshot.state).length) await this.flush();
      this.clearPlaybackTimer();
      if (this.diagTimer) (this.deps.clearTimeout ?? clearTimeout)(this.diagTimer as never);
      this.diag("closed", { reason });
      await this.flushDiag();
      await this.event(`closed:${reason}`, reason === "chat" ? "switched_to_chat" : reason === "finish" ? "finish_requested" : "segment_closed", { reason });
      this.set({ status: wasLost ? "lost" : "closed", closedReason: reason, muted: false });
      // The server may have ended the call (budget, time limit): ask before offering a reconnect.
      if (wasLost || reason === "time_limit") {
        try {
          const res = await this.api("status", {});
          const st = (await res.json()) as { budgetExhausted?: boolean; message?: string | null };
          if (st.budgetExhausted) this.set({ status: "budget_exhausted", error: st.message ?? null });
        } catch {
          /* keep the reconnect offer */
        }
      }
    })();
    return this.closing;
  }

  private releaseMedia() {
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    try {
      this.dc?.close();
    } catch {
      /* ignore */
    }
    if (this.dc) {
      this.dc.onclose = null;
      this.dc.onmessage = null;
    }
    this.dc = null;
    try {
      this.peer?.close();
    } catch {
      /* ignore */
    }
    if (this.peer) this.peer.onconnectionstatechange = null;
    this.peer = null;
    this.deps.attachRemoteAudio(null);
  }

  /** True while the microphone is held (for tests and the UI). */
  get holdsMicrophone(): boolean {
    return !!this.stream;
  }
}

function cryptoRandom(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return "00000000-0000-4000-8000-" + Math.floor(Math.random() * 1e12).toString().padStart(12, "0");
}
