/**
 * Browser voice controller with DOUBLES: microphone, RTCPeerConnection, data channel and network.
 * No provider is contacted.
 */
import { describe, expect, it } from "vitest";
import { type DataChannelLike, type PeerLike, VoiceConnection } from "@/components/roleplay/voice-connection";
import { voiceControls, voiceStatusLabel } from "@/components/roleplay/voice-controls";

class FakeTrack {
  enabled = true;
  stopped = false;
  stop() {
    this.stopped = true;
  }
}
class FakeStream {
  tracks = [new FakeTrack()];
  getAudioTracks() {
    return this.tracks;
  }
  getTracks() {
    return this.tracks;
  }
}
class FakeChannel implements DataChannelLike {
  readyState = "connecting";
  sent: Record<string, unknown>[] = [];
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.readyState = "closed";
  }
  open() {
    this.readyState = "open";
    this.onopen?.();
  }
  emit(ev: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(ev) });
  }
}
class FakePeer implements PeerLike {
  connectionState = "new";
  closed = false;
  channel = new FakeChannel();
  ontrack: PeerLike["ontrack"] = null;
  onconnectionstatechange: PeerLike["onconnectionstatechange"] = null;
  addTrack() {
    return {};
  }
  createDataChannel() {
    return this.channel;
  }
  async createOffer() {
    return { type: "offer", sdp: "v=0 offer" };
  }
  async setLocalDescription() {}
  async setRemoteDescription() {
    this.connectionState = "connected";
  }
  close() {
    this.closed = true;
  }
  drop() {
    this.connectionState = "failed";
    this.onconnectionstatechange?.();
  }
}

type Call = { url: string; body: Record<string, unknown> | string };

function harness(opts: { micDenied?: boolean; failTurnsOnce?: boolean; segmentError?: string; segmentStatus?: number; budgetExhaustedAfterDrop?: boolean; slowMic?: boolean } = {}) {
  let clock = 1_000;
  const calls: Call[] = [];
  const peers: FakePeer[] = [];
  const streams: FakeStream[] = [];
  const stored = new Map<string, number>(); // itemId → turn (server idempotency double)
  let failNext = !!opts.failTurnsOnce;
  const fetchDouble = (async (url: string, init?: { body?: string }) => {
    const body = init?.body ?? "";
    let parsed: Record<string, unknown> | string = body;
    try {
      parsed = JSON.parse(body);
    } catch {
      /* sdp */
    }
    calls.push({ url, body: parsed });
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    if (url.includes("/voice/segment")) {
      if (opts.segmentError) return json({ error: opts.segmentError }, opts.segmentStatus ?? 503);
      const segs = calls.filter((c) => c.url.includes("/voice/segment")).length;
      return json({ segmentId: `11111111-1111-4111-8111-11111111111${segs}`, answerSdp: "v=0 answer", maxSegmentMinutes: 15, opening: segs === 1 ? "Buenos días, soy la Dra. Ríos." : null });
    }
    if (url.includes("/voice/status")) return json({ live: false, budgetExhausted: !!opts.budgetExhaustedAfterDrop, message: opts.budgetExhaustedAfterDrop ? "Se alcanzó el tope de gasto de voz de esta práctica. Podés seguir por chat en la misma visita." : null });
    if (url.includes("/voice/turns")) {
      if (failNext) {
        failNext = false;
        throw new TypeError("network");
      }
      const b = parsed as { itemId: string };
      if (!stored.has(b.itemId)) stored.set(b.itemId, stored.size + 1);
      return json({ turnIndex: stored.get(b.itemId), duplicate: false });
    }
    return json({ ok: true });
  }) as unknown as typeof fetch;
  const conn = new VoiceConnection("sess-1", {
    getUserMedia: async () => {
      if (opts.slowMic) await new Promise((r) => setTimeout(r, 10));
      if (opts.micDenied) throw new DOMException("denied", "NotAllowedError");
      const s = new FakeStream();
      streams.push(s);
      return s as unknown as MediaStream;
    },
    createPeer: () => {
      const p = new FakePeer();
      peers.push(p);
      return p;
    },
    fetch: fetchDouble,
    now: () => clock,
    attachRemoteAudio: () => undefined,
    // Short waits run at once; the 15-minute segment limit never fires in a test.
    setTimeout: (fn, ms) => (ms >= 60_000 ? null : setTimeout(fn, 0)),
    clearTimeout: (h) => clearTimeout(h as never),
  });
  return {
    conn,
    calls,
    peers,
    streams,
    stored,
    tick: (ms: number) => (clock += ms),
    turnPosts: () => calls.filter((c) => c.url.endsWith("/voice/turns")).map((c) => c.body as { itemId: string; speaker: string; content: string; incomplete: boolean; interrupted: boolean; latencyMs: number | null }),
    posts: (kind: string) => calls.filter((c) => c.url.endsWith(`/voice/${kind}`)).map((c) => c.body as Record<string, unknown>),
  };
}

