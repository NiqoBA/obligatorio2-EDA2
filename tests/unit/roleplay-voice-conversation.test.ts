/**
 * Voice conversation quality — with DOUBLES shaped on the real QA session (45eed0ee):
 * spoken opening, announcement-only turns, pause after «Entonces…», audio completeness.
 */
import { describe, expect, it } from "vitest";
import { diagnoseVoice } from "@/modules/roleplay/voice/diagnose";
import {
  isAnnouncementOnly,
  speakable,
  spokenName,
  spokenOpening,
  TURN_DETECTION,
  VOICE_RULES,
} from "@/modules/roleplay/voice/instructions";
import { initialVoiceState, reduceVoiceEvent, type RealtimeEvent } from "@/modules/roleplay/voice/turns";

const run = (evs: [number, RealtimeEvent][]) => evs.reduce((s, [t, e]) => reduceVoiceEvent(s, e, t), initialVoiceState("s"));

describe("Voz · lo que llega a la voz es oral (sin etiquetas ni descripciones del escenario)", () => {
  it("apertura hablada breve; la escrita sigue en la interfaz", () => {
    const pub = { physicianDisplayName: "Dra. Ana Ríos (sintético)", consultationContext: "Consulta ambulatoria de 12 minutos entre pacientes." };
    const o = spokenOpening(pub);
    expect(o).toBe("Buenos días, soy la doctora Ana Ríos. Tengo unos minutos entre pacientes. ¿En qué le puedo ayudar?");
    expect(o).not.toMatch(/sintético|Oncología|ambulatoria|\(/);
    expect(spokenName("Dr. Luis Pérez")).toBe("el doctor Luis Pérez");
    expect(speakable("Buenos días. Soy Dra. Ana Ríos (sintético), Oncología médica [acotación].")).toBe("Buenos días. Soy Dra. Ana Ríos, Oncología médica.");
  });

  it("las reglas piden interlocutora: inquietud concreta, una pregunta, reformular en el mismo turno, no anunciar", () => {
    expect(VOICE_RULES).toMatch(/Nunca anuncies lo que vas a hacer/);
    expect(VOICE_RULES).toMatch(/en ese mismo turno repetí o reformulá/);
    expect(VOICE_RULES).toMatch(/UNA inquietud concreta de tusPreocupaciones/);
    expect(VOICE_RULES).toMatch(/como máximo una pregunta principal por turno/);
    expect(VOICE_RULES).toMatch(/Nunca leas etiquetas, paréntesis/);
    // Limits kept: skepticism, knowledge, no invented evidence, state tool after speaking.
    expect(VOICE_RULES).toMatch(/escepticismo y límites de conocimiento/);
    expect(VOICE_RULES).toMatch(/No inventes datos/);
    expect(VOICE_RULES).not.toMatch(/médic|clínic|científic|HER2DX/i);
    expect(VOICE_RULES).toMatch(/recién al final llamás a la herramienta/);
  });
});

describe("Voz · turnos que solo anuncian («Claro, lo repito…»)", () => {
  it("reconoce los dos casos reales y no confunde un pedido concreto", () => {
    expect(isAnnouncementOnly("Claro, lo repito de forma más sencilla, solo como una idea general.")).toBe(true);
    expect(isAnnouncementOnly("Perfecto, me interesa saber cómo piensa sobre nuevas pruebas. Dame un momento para pensarlo.")).toBe(true);
    expect(isAnnouncementOnly("Claro, vamos por partes. Si quieres, cuéntame qué hace exactamente HER2DX y para qué pacientes puede ser útil.")).toBe(false);
    expect(isAnnouncementOnly("Claro, lo repito: me preocupa que el equipo malinterprete el informe. ¿Tiene un ejemplo aprobado?")).toBe(false);
    expect(isAnnouncementOnly("Me preocupa que no aporte más que IHC e ISH.")).toBe(false);
  });

  it("el reductor marca la respuesta para continuarla (una vez)", () => {
    const s = run([
      [0, { type: "response.created", response: { id: "r8" } }],
      [10, { type: "response.output_item.added", response_id: "r8", item: { id: "p8", type: "message", role: "assistant" } }],
      [1300, { type: "response.output_audio_transcript.done", item_id: "p8", response_id: "r8", transcript: "Claro, lo repito de forma más sencilla, solo como una idea general." }],
      [1320, { type: "response.done", response: { id: "r8", status: "completed", output: [{ type: "message" }, { type: "function_call" }], usage: { output_token_details: { audio_tokens: 88 } } } }],
      [1330, { type: "response.done", response: { id: "r8", status: "completed", output: [{ type: "message" }, { type: "function_call" }], usage: { output_token_details: { audio_tokens: 88 } } } }],
    ]);
    expect(s.announceOnlyResponses).toEqual(["r8"]);
    expect(s.silentToolResponses).toEqual([]); // it did speak: not the silent-tool case
  });
});

describe("Voz · pausa después de «Entonces…»", () => {
  it("detección semántica en «auto» (vuelta atrás medida: «low» esperó 6–7 s tras frases completas); la interrupción sigue activa", () => {
    expect(TURN_DETECTION).toMatchObject({ type: "semantic_vad", eagerness: "auto", interrupt_response: true, create_response: true });
  });

  it("el diagnóstico reproduce el caso real: 3,3 s de silencio tras «Entonces,» cerraron el turno, sin palabras perdidas", () => {
    const f = diagnoseVoice({
      server: [
        { t: 72_754, k: "input_audio_buffer.speech_started", item: "e", audioStartMs: 71_532 },
        { t: 77_781, k: "input_audio_buffer.speech_stopped", item: "e", audioEndMs: 73_260 },
        { t: 78_728, k: "conversation.item.input_audio_transcription.completed", item: "e", text: "Entonces," },
      ],
      client: [],
      stored: [{ turnIndex: 9, voiceMeta: { itemId: "e" } }],
    });
    expect(f).toEqual([expect.objectContaining({ kind: "turn_closed_after_pause", turnIndex: 9 })]);
    expect(f[0]!.detail).toMatch(/esperó 3\.3 s/);
    // A complete sentence that ends normally is not reported.
    const ok = diagnoseVoice({
      server: [
        { t: 1000, k: "input_audio_buffer.speech_started", item: "x", audioStartMs: 0 },
        { t: 5500, k: "input_audio_buffer.speech_stopped", item: "x", audioEndMs: 4000 },
        { t: 5800, k: "conversation.item.input_audio_transcription.completed", item: "x", text: "Le cuento qué mide HER2DX." },
      ],
      client: [],
      stored: [],
    });
    expect(ok).toEqual([]);
  });
});

describe("Voz · ¿se oyó completa la respuesta?", () => {
  const resp = (played: number, audioOut: number, text: string) => [
    { t: 0, k: "response.created", resp: "r" },
    { t: 100, k: "output_audio_buffer.started", resp: "r" },
    { t: 1200, k: "response.output_audio_transcript.done", resp: "r", text },
    { t: 1210, k: "response.done", resp: "r", status: "completed", outputs: "message,function_call", audioOut },
    { t: 100 + played, k: "output_audio_buffer.stopped", resp: "r" },
  ];
  it("caso real: el modelo solo generó la frase y se oyó completa", () => {
    const f = diagnoseVoice({ server: resp(4385, 88, "Claro, lo repito de forma más sencilla, solo como una idea general."), client: [], stored: [] });
    expect(f.map((x) => x.kind)).toEqual(["announcement_only"]);
    expect(f[0]!.detail).toMatch(/se oyó completo \(4385 de ~4400 ms\)/);
  });
  it("si se generó más audio del que sonó (sin interrupción), se reporta como audio incompleto", () => {
    const f = diagnoseVoice({ server: resp(1500, 300, "Claro. Lo que me preocupa es que el equipo lea mal el informe. ¿Tiene un ejemplo?"), client: [], stored: [] });
    expect(f.map((x) => x.kind)).toEqual(["audio_incomplete"]);
    expect(f[0]!.detail).toMatch(/~15000 ms de audio pero sonaron 1500 ms/);
  });
});

describe("Voz · turnos encadenados (caso real fb41f18a, turnos 7 y 8)", () => {
  it("la continuación automática cierra el turno anterior como COMPLETO y ambos se pueden guardar en orden", () => {
    const s = run([
      [52_684, { type: "response.created", response: { id: "NQ" } }],
      [52_690, { type: "response.output_item.added", response_id: "NQ", item: { id: "t7", type: "message", role: "assistant" } }],
      [53_798, { type: "output_audio_buffer.started", response_id: "NQ" }],
      [55_400, { type: "response.output_audio_transcript.done", item_id: "t7", response_id: "NQ", transcript: "Claro, lo repito de forma más simple y luego te hago una pregunta." }],
      [55_459, { type: "response.done", response: { id: "NQ", status: "completed", output: [{ type: "message" }, { type: "function_call" }], usage: { output_token_details: { audio_tokens: 95 } } } }],
      [55_696, { type: "response.created", response: { id: "90" } }],
      [55_700, { type: "response.output_item.added", response_id: "90", item: { id: "t8", type: "message", role: "assistant" } }],
      // No «stopped» for NQ: the continuation's audio starts in the same buffer.
      [58_556, { type: "output_audio_buffer.started", response_id: "90" }],
      [59_587, { type: "response.output_audio_transcript.done", item_id: "t8", response_id: "90", transcript: "Claro. En palabras más simples, quiero saber si HER2DX aporta algo nuevo." }],
      [59_590, { type: "response.done", response: { id: "90", status: "completed", output: [{ type: "message" }], usage: { output_token_details: { audio_tokens: 410 } } } }],
    ]);
    const t7 = s.slots.find((x) => x.itemId === "t7")!;
    expect(t7).toMatchObject({ final: true, interrupted: false, incomplete: false, endedAt: 58_556 });
    expect(s.announceOnlyResponses).toEqual(["NQ"]);
    // t7 is committable right away; t8 when its own audio ends.
    const done = reduceVoiceEvent(s, { type: "output_audio_buffer.stopped", response_id: "90" }, 79_056);
    expect(done.slots.filter((x) => x.final && !x.dropped).map((x) => x.itemId)).toEqual(["t7", "t8"]);
    expect(done.slots.find((x) => x.itemId === "t8")).toMatchObject({ interrupted: false, endedAt: 79_056 });
  });
});
