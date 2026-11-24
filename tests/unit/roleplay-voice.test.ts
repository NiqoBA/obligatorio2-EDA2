import { describe, expect, it } from "vitest";
import { processEvaluation } from "@/modules/roleplay/evaluation-engine";
import { estimateVoiceUsageCost, voiceStateArgsSchema } from "@/modules/roleplay/voice/instructions";
import { buildTimeline, latencyStats, validateCommunication, voiceMetrics } from "@/modules/roleplay/voice/report";
import { detectUncertainTerms, productAcronyms, transcriptionForms } from "@/modules/roleplay/voice/terms";
import {
  committableSlots,
  forceFinalize,
  initialVoiceState,
  liveCaptions,
  markCommitted,
  reduceVoiceEvent,
  type RealtimeEvent,
  type VoiceState,
} from "@/modules/roleplay/voice/turns";

/* ── helpers: a scripted Realtime event stream (test double) ── */

function play(events: [number, RealtimeEvent][], state: VoiceState = initialVoiceState("seg")): VoiceState {
  return events.reduce((s, [t, e]) => reduceVoiceEvent(s, e, t), state);
}
const repSpeech = (id: string, startMs: number, endMs: number, t0: number): [number, RealtimeEvent][] => [
  [t0 + startMs, { type: "input_audio_buffer.speech_started", item_id: id, audio_start_ms: startMs }],
  [t0 + endMs + 500, { type: "input_audio_buffer.speech_stopped", item_id: id, audio_end_ms: endMs }],
];
const transcript = (id: string, text: string, t: number): [number, RealtimeEvent] => [
  t,
  { type: "conversation.item.input_audio_transcription.completed", item_id: id, transcript: text },
];
function physicianReply(item: string, resp: string, text: string, tStart: number, tEnd: number, cleared = false): [number, RealtimeEvent][] {
  return [
    [tStart - 300, { type: "response.created", response: { id: resp } }],
    [tStart - 250, { type: "response.output_item.added", response_id: resp, item: { id: item, type: "message", role: "assistant" } }],
    [tStart - 200, { type: "response.output_audio_transcript.delta", item_id: item, response_id: resp, delta: text.slice(0, 10) }],
    [tStart, { type: "output_audio_buffer.started", response_id: resp }],
    [tStart + 50, { type: "response.output_audio_transcript.done", item_id: item, response_id: resp, transcript: text }],
    [tStart + 60, { type: "response.done", response: { id: resp, status: cleared ? "cancelled" : "completed", usage: { input_tokens: 100, output_tokens: 50, input_token_details: { audio_tokens: 60, text_tokens: 40, cached_tokens: 20 }, output_token_details: { audio_tokens: 45, text_tokens: 5 } } } }],
    [tEnd, { type: cleared ? "output_audio_buffer.cleared" : "output_audio_buffer.stopped", response_id: resp }],
  ];
}

/** Acronyms as productAcronyms() extracts them from the product's approved cards. */
const ACR = ["HER2DX", "pCR", "IHC", "ISH", "HER2"];

describe("Voz · siglas con transcripción dudosa (siglas del producto)", () => {
  it("las siglas salen de las fichas aprobadas del producto (cualquier rubro)", () => {
    expect(productAcronyms(["La cobertura SAT y el plan VIP Gold-2 incluyen SAT 24 h", "Reintegro por SAT"])).toEqual(["SAT", "Gold-2", "VIP"]);
  });

  it("variantes con espacios o mayúsculas se registran pero no son ambiguas", () => {
    const t = detectUncertainTerms("La prueba her 2 dx y también HER2 DX ayudan; HER2DX exacto no se marca", ACR);
    expect(t.map((x) => [x.term, x.heard])).toEqual([
      ["HER2DX", "her 2 dx"],
      ["HER2DX", "HER2 DX"],
    ]);
    expect(t.every((x) => !x.ambiguous)).toBe(true);
  });

  it("sigla cuyas mayúsculas cambian el significado (pCR vs PCR): ambigua salvo forma exacta", () => {
    expect(detectUncertainTerms("La PCR fue del 40%", ACR)).toEqual([expect.objectContaining({ term: "pCR", heard: "PCR", ambiguous: true })]);
    expect(detectUncertainTerms("La pCR fue del 40%", ACR)).toEqual([]);
  });

  it("formas a una letra de dos siglas del producto son ambiguas; deletreos claros no", () => {
    expect(detectUncertainTerms("Con ISC ya lo sabemos", ACR)[0]).toMatchObject({ term: "IHC/ISH", ambiguous: true });
    expect(detectUncertainTerms("por i h c y luego i s h", ACR)).toEqual([
      expect.objectContaining({ term: "IHC", ambiguous: false }),
      expect.objectContaining({ term: "ISH", ambiguous: false }),
    ]);
    expect(detectUncertainTerms("IHC e ISH ya están disponibles", ACR)).toEqual([]);
    expect(detectUncertainTerms("Con ISC ya lo sabemos", [])).toEqual([]);
  });

  it("resume cómo se transcribió cada sigla (QA)", () => {
    const forms = transcriptionForms(["HER2DX y PCR", "her 2 dx, pCR, IHC/ISH"], ACR);
    expect(forms.HER2DX).toEqual({ HER2DX: 1, "her 2 dx": 1 });
    expect(forms.pCR).toEqual({ pCR: 1, PCR: 1 });
    expect(forms.IHC).toEqual({ IHC: 1 });
    expect(forms.ISH).toEqual({ ISH: 1 });
  });
});