const settle = () => new Promise((r) => setTimeout(r, 5));

async function connect(h: ReturnType<typeof harness>) {
  await h.conn.start();
  h.peers[0]!.channel.open();
  await settle();
}

function say(h: ReturnType<typeof harness>, id: string, text: string) {
  const ch = h.peers.at(-1)!.channel;
  ch.emit({ type: "input_audio_buffer.speech_started", item_id: id, audio_start_ms: 0 });
  h.tick(1500);
  ch.emit({ type: "input_audio_buffer.speech_stopped", item_id: id, audio_end_ms: 1000 });
  ch.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: id, transcript: text });
}
function answer(h: ReturnType<typeof harness>, item: string, resp: string, text: string, opts: { cleared?: boolean; tool?: string } = {}) {
  const ch = h.peers.at(-1)!.channel;
  ch.emit({ type: "response.created", response: { id: resp } });
  ch.emit({ type: "response.output_item.added", response_id: resp, item: { id: item, type: "message", role: "assistant" } });
  h.tick(700);
  ch.emit({ type: "output_audio_buffer.started", response_id: resp });
  ch.emit({ type: "response.output_audio_transcript.done", item_id: item, response_id: resp, transcript: text });
  if (opts.tool) ch.emit({ type: "response.function_call_arguments.done", call_id: opts.tool, name: "registrar_estado", arguments: '{"interestDelta":0.1,"trustDelta":0,"comprehensionDelta":0,"nextStepDelta":0,"objectionUpdates":[]}', response_id: resp });
  ch.emit({ type: "response.done", response: { id: resp, status: opts.cleared ? "cancelled" : "completed", usage: { input_tokens: 10, output_tokens: 5 } } });
  h.tick(2000);
  ch.emit({ type: opts.cleared ? "output_audio_buffer.cleared" : "output_audio_buffer.stopped", response_id: resp });
}

