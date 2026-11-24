/**
 * Voice-visit diagnosis (pure): correlates the server timeline (sideband = provider truth) with the
 * browser timeline (WebRTC, playback) and the stored turns, and classifies every cut:
 *  - silent_tool_response  the model answered only with the state tool: nothing was said;
 *  - false_barge_in        a response was cancelled by a "speech" that carried no real words;
 *  - echo_suspect          the "speech" that cut it repeats the physician's own words (speakers);
 *  - real_interruption     cancelled by the representative actually speaking;
 *  - premature_turn_end    a pause closed the representative's turn and they went on speaking;
 *  - playback_not_audible  voice was sent but never became audible on the device;
 *  - connection_drop       WebRTC / data channel closed without the user choosing it;
 *  - closed_by_user        the physician was cut by «Continuar por chat» / «Finalizar visita».
 * No audio is involved: only event kinds, ids, timings and final transcripts.
 */

import { isAnnouncementOnly } from "./instructions";

/** Realtime output audio ≈ 20 tokens per second (measured live: 88 tokens ↔ 4.39 s played). */
export const AUDIO_MS_PER_TOKEN = 50;

export type DiagEntry = { t: number; k: string; [x: string]: unknown };
export type Finding = {
  kind:
    | "silent_tool_response"
    | "false_barge_in"
    | "echo_suspect"
    | "real_interruption"
    | "premature_turn_end"
    | "playback_not_audible"
    | "connection_drop"
    | "closed_by_user"
    | "turn_closed_after_pause"
    | "announcement_only"
    | "audio_incomplete";
  at: number;
  item?: string;
  resp?: string;
  turnIndex: number | null;
  detail: string;
};

const words = (t: string) =>
  t
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .match(/[a-z0-9]+/g) ?? [];

/** Share of the candidate's words that also appear in the reference (echo heuristic). */
export function wordOverlap(candidate: string, reference: string): number {
  const c = words(candidate).filter((w) => w.length > 2);
  if (!c.length) return 0;
  const ref = new Set(words(reference));
  return c.filter((w) => ref.has(w)).length / c.length;
}