describe("Voz · reductor de eventos", () => {
  it("visita normal: orden por habla, latencia y uso", () => {
    const s = play([
      ...repSpeech("rep1", 1000, 4000, 0),
      // physician audio starts 900 ms after the speech_stopped event (1400 ms after real end)
      ...physicianReply("ph1", "r1", "Entiendo. ¿Qué evidencia tiene?", 5400, 8000),
      // transcription arrives AFTER the physician started: the rep turn still goes first
      transcript("rep1", "Hola doctora, le traigo HER2DX.", 5600),
    ]);
    const c = committableSlots(s);
    expect(c.map((x) => [x.speaker, x.text])).toEqual([
      ["representative", "Hola doctora, le traigo HER2DX."],
      ["physician", "Entiendo. ¿Qué evidencia tiene?"],
    ]);
    expect(c[0]!.startedAt).toBe(1000);
    expect(c[0]!.endedAt).toBe(4000);
    expect(c[1]!.latencyMs).toBe(1400); // estimated end of speech (4000) → audio (5400)
    expect(c[1]!.incomplete).toBe(false);
    expect(s.usage).toHaveLength(1);
  });

  it("una transcripción pendiente bloquea los turnos posteriores (no se reordena)", () => {
    const s = play([...repSpeech("rep1", 0, 2000, 0), ...physicianReply("ph1", "r1", "Bien.", 3000, 4000)]);
    expect(committableSlots(s)).toEqual([]);
    const done = reduceVoiceEvent(s, transcript("rep1", "Buenos días", 4100)[1], 4100);
    expect(committableSlots(done).map((x) => x.itemId)).toEqual(["rep1", "ph1"]);
  });

  it("pausas naturales: varios segmentos de habla quedan como turnos separados y vacíos se descartan", () => {
    const s = play([
      ...repSpeech("rep1", 0, 2000, 0),
      transcript("rep1", "Le cuento…", 2600),
      ...repSpeech("noise", 3000, 3200, 0),
      transcript("noise", "", 3800),
      ...repSpeech("rep2", 5000, 7000, 0),
      transcript("rep2", "…que HER2DX estima la pCR.", 7600),
    ]);
    expect(committableSlots(s).map((x) => x.itemId)).toEqual(["rep1", "rep2"]);
  });

  it("interrupción: el turno de la médica queda interrumpido e incompleto", () => {
    const s = play([
      ...repSpeech("rep1", 0, 2000, 0),
      transcript("rep1", "¿Qué le preocupa?", 2600),
      ...physicianReply("ph1", "r1", "Me preocupa que no aporte más que IHC e ISH porque en mi práctica…", 3500, 5000, true),
      [4990, { type: "conversation.item.truncated", item_id: "ph1", audio_end_ms: 1500 }],
      ...repSpeech("rep2", 4800, 6000, 0),
    ]);
    const ph = s.slots.find((x) => x.itemId === "ph1")!;
    expect(ph).toMatchObject({ final: true, interrupted: true, incomplete: true, playedMs: 1500 });
    expect(committableSlots(s).map((x) => x.itemId)).toEqual(["rep1", "ph1"]);
  });

  it("respuesta cancelada antes de sonar: nunca se escuchó y se descarta", () => {
    const s = play([
      [100, { type: "response.output_item.added", response_id: "r9", item: { id: "ph9", type: "message", role: "assistant" } }],
      [150, { type: "response.output_audio_transcript.delta", item_id: "ph9", response_id: "r9", delta: "Bueno" }],
      [200, { type: "response.done", response: { id: "r9", status: "cancelled" } }],
    ]);
    expect(s.slots[0]).toMatchObject({ final: true, dropped: true });
    expect(committableSlots(s)).toEqual([]);
  });

  it("eventos duplicados no crean turnos ni llamadas repetidas", () => {
    const base: [number, RealtimeEvent][] = [
      ...repSpeech("rep1", 0, 1000, 0),
      transcript("rep1", "Hola", 1600),
      ...physicianReply("ph1", "r1", "Hola.", 2000, 3000),
      [3100, { type: "response.function_call_arguments.done", call_id: "c1", name: "registrar_estado", arguments: "{}", response_id: "r1" }],
    ];
    const s = play([...base, ...base]);
    expect(s.slots).toHaveLength(2);
    expect(s.toolCalls).toHaveLength(1);
    expect(s.toolCalls[0]!.physicianItemId).toBe("ph1");
    expect(s.usage).toHaveLength(1);
    const committed = markCommitted(s, ["rep1", "ph1"]);
    expect(committableSlots(play(base, committed))).toEqual([]);
  });

  it("la apertura repetida en voz se muestra pero no se guarda", () => {
    const s = play([
      [0, { type: "response.created", response: { id: "r0", metadata: { kind: "replay" } } }],
      ...physicianReply("ph0", "r0", "Buenos días, soy la Dra. Ríos.", 500, 2500).slice(1),
    ]);
    expect(s.slots[0]).toMatchObject({ replay: true, dropped: true, latencyMs: null });
    expect(committableSlots(s)).toEqual([]);
  });

  it("cierre (chat, fin o caída): lo abierto se asienta como incompleto o se descarta", () => {
    const s = play([
      ...repSpeech("rep1", 0, 1000, 0),
      [1200, { type: "conversation.item.input_audio_transcription.delta", item_id: "rep1", delta: "Quería comentarle" }],
      [1300, { type: "response.output_item.added", response_id: "r1", item: { id: "ph1", type: "message", role: "assistant" } }],
      [1350, { type: "response.output_audio_transcript.delta", item_id: "ph1", response_id: "r1", delta: "Claro" }],
      [1400, { type: "output_audio_buffer.started", response_id: "r1" }],
      [1500, { type: "response.output_item.added", response_id: "r2", item: { id: "ph2", type: "message", role: "assistant" } }],
    ]);
    expect(liveCaptions(s)).toEqual({ representative: "Quería comentarle", physician: "" });
    const f = forceFinalize(s, 2000);
    expect(committableSlots(f).map((x) => [x.itemId, x.incomplete, x.interrupted])).toEqual([
      ["rep1", true, false],
      ["ph1", true, true],
    ]);
    expect(f.slots.find((x) => x.itemId === "ph2")!.dropped).toBe(true);
  });

  it("primer audio audible: latencia medida en el dispositivo, aparte del inicio del audio del proveedor", () => {
    let s = play([...repSpeech("rep1", 1000, 4000, 0), transcript("rep1", "Hola", 4600), ...physicianReply("ph1", "r1", "Buenas.", 5400, 8000)]);
    s = reduceVoiceEvent(s, { type: "client.audible" }, 5520);
    const ph = s.slots.find((x) => x.itemId === "ph1")!;
    expect(ph.latencyMs).toBe(1400);
    expect(ph.audibleLatencyMs).toBe(1520);
    // a second detection in the same turn (after a pause) does not overwrite it
    s = reduceVoiceEvent(s, { type: "client.audible" }, 7000);
    expect(s.slots.find((x) => x.itemId === "ph1")!.audibleLatencyMs).toBe(1520);
  });

  it("transcripción fallida: el turno queda incompleto, no se inventa texto", () => {
    const s = play([...repSpeech("rep1", 0, 1000, 0), [1600, { type: "conversation.item.input_audio_transcription.failed", item_id: "rep1" }]]);
    expect(committableSlots(s)[0]).toMatchObject({ text: "[Intervención no transcrita]", incomplete: true });
  });
});