describe("Voz · controlador del navegador (dobles)", () => {
  it("micrófono denegado: no abre segmento ni conexión y ofrece seguir por chat", async () => {
    const h = harness({ micDenied: true });
    await h.conn.start();
    const s = h.conn.getSnapshot();
    expect(s.status).toBe("mic_denied");
    expect(s.error).toMatch(/micrófono/);
    expect(h.calls.some((c) => c.url.endsWith("/voice/segment"))).toBe(false);
    expect(h.peers).toHaveLength(0);
    expect((h.posts("events")[0]!.events as { type: string }[])[0]!.type).toBe("mic_denied");
  });

  it("voz no habilitada en el entorno: error recuperable y micrófono liberado", async () => {
    const h = harness({ segmentError: "La práctica por voz no está habilitada en este entorno." });
    await h.conn.start();
    expect(h.conn.getSnapshot().status).toBe("error");
    expect(h.streams[0]!.tracks[0]!.stopped).toBe(true);
    expect(h.conn.holdsMicrophone).toBe(false);
  });

  it("visita normal: la oferta SDP va a NUESTRO servidor (sin credencial en el navegador), apertura hablada, turnos en orden, estado y fin liberan el micrófono", async () => {
    const h = harness();
    await connect(h);
    expect(h.posts("segment")[0]).toEqual({ sdp: "v=0 offer" });
    expect(h.calls.some((c) => c.url.includes("openai.com"))).toBe(false);
    // the opening is spoken as a replay (never stored again)
    expect(h.peers[0]!.channel.sent[0]).toMatchObject({ type: "response.create", response: { metadata: { kind: "replay" } } });
    expect(h.conn.getSnapshot().status).toBe("live");

    say(h, "rep1", "Doctora, HER2DX estima la pCR.");
    answer(h, "ph1", "r1", "¿Con qué estudio?", { tool: "call1" });
    await settle();
    say(h, "rep2", "Con el estudio de validación.");
    answer(h, "ph2", "r2", "Entiendo.");
    await settle();

    expect(h.turnPosts().map((t) => [t.itemId, t.speaker])).toEqual([
      ["rep1", "representative"],
      ["ph1", "physician"],
      ["rep2", "representative"],
      ["ph2", "physician"],
    ]);
    expect(h.turnPosts()[1]!.latencyMs).toBe(1200); // 500 ms VAD tail + 700 ms to audio
    // tool call answered to the provider (no new response) and applied on our server once
    expect(h.peers[0]!.channel.sent.some((e) => (e.item as { type?: string })?.type === "function_call_output")).toBe(true);
    expect(h.peers[0]!.channel.sent.filter((e) => e.type === "response.create")).toHaveLength(1);
    expect(h.posts("state")).toEqual([expect.objectContaining({ callId: "call1", physicianItemId: "ph1" })]);
    expect(h.posts("events").flatMap((e) => e.events as { type: string }[]).filter((e) => e.type === "usage")).toHaveLength(2);

    await h.conn.drainAndClose("finish");
    expect(h.conn.getSnapshot().status).toBe("closed");
    expect(h.streams[0]!.tracks[0]!.stopped).toBe(true);
    expect(h.peers[0]!.closed).toBe(true);
    expect(h.posts("events").flatMap((e) => e.events as { type: string }[]).some((e) => e.type === "finish_requested")).toBe(true);
  });

  it("interrupción: el turno de la médica se guarda marcado como interrumpido e incompleto", async () => {
    const h = harness();
    await connect(h);
    say(h, "rep1", "¿Qué le preocupa?");
    answer(h, "ph1", "r1", "Me preocupa que no aporte más que IHC e ISH porque…", { cleared: true });
    h.peers[0]!.channel.emit({ type: "conversation.item.truncated", item_id: "ph1", audio_end_ms: 1800 });
    say(h, "rep2", "Perdón, justo sobre eso…");
    await settle();
    const ph = h.turnPosts().find((t) => t.itemId === "ph1")!;
    expect(ph).toMatchObject({ interrupted: true, incomplete: true });
    expect(h.posts("events").flatMap((e) => e.events as { type: string }[]).some((e) => e.type === "interruption")).toBe(true);
  });

  it("caída de conexión: guarda lo confirmado, libera el micrófono y permite reconectar o seguir por chat", async () => {
    const h = harness();
    await connect(h);
    say(h, "rep1", "Le comento sobre HER2DX");
    answer(h, "ph1", "r1", "Adelante.");
    // a turn in progress when the network drops
    const ch = h.peers[0]!.channel;
    ch.emit({ type: "input_audio_buffer.speech_started", item_id: "rep2", audio_start_ms: 9000 });
    ch.emit({ type: "conversation.item.input_audio_transcription.delta", item_id: "rep2", delta: "y además la pCR" });
    h.peers[0]!.drop();
    await settle();
    await settle();
    const s = h.conn.getSnapshot();
    expect(s.status).toBe("lost");
    expect(h.conn.holdsMicrophone).toBe(false);
    expect(h.turnPosts().map((t) => [t.itemId, t.incomplete])).toEqual([
      ["rep1", false],
      ["ph1", false],
      ["rep2", true],
    ]);
    expect(h.posts("events").flatMap((e) => e.events as { type: string }[]).map((e) => e.type)).toEqual(
      expect.arrayContaining(["connection_lost", "segment_closed"]),
    );

    // reconnect: a new segment and peer; already stored turns are not re-sent
    await h.conn.start();
    h.peers[1]!.channel.open();
    await settle();
    expect(h.conn.getSnapshot().status).toBe("live");
    expect(h.peers).toHaveLength(2);
    say(h, "rep3", "Sigo");
    await settle();
    expect(h.turnPosts().filter((t) => t.itemId === "rep1")).toHaveLength(1);
  });

  it("continuar por chat: espera la transcripción en curso, la guarda y cierra todo", async () => {
    const h = harness();
    await connect(h);
    const ch = h.peers[0]!.channel;
    ch.emit({ type: "input_audio_buffer.speech_started", item_id: "rep1", audio_start_ms: 0 });
    ch.emit({ type: "input_audio_buffer.speech_stopped", item_id: "rep1", audio_end_ms: 900 });
    const closing = h.conn.drainAndClose("chat", 1000);
    ch.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "rep1", transcript: "Prefiero escribirle." });
    await closing;
    expect(h.turnPosts().map((t) => t.content)).toEqual(["Prefiero escribirle."]);
    expect(h.conn.getSnapshot().status).toBe("closed");
    expect(h.streams[0]!.tracks[0]!.stopped).toBe(true);
    expect(h.posts("events").flatMap((e) => e.events as { type: string }[]).some((e) => e.type === "switched_to_chat")).toBe(true);
  });

  it("red intermitente al guardar un turno: reintenta con la misma clave sin duplicar ni reordenar", async () => {
    const h = harness({ failTurnsOnce: true });
    await connect(h);
    say(h, "rep1", "Hola");
    answer(h, "ph1", "r1", "Hola.");
    await new Promise((r) => setTimeout(r, 30));
    const posts = h.turnPosts().map((t) => t.itemId);
    expect(posts[0]).toBe("rep1");
    expect(posts.filter((x) => x === "rep1").length).toBe(2); // one failed attempt + retry
    expect([...h.stored.keys()]).toEqual(["rep1", "ph1"]);
  });

  it("tope de voz alcanzado en la reconexión: no se abre llamada y se ofrece seguir por chat", async () => {
    const h = harness({ segmentError: "Se alcanzó el tope de gasto de voz de esta práctica. Podés seguir por chat en la misma visita.", segmentStatus: 409 });
    await h.conn.start();
    const s = h.conn.getSnapshot();
    expect(s.status).toBe("budget_exhausted");
    expect(s.error).toMatch(/seguir por chat/);
    expect(h.conn.holdsMicrophone).toBe(false);
    expect(h.peers[0]!.closed).toBe(true);
    await h.conn.start(); // no retry once exhausted
    expect(h.posts("segment")).toHaveLength(1);
  });

  it("el servidor corta la llamada por tope durante la visita: se guarda lo dicho y no se ofrece reconectar", async () => {
    const h = harness({ budgetExhaustedAfterDrop: true });
    await connect(h);
    say(h, "rep1", "Le comento sobre HER2DX");
    answer(h, "ph1", "r1", "Adelante.");
    await settle();
    h.peers[0]!.drop(); // server hang-up arrives as a closed peer
    await settle();
    await settle();
    const s = h.conn.getSnapshot();
    expect(s.status).toBe("budget_exhausted");
    expect(h.turnPosts().map((t) => t.itemId)).toEqual(["rep1", "ph1"]);
    expect(h.conn.holdsMicrophone).toBe(false);
  });

  it("silenciar deshabilita la pista del micrófono", async () => {
    const h = harness();
    await connect(h);
    h.conn.setMuted(true);
    expect(h.streams[0]!.tracks[0]!.enabled).toBe(false);
    expect(h.conn.getSnapshot().muted).toBe(true);
    h.conn.setMuted(false);
    expect(h.streams[0]!.tracks[0]!.enabled).toBe(true);
  });

  it("un cierre durante el permiso del micrófono no deja la conexión abierta", async () => {
    const h = harness();
    const starting = h.conn.start();
    await h.conn.close("unmount");
    await starting;
    await settle();
    expect(h.peers).toHaveLength(0);
    expect(h.streams.every((s) => s.tracks.every((t) => t.stopped))).toBe(true);
  });
});

