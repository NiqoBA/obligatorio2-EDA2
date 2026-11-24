/**
 * Server-side spend control of a voice call, with DOUBLES (sideband socket, hang-up). The real
 * RunBudget is used: it is the same object that guards the chat turns and the evaluation.
 */
import { describe, expect, it } from "vitest";
import type { RealtimeSideband } from "@/modules/ai/realtime";
import { RunBudget } from "@/modules/ai/run-budget";
import { type MonitorRecord, VoiceCallMonitor } from "@/modules/roleplay/voice-monitor";
import { responseCost, transcriptionCost, voiceMarginUsd, worstResponseUsd } from "@/modules/roleplay/voice/budget";

const RATES = {
  audioInPer1M: 10,
  audioOutPer1M: 20,
  textInPer1M: 0.6,
  textOutPer1M: 2.4,
  cachedAudioInPer1M: 0.3,
  cachedTextInPer1M: 0.06,
  transcribePerMinute: 0.006,
  transcribeAudioInPer1M: 2.5,
  transcribeTextOutPer1M: 10,
  transcribePendingPerMinute: 0.012,
};
const CAPS = { maxOutputTokens: 600, contextTokens: 6000, instructionTokens: 4000, maxTurnMinutes: 2 };

class FakeSideband implements RealtimeSideband {
  sent: Record<string, unknown>[] = [];
  closed = false;
  private h = { open: [] as (() => void)[], ev: [] as ((e: { type: string }) => void)[], close: [] as ((w: string) => void)[] };
  onOpen(f: () => void) {
    this.h.open.push(f);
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
  open() {
    this.h.open.forEach((f) => f());
  }
  emit(e: Record<string, unknown>) {
    this.h.ev.forEach((f) => f(e as { type: string }));
  }
  drop() {
    this.h.close.forEach((f) => f("closed:1006"));
  }
}

const usage = (audioIn: number, audioOut: number, cachedAudio = 0, textIn = 3000, cachedText = 0) => ({
  input_tokens: audioIn + textIn,
  output_tokens: audioOut + 40,
  input_token_details: {
    text_tokens: textIn,
    audio_tokens: audioIn,
    cached_tokens: cachedAudio + cachedText,
    cached_tokens_details: { text_tokens: cachedText, audio_tokens: cachedAudio },
  },
  output_token_details: { text_tokens: 40, audio_tokens: audioOut },
});

function monitor(limitUsd: number, reserveUsd = 0.26, opts: { connectTimeoutMs?: number; maxResponses?: number } = {}) {
  let clock = 0;
  const turnTimers: (() => void)[] = [];
  const budget = new RunBudget(limitUsd, { inputPer1M: 2, outputPer1M: 8 });
  const margin = voiceMarginUsd(CAPS, RATES);
  const reservation = budget.reserveFixed(margin, "roleplay_voice_margin");
  const sideband = new FakeSideband();
  const records: MonitorRecord[] = [];
  let hangups = 0;
  const timers: (() => void)[] = [];
  const m = new VoiceCallMonitor({
    callId: "rtc_1",
    segmentId: "seg-1",
    sideband,
    hangup: async () => {
      hangups++;
    },
    budget,
    reservation,
    rates: RATES,
    reserveUsd,
    caps: { model: "gpt-realtime-2.1-mini", maxOutputTokens: 600, contextTokens: 6000 },
    worstResponseUsd: worstResponseUsd(CAPS, RATES),
    maxTurnMs: 2 * 60_000,
    maxResponses: opts.maxResponses ?? null,
    now: () => clock,
    record: (r) => {
      records.push(r);
    },
    maxSegmentMs: 15 * 60_000,
    connectTimeoutMs: opts.connectTimeoutMs ?? 6000,
    setTimeout: (fn, ms) => {
      if (ms === (opts.connectTimeoutMs ?? 6000)) timers.push(fn);
      if (ms === 2 * 60_000) turnTimers.push(fn);
      return null;
    },
    clearTimeout: () => undefined,
  });
  m.start();
  return {
    m,
    budget,
    sideband,
    records,
    hangups: () => hangups,
    fireConnectTimeout: () => timers.forEach((f) => f()),
    fireTurnLimit: () => turnTimers.forEach((f) => f()),
    tick: (ms: number) => (clock += ms),
    margin,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("Voz · costo y margen", () => {
  it("cobra cada modalidad a su tarifa, con caché por modalidad", () => {
    const c = responseCost(usage(2000, 300, 1500, 3000, 2500), RATES);
    // text 500×0.6 + cached text 2500×0.06 + audio 500×10 + cached audio 1500×0.3 + out text 40×2.4 + out audio 300×20
    expect(c.usd).toBeCloseTo((500 * 0.6 + 2500 * 0.06 + 500 * 10 + 1500 * 0.3 + 40 * 2.4 + 300 * 20) / 1e6, 10);
  });

  it("sin detalle de caché por modalidad, se cobra como audio en caché (nunca de menos)", () => {
    const c = responseCost({ input_tokens: 1000, output_tokens: 0, input_token_details: { text_tokens: 0, audio_tokens: 1000, cached_tokens: 1000 } }, RATES);
    expect(c.usd).toBeCloseTo((1000 * 0.3) / 1e6, 10);
  });

  it("transcripción por duración o por tokens (cota superior)", () => {
    expect(transcriptionCost({ type: "duration", seconds: 120 }, RATES)).toBeCloseTo(0.012, 6);
    // gpt-4o-transcribe reports tokens: input at the audio rate, output at the text rate
    expect(transcriptionCost({ type: "tokens", input_tokens: 1000, output_tokens: 100, total_tokens: 1100 }, RATES)).toBeCloseTo((1000 * 2.5 + 100 * 10) / 1e6, 10);
    expect(transcriptionCost(null, RATES)).toBe(0);
  });

  it("margen: peor respuesta + transcripción pendiente (turno en curso + anterior), redondeado hacia arriba al centavo", () => {
    expect(worstResponseUsd(CAPS, RATES)).toBeCloseTo(0.012 + 0.06 + 0.0024, 6);
    // 0.0744 + 2 × 2 min × 0.012 = 0.1224 → 0.13
    expect(voiceMarginUsd(CAPS, RATES)).toBe(0.13);
    expect(voiceMarginUsd({ ...CAPS, maxTurnMinutes: 0.5 }, RATES)).toBe(0.09);
  });
});

describe("Voz · control del gasto desde el servidor (dobles)", () => {
  it("cobra cada respuesta y transcripción una sola vez y deja constancia", () => {
    const t = monitor(1);
    t.sideband.open();
    t.sideband.emit({ type: "response.done", response: { id: "r1", status: "completed", usage: usage(1000, 200) } });
    t.sideband.emit({ type: "response.done", response: { id: "r1", status: "completed", usage: usage(1000, 200) } });
    t.sideband.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "i1", usage: { type: "duration", seconds: 10 } });
    expect(t.m.responses).toBe(1);
    expect(t.m.spentUsd).toBeCloseTo(responseCost(usage(1000, 200), RATES).usd + (10 / 60) * 0.006, 10);
    expect(t.budget.spentUsd).toBeCloseTo(t.m.spentUsd, 10);
    expect(t.records.filter((r) => r.type === "usage_server").map((r) => r.key)).toEqual(["usage:r1", "transcription:i1"]);
    expect(t.hangups()).toBe(0);
  });

  it("al agotarse lo disponible para voz corta la llamada, libera el margen y conserva la reserva para chat y evaluación", async () => {
    // limit 0.50: reserve 0.26 + margin 0.13 → 0.11 for voice
    const t = monitor(0.5);
    t.sideband.open();
    let i = 0;
    while (!t.m.ended && i < 50) {
      t.sideband.emit({ type: "response.done", response: { id: `r${++i}`, status: "completed", usage: usage(1500, 300) } });
    }
    await flush();
    expect(t.m.ended).toBe("budget_exhausted");
    expect(t.hangups()).toBe(1);
    expect(t.sideband.closed).toBe(true);
    // Never past the line: what was spent leaves at least the chat/evaluation reserve.
    expect(t.budget.spentUsd).toBeLessThanOrEqual(0.5 - 0.26 + 1e-9);
    expect(t.budget.remainingUsd).toBeGreaterThanOrEqual(0.26 - 1e-9);
    expect(t.records.at(-1)).toMatchObject({ type: "budget_exhausted", payload: expect.objectContaining({ reason: "budget_exhausted" }) });
    // A response the provider still starts after the hang-up request is cancelled.
    t.sideband.emit({ type: "response.created", response: { id: "late" } });
    expect(t.sideband.sent.at(-1)).toEqual({ type: "response.cancel", response_id: "late" });
  });

  it("una respuesta que ya estaba en curso entra en el margen: el gasto real no supera el tope", async () => {
    const t = monitor(0.5);
    t.sideband.open();
    // Spend right up to the line with one report…
    const big = { input_tokens: 0, output_tokens: 0, input_token_details: { text_tokens: 0, audio_tokens: 0 }, output_token_details: { audio_tokens: 2_500, text_tokens: 0 } }; // $0.05
    t.sideband.emit({ type: "response.done", response: { id: "r1", status: "completed", usage: big } });
    // …then the response already in flight reports its worst case.
    const worst = usage(6000, 600, 0, 4000, 0);
    t.sideband.emit({ type: "response.done", response: { id: "r2", status: "completed", usage: worst } });
    await flush();
    expect(t.m.ended).toBe("budget_exhausted");
    expect(t.budget.spentUsd).toBeLessThanOrEqual(0.5 - 0.26 + 1e-6);
  });

  it("intentar subir los topes desde el navegador corta la llamada", async () => {
    const t = monitor(1);
    t.sideband.open();
    t.sideband.emit({ type: "session.updated", session: { model: "gpt-realtime-2.1-mini", max_output_tokens: 600, truncation: { type: "retention_ratio", token_limits: { post_instructions: 6000 } } } });
    expect(t.m.ended).toBeNull();
    t.sideband.emit({ type: "session.updated", session: { model: "gpt-realtime-2.1-mini", max_output_tokens: "inf" } });
    await flush();
    expect(t.m.ended).toBe("caps_tampered");
    expect(t.hangups()).toBe(1);
  });

  it("si el canal de control no abre o se cae, la llamada se corta (nunca se gasta a ciegas)", async () => {
    const a = monitor(1);
    a.fireConnectTimeout();
    await flush();
    expect(a.m.ended).toBe("sideband_unavailable");
    expect(a.hangups()).toBe(1);

    const b = monitor(1);
    b.sideband.open();
    b.sideband.drop();
    await flush();
    expect(b.m.ended).toBe("sideband_lost");
    expect(b.hangups()).toBe(1);
    // Blind window (no control channel): the whole margin is charged as pending, not released.
    expect(a.m.pendingUsd).toBe(a.margin);
    expect(b.m.pendingUsd).toBe(b.margin);
    expect(b.budget.remainingUsd).toBeCloseTo(1 - b.margin, 10);
  });

  it("al cortar, lo que está en curso (respuesta y audio sin transcribir) se cobra como pendiente y nunca supera el margen", async () => {
    const t = monitor(0.5);
    t.sideband.open();
    t.sideband.emit({ type: "input_audio_buffer.speech_started", item_id: "a" });
    t.tick(30_000);
    t.sideband.emit({ type: "input_audio_buffer.speech_stopped", item_id: "a" });
    t.sideband.emit({ type: "response.created", response: { id: "r9" } });
    t.tick(30_000);
    await t.m.end("client_closed");
    const expected = worstResponseUsd(CAPS, RATES) + 0.5 * 0.012;
    expect(t.m.pendingUsd).toBeCloseTo(expected, 10);
    expect(t.m.pendingUsd).toBeLessThanOrEqual(t.margin);
    expect(t.budget.spentUsd).toBeCloseTo(expected, 10);
    expect(t.records.at(-1)!.payload).toMatchObject({ pendingOpenResponses: 1, pendingUntranscribedMs: 30_000 });
  });

  it("un turno que no termina nunca corta la llamada (acota la transcripción pendiente)", async () => {
    const t = monitor(1);
    t.sideband.open();
    t.sideband.emit({ type: "input_audio_buffer.speech_started", item_id: "long" });
    t.tick(120_000);
    t.fireTurnLimit();
    await flush();
    expect(t.m.ended).toBe("turn_too_long");
    expect(t.m.pendingUsd).toBeCloseTo(2 * 0.012, 10);
  });

  it("registra la configuración que el proveedor realmente aplicó y sus errores", () => {
    const t = monitor(1);
    t.sideband.open();
    t.sideband.emit({ type: "session.created", session: { model: "gpt-realtime-2.1-mini", max_output_tokens: 600, audio: { input: { transcription: { model: "gpt-4o-transcribe", language: "es" } }, output: { voice: "marin" } } } });
    t.sideband.emit({ type: "error", error: { type: "invalid_request_error", code: "x", message: "bad" } });
    expect(t.records.find((r) => r.type === "session_config")!.payload).toMatchObject({ model: "gpt-realtime-2.1-mini", voice: "marin", transcription: { model: "gpt-4o-transcribe" } });
    expect(t.records.find((r) => r.type === "provider_error")!.payload).toMatchObject({ message: "bad" });
  });

  it("control de QA: como máximo N respuestas; la siguiente se cancela y se corta", async () => {
    const t = monitor(1, 0, { maxResponses: 1 });
    t.sideband.open();
    expect(t.records[0]).toMatchObject({ type: "sideband_open" });
    t.sideband.emit({ type: "response.created", response: { id: "r1" } });
    t.sideband.emit({ type: "response.done", response: { id: "r1", status: "completed", usage: usage(0, 30) } });
    t.sideband.emit({ type: "response.created", response: { id: "r2" } });
    await flush();
    expect(t.sideband.sent).toContainEqual({ type: "response.cancel", response_id: "r2" });
    expect(t.m.ended).toBe("response_limit");
    expect(t.m.responses).toBe(1);
  });

  it("terminar es idempotente (cierre del navegador + caída simultánea = un solo corte)", async () => {
    const t = monitor(1);
    t.sideband.open();
    await Promise.all([t.m.end("client_closed"), t.m.end("sideband_lost")]);
    t.sideband.drop();
    await flush();
    expect(t.hangups()).toBe(1);
    expect(t.m.ended).toBe("client_closed");
  });
});