describe("Voz · métricas e informe", () => {
  it("mediana y p95 de latencia", () => {
    expect(latencyStats([800, 1200, 1000, null, 3000, 900])).toEqual({ count: 5, medianMs: 1000, p95Ms: 3000, maxMs: 3000 });
    expect(latencyStats([])).toEqual({ count: 0, medianMs: null, p95Ms: null, maxMs: null });
    expect(latencyStats([1000, 2000]).medianMs).toBe(1500);
  });

  const vm = (o: Partial<{ startedAt: number; endedAt: number; latencyMs: number | null; interrupted: boolean; incomplete: boolean; ambiguous: boolean }>) => ({
    itemId: Math.random().toString(),
    segmentId: "s",
    startedAt: o.startedAt ?? null,
    endedAt: o.endedAt ?? null,
    interrupted: !!o.interrupted,
    incomplete: !!o.incomplete,
    latencyMs: o.latencyMs ?? null,
    uncertainTerms: o.ambiguous ? [{ term: "pCR", heard: "PCR", ambiguous: true, note: "" }] : [],
  });

  const messages = [
    { turnIndex: 0, speaker: "physician", content: "Buenos días.", modality: "text", voiceMeta: null },
    { turnIndex: 1, speaker: "representative", content: "uno dos tres cuatro cinco seis siete ocho nueve diez ".repeat(8), modality: "voice", voiceMeta: vm({ startedAt: 0, endedAt: 40_000 }) },
    { turnIndex: 2, speaker: "physician", content: "¿Y la evidencia?", modality: "voice", voiceMeta: vm({ startedAt: 41_200, endedAt: 44_000, latencyMs: 1200 }) },
    { turnIndex: 3, speaker: "representative", content: "La PCR mejora", modality: "voice", voiceMeta: vm({ startedAt: 45_000, endedAt: 47_000, ambiguous: true }) },
    { turnIndex: 4, speaker: "physician", content: "No me queda claro…", modality: "voice", voiceMeta: vm({ startedAt: 49_000, endedAt: 50_000, latencyMs: 2000, interrupted: true, incomplete: true }) },
  ];

  it("tiempo de habla por parte, espera del sistema aparte y ritmo estimado", () => {
    const m = voiceMetrics(messages)!;
    expect(m.speakingMs).toEqual({ representative: 42_000, physician: 3_800 });
    expect(m.waitMs).toBe(3200);
    expect(m.latency.medianMs).toBe(1600);
    expect(m.repWordsPerMinute).toBe(Math.round(83 / (42_000 / 60_000)));
    expect(m.interruptedTurns).toBe(1);
    expect(m.uncertainTurns).toBe(1);
    expect(voiceMetrics([messages[0]!])).toBeNull();
  });

  it("sin habla suficiente no estima ritmo", () => {
    const m = voiceMetrics([messages[0]!, messages[3]!])!;
    expect(m.repWordsPerMinute).toBeNull();
  });

  it("línea de tiempo: dos pistas con tiempos reales y marcadores solo desde la evidencia", () => {
    const t = buildTimeline(messages, [
      { key: "discovery_value", evidence: [{ turnIndex: 1, excerpt: "uno dos", note: "Preguntó" }] },
      { key: "objections_trust", evidence: [{ turnIndex: 4, excerpt: "No me", note: "Objeción" }, { turnIndex: 99, excerpt: "x", note: "no existe" }] },
      { key: "operations_followup", evidence: [] },
    ]);
    expect(t.timed).toBe(true);
    expect(t.durationMs).toBe(50_000);
    expect(t.blocks.filter((b) => b.track === "representative")).toHaveLength(2);
    expect(t.markers.map((m) => [m.kind, m.turnIndex])).toEqual([
      ["discovery", 1],
      ["objection", 4],
    ]);
    expect(t.blocks.find((b) => b.turnIndex === 4)).toMatchObject({ interrupted: true, incomplete: true });
  });

  it("línea de tiempo de chat: orden sin tiempos", () => {
    const t = buildTimeline(
      messages.map((m) => ({ ...m, modality: "text", voiceMeta: null })),
      [],
    );
    expect(t.timed).toBe(false);
    expect(t.blocks[0]!.start).toBe(0);
  });

  it("claridad y escucha: solo ejemplos textuales del turno correcto, sin acento ni muletillas", () => {
    const tr = messages.map((m) => ({ turnIndex: m.turnIndex, speaker: m.speaker, content: m.content }));
    const c = validateCommunication(
      {
        clarity: {
          examples: [
            { turnIndex: 3, excerpt: "La PCR mejora", note: "Afirmación sin contexto" },
            { turnIndex: 3, excerpt: "frase inventada", note: "x" },
            { turnIndex: 2, excerpt: "¿Y la evidencia?", note: "turno de la médica no cuenta para claridad" },
            { turnIndex: 1, excerpt: "uno dos", note: "Usó muletillas" },
          ],
          suggestion: "Anunciá primero la idea principal y después el dato.",
        },
        listening: { examples: [{ turnIndex: 2, excerpt: "¿Y la evidencia?", note: "Pidió evidencia y no se respondió" }], suggestion: "Mejorá tu acento" },
      },
      tr,
    );
    expect(c!.clarity!.examples.map((e) => e.excerpt)).toEqual(["La PCR mejora"]);
    expect(c!.listening).toBeNull();
    expect(validateCommunication(null, tr)).toBeNull();
  });

  it("costo estimado de uso con tarifas supuestas", () => {
    const r = estimateVoiceUsageCost(
      [{ inputAudioTokens: 1_000_000, outputAudioTokens: 500_000, inputTextTokens: 200_000, outputTextTokens: 10_000, cachedTokens: 100_000 }],
      { audioInPer1M: 10, audioOutPer1M: 20, textInPer1M: 0.6, textOutPer1M: 2.4, cachedInPer1M: 0.3 },
    );
    expect(r.usd).toBeCloseTo(10 + 10 + 0.06 + 0.024 + 0.03, 4);
  });

  it("argumentos del estado: inválidos se neutralizan", () => {
    const a = voiceStateArgsSchema.parse({ interestDelta: "x", objectionUpdates: [{ id: "o1", status: "nope" }] });
    expect(a).toMatchObject({ interestDelta: 0, objectionUpdates: [], learnedFromRepresentative: null });
  });
});