describe("Voz · «Practicar por voz» (dobles): un clic, doble clic y errores", () => {
  it("un clic muestra «Conectando…» desde el primer instante hasta que la llamada está viva", async () => {
    const h = harness({ slowMic: true });
    const seen: string[] = [];
    h.conn.subscribe(() => seen.push(voiceStatusLabel(h.conn.getSnapshot(), "Dra. Ríos").text));
    expect(voiceStatusLabel(h.conn.getSnapshot(), "Dra. Ríos").text).toBe("Conectando…"); // panel recién montado
    const p = h.conn.start();
    expect(voiceStatusLabel(h.conn.getSnapshot(), "Dra. Ríos").text).toMatch(/^Conectando…/);
    await p;
    h.peers[0]!.channel.open();
    await settle();
    expect(seen.filter((t) => t.startsWith("Conectando…")).length).toBeGreaterThan(0);
    expect(h.conn.getSnapshot().status).toBe("live");
  });

  it("dos clics seguidos crean un solo intento (un permiso, una conexión, una llamada en el servidor)", async () => {
    const h = harness({ slowMic: true });
    await Promise.all([h.conn.start(), h.conn.start()]);
    expect(h.streams).toHaveLength(1);
    expect(h.peers).toHaveLength(1);
    expect(h.posts("segment")).toHaveLength(1);
  });

  it("si el servidor bloquea la voz, se muestra su motivo y «Continuar por chat» queda como acción principal de la misma sesión", async () => {
    const h = harness({ segmentError: "La práctica por voz no está habilitada en este entorno. Podés seguir por chat.", segmentStatus: 503 });
    await h.conn.start();
    const c = voiceControls(h.conn.getSnapshot());
    expect(h.conn.getSnapshot().status).toBe("error");
    expect(c).toMatchObject({ failed: true, showToChat: true, toChatPrimary: true, showReconnect: true });
    expect(c.reason).toMatch(/no está habilitada/);
    // Continuing by chat closes nothing else and stays on the same visit (no new session requested).
    await h.conn.drainAndClose("chat");
    expect(h.calls.every((x) => x.url.startsWith("/api/roleplay/sessions/sess-1/"))).toBe(true);
  });

  it("micrófono denegado y tope agotado también ofrecen «Continuar por chat»; en vivo, silenciar", async () => {
    const denied = harness({ micDenied: true });
    await denied.conn.start();
    expect(voiceControls(denied.conn.getSnapshot())).toMatchObject({ toChatPrimary: true, showReconnect: false });
    const live = harness();
    await connect(live);
    expect(voiceControls(live.conn.getSnapshot())).toMatchObject({ showMute: true, toChatPrimary: false, failed: false });
  });
});

