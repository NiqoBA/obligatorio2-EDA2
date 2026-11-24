/**
 * Voice screen states, live transcript and cut diagnosis — with DOUBLES (scripted Realtime events).
 */
import { describe, expect, it } from "vitest";
import { voiceVisual } from "@/components/roleplay/voice-controls";
import type { VoiceSnapshot } from "@/components/roleplay/voice-connection";
import { diagnoseVoice, wordOverlap } from "@/modules/roleplay/voice/diagnose";
import { buildLiveTranscript } from "@/modules/roleplay/voice/live-transcript";
import { initialVoiceState, reduceVoiceEvent, type RealtimeEvent, type VoiceState } from "@/modules/roleplay/voice/turns";

const snap = (state: VoiceState, extra: Partial<VoiceSnapshot> = {}): VoiceSnapshot => ({
  status: "live",
  muted: false,
  error: null,
  segmentId: "s",
  state,
  committedCount: 0,
  pendingPosts: 0,
  closedReason: null,
  playbackWarning: false,
  ...extra,
});
const run = (evs: [number, RealtimeEvent][], st = initialVoiceState("s")) => evs.reduce((s, [t, e]) => reduceVoiceEvent(s, e, t), st);
const NAME = "Dra. Ana Ríos (sintético)";

describe("Voz · estados del indicador ligados a eventos y a la reproducción efectiva", () => {
  it("escucha → preparación → audio audible → escucha", () => {
    let s = initialVoiceState("s");
    expect(voiceVisual(snap(s, { status: "connecting" }), NAME).title).toBe("Conectando…");
    expect(voiceVisual(snap(s), NAME)).toMatchObject({ key: "listening", title: "El cliente te escucha", repSpeaking: false });
    s = run([[100, { type: "input_audio_buffer.speech_started", item_id: "r1", audio_start_ms: 100 }]], s);
    expect(voiceVisual(snap(s), NAME)).toMatchObject({ key: "listening", repSpeaking: true });
    s = run([[2000, { type: "input_audio_buffer.speech_stopped", item_id: "r1", audio_end_ms: 1600 }]], s);
    expect(voiceVisual(snap(s), NAME)).toMatchObject({ key: "preparing", title: "El cliente está preparando su respuesta" });
    // The provider started sending audio, but nothing is audible yet: still «preparing».
    s = run(
      [
        [2300, { type: "response.output_item.added", response_id: "x", item: { id: "p1", type: "message", role: "assistant" } }],
        [2400, { type: "output_audio_buffer.started", response_id: "x" }],
      ],
      s,
    );
    expect(voiceVisual(snap(s), NAME).key).toBe("preparing");
    s = run([[2550, { type: "client.audible" }]], s);
    expect(voiceVisual(snap(s), NAME)).toMatchObject({ key: "speaking", title: "El cliente está hablando" });
    // Muted is visible even while she speaks.
    expect(voiceVisual(snap(s, { muted: true }), NAME)).toMatchObject({ key: "speaking", muted: true });
    s = run([[5000, { type: "output_audio_buffer.stopped", response_id: "x" }]], s);
    expect(voiceVisual(snap(s), NAME).key).toBe("listening");
  });

  it("si el representante interrumpe, la onda se detiene cuando se corta el audio", () => {
    let s = run([
      [0, { type: "response.output_item.added", response_id: "x", item: { id: "p1", type: "message", role: "assistant" } }],
      [10, { type: "output_audio_buffer.started", response_id: "x" }],
      [100, { type: "client.audible" }],
    ]);
    expect(voiceVisual(snap(s), NAME).key).toBe("speaking");
    s = run([[900, { type: "output_audio_buffer.cleared", response_id: "x" }]], s);
    expect(voiceVisual(snap(s), NAME).key).not.toBe("speaking");
    s = run([[300, { type: "client.audible" }], [1200, { type: "client.silent" }]], s);
    expect(s.physicianAudible).toBe(false);
  });

  it("conexión interrumpida: motivo y estado legibles sin color", () => {
    const v = voiceVisual(snap(initialVoiceState("s"), { status: "budget_exhausted", error: "Se alcanzó el tope de gasto de voz de esta práctica. Podés seguir por chat en la misma visita." }), NAME);
    expect(v).toMatchObject({ key: "interrupted", title: "Se alcanzó el tope de voz de esta práctica" });
    expect(v.detail).toMatch(/seguir por chat/);
    expect(voiceVisual(snap(initialVoiceState("s"), { status: "lost" }), NAME).detail).toMatch(/guardada/);
    expect(voiceVisual(snap(initialVoiceState("s")), "Dr. Pérez").title).toBe("El cliente te escucha");
  });
});