export function diagnoseVoice(input: {
  server: DiagEntry[];
  client: DiagEntry[];
  stored: { turnIndex: number; voiceMeta?: { itemId?: string } | null }[];
  /** Max gap (ms) between two speech segments to count as ONE turn split by a pause. */
  pauseGapMs?: number;
}): Finding[] {
  const server = [...input.server].sort((a, b) => a.t - b.t);
  const turnOf = new Map(input.stored.filter((m) => m.voiceMeta?.itemId).map((m) => [m.voiceMeta!.itemId!, m.turnIndex]));
  const finalText = new Map<string, string>();
  const failed = new Set<string>();
  const physicianText = new Map<string, string>();
  for (const e of server) {
    if (e.k === "conversation.item.input_audio_transcription.completed" && typeof e.item === "string") finalText.set(e.item, String(e.text ?? ""));
    if (e.k === "conversation.item.input_audio_transcription.failed" && typeof e.item === "string") failed.add(e.item);
    if (e.k === "response.output_audio_transcript.done" && typeof e.resp === "string") physicianText.set(e.resp, String(e.text ?? ""));
  }
  const out: Finding[] = [];
  const gap = input.pauseGapMs ?? 900;

  for (let i = 0; i < server.length; i++) {
    const e = server[i]!;
    if (e.k === "response.done") {
      const outputs = String(e.outputs ?? "");
      if (e.status === "completed" && outputs.includes("function_call") && (!outputs.includes("message") || e.audioOut === 0)) {
        out.push({ kind: "silent_tool_response", at: e.t, resp: e.resp as string, turnIndex: null, detail: "La respuesta solo llamó a la herramienta de estado: no hubo voz." });
      }
      if (e.status === "cancelled") {
        // The speech that triggered it: last speech_started before the cancellation.
        const trigger = [...server.slice(0, i)].reverse().find((x) => x.k === "input_audio_buffer.speech_started");
        const item = trigger?.item as string | undefined;
        const text = item ? (finalText.get(item) ?? "") : "";
        const said = words(text).length;
        const echo = item && wordOverlap(text, physicianText.get(e.resp as string) ?? "") >= 0.5;
        const kind = echo ? "echo_suspect" : said <= 2 || (item && failed.has(item)) ? "false_barge_in" : "real_interruption";
        out.push({
          kind,
          at: e.t,
          item,
          resp: e.resp as string,
          turnIndex: item ? (turnOf.get(item) ?? null) : null,
          detail:
            kind === "echo_suspect"
              ? `Lo que cortó a la médica repite sus propias palabras («${text}»): eco del parlante.`
              : kind === "false_barge_in"
                ? `Respuesta cancelada por una detección de voz sin palabras reales («${text || "sin texto"}»).`
                : `Interrupción real del representante («${text.slice(0, 80)}»).`,
        });
      }
    }
    if (e.k === "input_audio_buffer.speech_stopped") {
      const next = server.slice(i + 1).find((x) => x.k === "input_audio_buffer.speech_started" || x.k === "output_audio_buffer.started");
      if (next?.k === "input_audio_buffer.speech_started" && next.t - e.t <= gap) {
        out.push({
          kind: "premature_turn_end",
          at: e.t,
          item: e.item as string,
          turnIndex: turnOf.get(e.item as string) ?? null,
          detail: `Una pausa de ${next.t - e.t} ms cerró el turno y el representante siguió hablando.`,
        });
      }
    }
  }
  // Turn closed after a pause: how long the detector waited after the last sound.
  for (const e of server.filter((x) => x.k === "input_audio_buffer.speech_stopped" && typeof x.audioEndMs === "number")) {
    const start = server.find((x) => x.k === "input_audio_buffer.speech_started" && x.item === e.item && typeof x.audioStartMs === "number");
    if (!start) continue;
    const offset = start.t - (start.audioStartMs as number);
    const waited = e.t - ((e.audioEndMs as number) + offset);
    const text = finalText.get(e.item as string) ?? "";
    const incomplete = /[,…]\s*$|\b(entonces|y|pero|porque|que|o sea|bueno|este)\W*$/i.test(text.trim());
    if (waited >= 2500 && incomplete) {
      out.push({
        kind: "turn_closed_after_pause",
        at: e.t,
        item: e.item as string,
        turnIndex: turnOf.get(e.item as string) ?? null,
        detail: `Tras «${text.trim()}» (frase incompleta) la detección esperó ${(waited / 1000).toFixed(1)} s de silencio y cerró el turno: no se perdieron palabras.`,
      });
    }
  }
  // Was each response's audio played in full? And did a response only announce what she'd do?
  for (const done of server.filter((x) => x.k === "response.done" && typeof x.audioOut === "number" && (x.audioOut as number) > 0)) {
    const resp = done.resp as string;
    const started = server.find((x) => x.k === "output_audio_buffer.started" && x.resp === resp);
    const stopped = server.find((x) => x.k === "output_audio_buffer.stopped" && x.resp === resp);
    const cleared = server.find((x) => x.k === "output_audio_buffer.cleared" && x.resp === resp);
    const expected = (done.audioOut as number) * AUDIO_MS_PER_TOKEN;
    const played = started && (stopped ?? cleared) ? (stopped ?? cleared)!.t - started.t : null;
    const complete = !!stopped && !cleared && played != null && played >= expected * 0.85;
    if (!cleared && played != null && !complete) {
      out.push({ kind: "audio_incomplete", at: (stopped ?? done).t, resp, turnIndex: null, detail: `Se generaron ~${expected} ms de audio pero sonaron ${played} ms sin interrupción.` });
    }
    const text = physicianText.get(resp) ?? "";
    if (done.status === "completed" && text && isAnnouncementOnly(text)) {
      out.push({
        kind: "announcement_only",
        at: done.t,
        resp,
        turnIndex: null,
        detail: `El modelo solo generó «${text}»${complete ? ` y se oyó completo (${played} de ~${expected} ms)` : ""}: anunció y no lo hizo.`,
      });
    }
  }
  for (const c of input.client) {
    if (c.k === "playback_not_audible") out.push({ kind: "playback_not_audible", at: c.t, turnIndex: null, detail: "Se recibía voz pero no sonaba en el dispositivo." });
  }
  const closed = input.client.find((c) => c.k === "closed");
  const userClose = closed && ["chat", "finish"].includes(String(closed.reason));
  const drop = input.client.find((c) => (c.k === "pc" && (c.state === "failed" || c.state === "disconnected")) || (c.k === "dc" && c.state === "closed"));
  if (drop && !(userClose && closed!.t <= drop.t + 50)) {
    out.push({ kind: "connection_drop", at: drop.t, turnIndex: null, detail: `Se cortó la conexión (${drop.k} ${String(drop.state)}) sin que el usuario cerrara la llamada.` });
  }
  if (userClose) out.push({ kind: "closed_by_user", at: closed!.t, turnIndex: null, detail: `La llamada se cerró con «${closed!.reason === "chat" ? "Continuar por chat" : "Finalizar visita"}».` });
  return out.sort((a, b) => a.at - b.at);
}