describe("Voz · estabilidad (dobles): respuesta muda, reproducción y diagnóstico", () => {
  it("si la médica solo llamó a la herramienta, se pide UNA vez la respuesta hablada (sin herramienta)", async () => {
    const h = harness();
    await connect(h);
    say(h, "rep1", "Mamala.");
    const ch = h.peers[0]!.channel;
    ch.emit({ type: "response.created", response: { id: "r9" } });
    ch.emit({ type: "response.function_call_arguments.done", call_id: "c9", name: "registrar_estado", arguments: "{}", response_id: "r9" });
    const done = { type: "response.done", response: { id: "r9", status: "completed", output: [{ type: "function_call" }], usage: { output_tokens: 166, output_token_details: { audio_tokens: 0 } } } };
    ch.emit(done);
    ch.emit(done); // duplicated event
    await settle();
    const creates = ch.sent.filter((e) => e.type === "response.create");
    expect(creates).toHaveLength(2); // the spoken opening + ONE follow-up
    expect(creates[1]).toEqual({ type: "response.create", response: { tool_choice: "none" } });
    // The tool output was answered before asking for speech.
    const idxOut = ch.sent.findIndex((e) => (e.item as { type?: string })?.type === "function_call_output");
    expect(idxOut).toBeGreaterThan(-1);
    expect(idxOut).toBeLessThan(ch.sent.indexOf(creates[1]!));
  });

  it("voz enviada pero inaudible en el dispositivo: aviso visible; se limpia al oírse", async () => {
    const h = harness();
    await connect(h);
    const ch = h.peers[0]!.channel;
    ch.emit({ type: "response.output_item.added", response_id: "r1", item: { id: "p1", type: "message", role: "assistant" } });
    ch.emit({ type: "output_audio_buffer.started", response_id: "r1" });
    await settle(); // the watchdog fires (test timers run at once)
    expect(h.conn.getSnapshot().playbackWarning).toBe(true);
    h.conn.handleEvent({ type: "client.audible" });
    expect(h.conn.getSnapshot().playbackWarning).toBe(false);
  });

  it("el diagnóstico guarda tipos de evento, ids y longitudes — nunca audio ni el texto dicho", async () => {
    const h = harness();
    await connect(h);
    say(h, "rep1", "Doctora, HER2DX estima la pCR.");
    answer(h, "ph1", "r1", "¿Con qué evidencia?");
    await h.conn.drainAndClose("chat");
    const diag = h.posts("events").flatMap((p) => p.events as { type: string; payload: { entries?: Record<string, unknown>[] } }[]).filter((e) => e.type === "diag");
    const entries = diag.flatMap((d) => d.payload.entries ?? []);
    const kinds = entries.map((e) => e.k);
    expect(kinds).toEqual(expect.arrayContaining(["input_audio_buffer.speech_started", "conversation.item.input_audio_transcription.completed", "output_audio_buffer.started", "closed"]));
    const completed = entries.find((e) => e.k === "conversation.item.input_audio_transcription.completed")!;
    expect(completed).toMatchObject({ item: "rep1", words: 5 });
    expect(JSON.stringify(entries)).not.toContain("HER2DX estima");
  });
});