describe("Voz · respuesta muda (solo herramienta): causa confirmada en la práctica real", () => {
  it("una respuesta que solo llama a la herramienta, sin audio, se marca para pedir la respuesta hablada", () => {
    const s = run([
      [0, { type: "response.created", response: { id: "r9" } }],
      [800, { type: "response.function_call_arguments.done", call_id: "c9", name: "registrar_estado", arguments: "{}", response_id: "r9" }],
      [810, { type: "response.done", response: { id: "r9", status: "completed", output: [{ type: "function_call" }], usage: { output_tokens: 166, output_token_details: { audio_tokens: 0, text_tokens: 166 } } } }],
    ]);
    expect(s.silentToolResponses).toEqual(["r9"]);
    // A normal response (speech + tool) is not flagged.
    const ok = run([[0, { type: "response.done", response: { id: "r1", status: "completed", output: [{ type: "message" }, { type: "function_call" }], usage: { output_token_details: { audio_tokens: 120 } } } }]]);
    expect(ok.silentToolResponses).toEqual([]);
  });
});

describe("Voz · transcripción en vivo (parcial → final por id de turno)", () => {
  it("el parcial se actualiza en la misma intervención y el final tardío no duplica ni cambia de hablante", () => {
    let s = run([
      [0, { type: "input_audio_buffer.speech_started", item_id: "r1", audio_start_ms: 0 }],
      [300, { type: "conversation.item.input_audio_transcription.delta", item_id: "r1", delta: "Doctora, HER" }],
    ]);
    let e = buildLiveTranscript([], s.slots);
    expect(e).toEqual([expect.objectContaining({ key: "item:r1", speaker: "representative", text: "Doctora, HER", status: "partial" })]);
    // The physician answers BEFORE the representative's final transcript arrives.
    s = run(
      [
        [1500, { type: "input_audio_buffer.speech_stopped", item_id: "r1", audio_end_ms: 1400 }],
        [1700, { type: "response.output_item.added", response_id: "x", item: { id: "p1", type: "message", role: "assistant" } }],
        [1800, { type: "response.output_audio_transcript.delta", item_id: "p1", response_id: "x", delta: "¿Con qué evidencia?" }],
        [2500, { type: "conversation.item.input_audio_transcription.completed", item_id: "r1", transcript: "Doctora, HER2DX estima la pCR." }],
        [2600, { type: "conversation.item.input_audio_transcription.completed", item_id: "r1", transcript: "Doctora, HER2DX estima la pCR." }],
      ],
      s,
    );
    e = buildLiveTranscript([], s.slots);
    expect(e.map((x) => [x.key, x.speaker, x.status])).toEqual([
      ["item:r1", "representative", "final"],
      ["item:p1", "physician", "partial"],
    ]);
    expect(e[0]!.text).toBe("Doctora, HER2DX estima la pCR.");
    // Once stored, the same item is shown once (stored version), never twice.
    const stored = [
      { turnIndex: 0, speaker: "physician", content: "Buenos días.", modality: "text", voiceMeta: null },
      { turnIndex: 1, speaker: "representative", content: "Doctora, HER2DX estima la pCR.", modality: "voice", voiceMeta: { itemId: "r1" } },
    ];
    e = buildLiveTranscript(stored, s.slots);
    expect(e.map((x) => x.key)).toEqual(["turn:0", "item:r1", "item:p1"]);
  });

  it("un turno cortado se muestra como «Interrumpido»; lo descartado (ruido, réplica de apertura) no aparece", () => {
    const s = run([
      [0, { type: "response.created", response: { id: "op", metadata: { kind: "replay" } } }],
      [10, { type: "response.output_item.added", response_id: "op", item: { id: "p0", type: "message", role: "assistant" } }],
      [20, { type: "response.output_audio_transcript.delta", item_id: "p0", response_id: "op", delta: "Buenos días" }],
      [30, { type: "input_audio_buffer.speech_started", item_id: "noise", audio_start_ms: 30 }],
      [400, { type: "conversation.item.input_audio_transcription.completed", item_id: "noise", transcript: "" }],
    ]);
    expect(buildLiveTranscript([], s.slots)).toEqual([]);
    const stored = [{ turnIndex: 4, speaker: "physician", content: "Me preocupa que…", modality: "voice", voiceMeta: { itemId: "p4", interrupted: true, incomplete: true } }];
    expect(buildLiveTranscript(stored, [])[0]).toMatchObject({ interrupted: true, text: "Me preocupa que…" });
  });
});