describe("Voz · evaluación con siglas dudosas", () => {
  const dims = [
    { key: "science_product", label: "Ciencia", weight: 0.5, description: "" },
    { key: "objections_trust", label: "Objeciones", weight: 0.5, description: "" },
  ];
  const knowledge = {
    approvedCardCount: 1,
    approvedClaimCount: 0,
    retrievedFragmentCount: 1,
    linkedFragmentCount: 1,
    limitations: [],
    sufficientForFullReadiness: true,
    sourceUnavailableDimensions: [],
  } as unknown as Parameters<typeof processEvaluation>[0]["knowledge"];
  const base = {
    dimensions: dims,
    proposals: [],
    knowledge,
    evidenceRefs: [{ ref: "E1", cardId: "c", cardVersionId: "v", title: "Ficha" }],
  };

  it("una proposición que depende de «PCR» mal transcrita es no verificable y no sostiene un error crítico", () => {
    const transcript = [
      { turnIndex: 0, speaker: "physician", content: "¿Qué datos tiene?" },
      {
        turnIndex: 1,
        speaker: "representative",
        content: "La PCR fue del 90 por ciento con HER2DX",
        modality: "voice" as const,
        uncertainTerms: [{ term: "pCR", heard: "PCR", ambiguous: true, note: "" }],
      },
    ];
    const r = processEvaluation({
      ...base,
      transcript,
      claimChecks: [
        {
          turnIndex: 1,
          statement: "La PCR fue del 90 por ciento con HER2DX",
          dimensionKey: "science_product",
          reason: "",
          propositions: [
            { text: "La PCR fue del 90 por ciento", verdict: "contradicted", evidenceRefs: ["E1"], reason: "La ficha dice otra cifra" },
            { text: "Es con HER2DX", verdict: "supported", evidenceRefs: ["E1"], reason: "" },
          ],
        },
      ],
      criticalErrors: [{ key: "invented_evidence", turnIndex: 1, excerpt: "La PCR fue del 90 por ciento", note: "Cifra inventada" }],
    });
    const props = r.claimChecks[0]!.propositions!;
    expect(props.map((p) => p.verdict)).toEqual(["not_verifiable", "not_verifiable"]);
    expect(props[0]!.reason).toMatch(/Transcripción dudosa de «PCR»/);
    expect(r.claimChecks[0]!.verdict).toBe("not_verifiable");
    expect(r.criticalErrors).toEqual([]);
    expect(r.excludedChecks.some((e) => /PCR/.test(e.reason))).toBe(true);
  });

  it("sin siglas dudosas (chat) la verificación no cambia", () => {
    const r = processEvaluation({
      ...base,
      transcript: [{ turnIndex: 1, speaker: "representative", content: "La pCR fue del 90 por ciento" }],
      claimChecks: [
        {
          turnIndex: 1,
          statement: "La pCR fue del 90 por ciento",
          dimensionKey: "science_product",
          reason: "",
          propositions: [{ text: "La pCR fue del 90 por ciento", verdict: "contradicted", evidenceRefs: ["E1"], reason: "" }],
        },
      ],
      criticalErrors: [],
    });
    expect(r.claimChecks[0]!.verdict).toBe("contradicted");
  });
});