describe("Voz · continuación de un turno que solo anunció (dobles)", () => {
  it("«Claro, lo repito…» → nudge de sistema + UNA respuesta, sin reemplazar las instrucciones de la médica", async () => {
    const h = harness();
    await connect(h);
    say(h, "rep1", "¿Me lo repite con palabras más simples?");
    answer(h, "ph1", "r1", "Claro, lo repito de forma más sencilla, solo como una idea general.");
    const ch = h.peers[0]!.channel;
    // duplicated done does not trigger a second continuation
    ch.emit({ type: "response.done", response: { id: "r1", status: "completed", usage: { input_tokens: 1, output_tokens: 1 } } });
    await settle();
    const sys = ch.sent.filter((e) => e.type === "conversation.item.create" && (e.item as { role?: string }).role === "system");
    expect(sys).toHaveLength(1);
    expect(JSON.stringify(sys[0])).toMatch(/hacé ahora lo que acabás de anunciar/);
    const creates = ch.sent.filter((e) => e.type === "response.create");
    expect(creates.at(-1)).toEqual({ type: "response.create", response: { tool_choice: "none" } });
    expect(creates).toHaveLength(2); // spoken opening + one continuation
  });

  it("un turno con contenido real no dispara continuación", async () => {
    const h = harness();
    await connect(h);
    say(h, "rep1", "¿Qué le preocupa?");
    answer(h, "ph1", "r1", "Me preocupa que el equipo malinterprete el informe. ¿Tiene un ejemplo aprobado?");
    await settle();
    expect(h.peers[0]!.channel.sent.filter((e) => e.type === "response.create")).toHaveLength(1);
  });
});