describe("Voz · diagnóstico de cortes (correlación de líneas de tiempo)", () => {
  it("reproduce el caso real: tras «Mamala.» la respuesta solo llamó a la herramienta (0 audio) y la médica quedó muda", () => {
    const f = diagnoseVoice({
      server: [
        { t: 40_000, k: "input_audio_buffer.speech_started", item: "i5" },
        { t: 41_000, k: "input_audio_buffer.speech_stopped", item: "i5" },
        { t: 41_500, k: "conversation.item.input_audio_transcription.completed", item: "i5", text: "Mamala." },
        { t: 41_900, k: "response.done", resp: "r5", status: "completed", outputs: "function_call", audioOut: 0 },
      ],
      client: [],
      stored: [{ turnIndex: 5, voiceMeta: { itemId: "i5" } }],
    });
    expect(f.map((x) => x.kind)).toEqual(["silent_tool_response"]);
  });

  it("distingue falsa detección, eco del parlante e interrupción real", () => {
    const base = (text: string) => [
      { t: 0, k: "response.created", resp: "r1" },
      { t: 100, k: "response.output_audio_transcript.done", resp: "r1", text: "Me preocupa que el equipo malinterprete el informe de la prueba" },
      { t: 1000, k: "input_audio_buffer.speech_started", item: "i2" },
      { t: 1200, k: "response.done", resp: "r1", status: "cancelled", reason: "turn_detected" },
      { t: 2000, k: "input_audio_buffer.speech_stopped", item: "i2" },
      { t: 2400, k: "conversation.item.input_audio_transcription.completed", item: "i2", text },
    ];
    expect(diagnoseVoice({ server: base("Eh."), client: [], stored: [] })[0]!.kind).toBe("false_barge_in");
    expect(diagnoseVoice({ server: base("el equipo malinterprete el informe"), client: [], stored: [] })[0]!.kind).toBe("echo_suspect");
    expect(diagnoseVoice({ server: base("Justamente por eso le traigo un ejemplo aprobado"), client: [], stored: [] })[0]!.kind).toBe("real_interruption");
    expect(wordOverlap("el equipo malinterprete", "Me preocupa que el equipo malinterprete")).toBe(1);
  });

  it("pausa que cierra el turno antes de tiempo, audio que no suena, caída y cierre por el usuario", () => {
    const f = diagnoseVoice({
      server: [
        { t: 0, k: "input_audio_buffer.speech_started", item: "a" },
        { t: 1500, k: "input_audio_buffer.speech_stopped", item: "a" },
        { t: 2100, k: "input_audio_buffer.speech_started", item: "b" },
      ],
      client: [
        { t: 5000, k: "playback_not_audible" },
        { t: 9000, k: "pc", state: "failed" },
      ],
      stored: [{ turnIndex: 3, voiceMeta: { itemId: "a" } }],
    });
    expect(f.map((x) => [x.kind, x.turnIndex])).toEqual([
      ["premature_turn_end", 3],
      ["playback_not_audible", null],
      ["connection_drop", null],
    ]);
    const userClosed = diagnoseVoice({ server: [], client: [{ t: 100, k: "closed", reason: "chat" }, { t: 120, k: "dc", state: "closed" }], stored: [] });
    expect(userClosed.map((x) => x.kind)).toEqual(["closed_by_user"]);
  });
});
