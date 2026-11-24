/**
 * Voice-visit report metrics (pure, unit-testable): latency stats, speaking time per party,
 * estimated pace, timeline with evidence markers and validated clarity/listening coaching.
 * Nothing here scores accent, energy or filler words.
 */

import type { VoiceTurnMeta } from "@/db/schema/roleplay";

export type ReportMessage = {
  turnIndex: number;
  speaker: string;
  content: string;
  modality: string;
  voiceMeta?: VoiceTurnMeta | null;
};

/** Nearest-rank percentile on sorted values. */
function percentile(sorted: number[], p: number): number {
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1]!;
}

export function latencyStats(values: (number | null | undefined)[]): { count: number; medianMs: number | null; p95Ms: number | null; maxMs: number | null } {
  const v = values.filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  if (!v.length) return { count: 0, medianMs: null, p95Ms: null, maxMs: null };
  const mid = v.length % 2 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2;
  return { count: v.length, medianMs: Math.round(mid), p95Ms: percentile(v, 95), maxMs: v.at(-1)! };
}

const words = (t: string) => (t.match(/[\p{L}\p{N}]+/gu) ?? []).length;

/** Minimum representative speaking time before a pace estimate is shown. */
export const PACE_MIN_SPEAKING_MS = 30_000;

export type VoiceMetrics = {
  voiceTurns: number;
  speakingMs: { representative: number; physician: number };
  /** System wait (end of rep speech → physician audio), kept separate from speaking time. */
  waitMs: number;
  latency: ReturnType<typeof latencyStats>;
  /** Words per minute of the representative, or null when the data does not allow it. */
  repWordsPerMinute: number | null;
  paceNote: string | null;
  interruptedTurns: number;
  incompleteTurns: number;
  uncertainTurns: number;
};

export function voiceMetrics(messages: ReportMessage[]): VoiceMetrics | null {
  const voice = messages.filter((m) => m.modality === "voice" && m.voiceMeta);
  if (!voice.length) return null;
  const dur = (m: ReportMessage) => {
    const v = m.voiceMeta!;
    return v.startedAt != null && v.endedAt != null && v.endedAt > v.startedAt ? v.endedAt - v.startedAt : 0;
  };
  const rep = voice.filter((m) => m.speaker === "representative");
  const phys = voice.filter((m) => m.speaker === "physician");
  const repMs = rep.reduce((a, m) => a + dur(m), 0);
  const repWordsTimed = rep.filter((m) => dur(m) > 0 && !m.voiceMeta!.incomplete).reduce((a, m) => a + words(m.content), 0);
  const repMsComplete = rep.filter((m) => dur(m) > 0 && !m.voiceMeta!.incomplete).reduce((a, m) => a + dur(m), 0);
  // Prefer the device-measured "first audible audio"; fall back to the provider's audio start.
  const latencies = phys.map((m) => m.voiceMeta!.audibleLatencyMs ?? m.voiceMeta!.latencyMs);
  let wpm: number | null = null;
  let paceNote: string | null = null;
  if (repMsComplete >= PACE_MIN_SPEAKING_MS && repWordsTimed > 0) {
    wpm = Math.round(repWordsTimed / (repMsComplete / 60_000));
    paceNote = "Estimado con la duración de tus intervenciones completas (incluye pausas breves dentro de cada intervención).";
  } else {
    paceNote = "No hay suficiente tiempo de habla medido para estimar el ritmo.";
  }
  return {
    voiceTurns: voice.length,
    speakingMs: { representative: repMs, physician: phys.reduce((a, m) => a + dur(m), 0) },
    waitMs: latencies.reduce<number>((a, l) => a + (typeof l === "number" ? l : 0), 0),
    latency: latencyStats(latencies),
    repWordsPerMinute: wpm,
    paceNote,
    interruptedTurns: voice.filter((m) => m.voiceMeta!.interrupted).length,
    incompleteTurns: voice.filter((m) => m.voiceMeta!.incomplete).length,
    uncertainTurns: voice.filter((m) => (m.voiceMeta!.uncertainTerms ?? []).some((t) => t.ambiguous)).length,
  };
}

/* ── Timeline ─────────────────────────────────────────────────────────────── */

export type MarkerKind = "discovery" | "product" | "objection" | "followup";

export const MARKER_LABEL: Record<MarkerKind, string> = {
  discovery: "Descubrimiento",
  product: "Explicación del producto",
  objection: "Objeción",
  followup: "Seguimiento",
};

const DIMENSION_MARKER: Record<string, MarkerKind> = {
  discovery_value: "discovery",
  science_product: "product",
  patient_selection: "product",
  evidence_limitations: "product",
  objections_trust: "objection",
  operations_followup: "followup",
};

export type TimelineBlock = {
  turnIndex: number;
  track: "representative" | "physician";
  /** Fractions of the visit (0–1). */
  start: number;
  end: number;
  modality: string;
  interrupted: boolean;
  incomplete: boolean;
};

export type TimelineMarker = { kind: MarkerKind; label: string; turnIndex: number; at: number; note: string };

export type Timeline = { timed: boolean; durationMs: number | null; blocks: TimelineBlock[]; markers: TimelineMarker[] };

/**
 * Two tracks (Representante / Médica). Uses real voice timestamps when every spoken turn has them;
 * otherwise turns are laid out in order with equal widths. Markers come ONLY from evaluation
 * evidence (turns cited by the criteria), never from guesses.
 */
export function buildTimeline(
  messages: ReportMessage[],
  dimensions: { key: string; evidence: { turnIndex: number; excerpt: string; note: string }[] }[],
): Timeline {
  const turns = messages.filter((m) => m.speaker === "representative" || m.speaker === "physician");
  if (!turns.length) return { timed: false, durationMs: null, blocks: [], markers: [] };
  const voiced = turns.filter((m) => m.voiceMeta?.startedAt != null && m.voiceMeta?.endedAt != null);
  const timed = voiced.length >= 2 && voiced.length >= turns.length - 1; // the text opening may lack times
  const pos = new Map<number, { start: number; end: number }>();
  let durationMs: number | null = null;
  if (timed) {
    const t0 = Math.min(...voiced.map((m) => m.voiceMeta!.startedAt!));
    const t1 = Math.max(...voiced.map((m) => m.voiceMeta!.endedAt!));
    durationMs = Math.max(1, t1 - t0);
    for (const m of turns) {
      const v = m.voiceMeta;
      if (v?.startedAt != null && v.endedAt != null) {
        pos.set(m.turnIndex, { start: (v.startedAt - t0) / durationMs, end: Math.max((v.startedAt - t0) / durationMs + 0.004, (v.endedAt - t0) / durationMs) });
      } else {
        pos.set(m.turnIndex, { start: 0, end: 0.01 });
      }
    }
  } else {
    turns.forEach((m, i) => pos.set(m.turnIndex, { start: i / turns.length, end: (i + 0.92) / turns.length }));
  }
  const blocks: TimelineBlock[] = turns.map((m) => ({
    turnIndex: m.turnIndex,
    track: m.speaker as "representative" | "physician",
    start: pos.get(m.turnIndex)!.start,
    end: Math.min(1, pos.get(m.turnIndex)!.end),
    modality: m.modality,
    interrupted: !!m.voiceMeta?.interrupted,
    incomplete: !!m.voiceMeta?.incomplete,
  }));
  const seen = new Set<string>();
  const markers: TimelineMarker[] = [];
  for (const d of dimensions) {
    const kind = DIMENSION_MARKER[d.key];
    if (!kind) continue;
    for (const e of d.evidence ?? []) {
      const p = pos.get(e.turnIndex);
      if (!p || seen.has(`${kind}:${e.turnIndex}`)) continue;
      seen.add(`${kind}:${e.turnIndex}`);
      markers.push({ kind, label: MARKER_LABEL[kind], turnIndex: e.turnIndex, at: (p.start + p.end) / 2, note: e.note || e.excerpt });
    }
  }
  markers.sort((a, b) => a.at - b.at);
  return { timed, durationMs, blocks, markers };
}

/* ── Clarity & listening ──────────────────────────────────────────────────── */

export type CommunicationExample = { turnIndex: number; excerpt: string; note: string };
export type CommunicationArea = { examples: CommunicationExample[]; suggestion: string };
export type CommunicationCoaching = { clarity: CommunicationArea | null; listening: CommunicationArea | null };

/** Words that would turn coaching into scoring of delivery — not evaluated by design. */
const OUT_OF_SCOPE = /\b(acento|energ[ií]a|muletilla|muletillas|tono de voz|entusiasmo)\b/i;

/**
 * Keeps only examples that quote the transcript verbatim on a turn of the expected speaker
 * (clarity → representative; listening → representative or the physician line it responded to),
 * and drops anything about accent, energy or filler words.
 */
export function validateCommunication(
  raw: { clarity?: { examples: CommunicationExample[]; suggestion: string } | null; listening?: { examples: CommunicationExample[]; suggestion: string } | null } | null | undefined,
  transcript: { turnIndex: number; speaker: string; content: string }[],
): CommunicationCoaching | null {
  if (!raw) return null;
  const byTurn = new Map(transcript.map((t) => [t.turnIndex, t]));
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const area = (a: { examples: CommunicationExample[]; suggestion: string } | null | undefined, speakers: string[]): CommunicationArea | null => {
    if (!a) return null;
    const examples = (a.examples ?? [])
      .filter((e) => {
        const t = byTurn.get(e.turnIndex);
        return !!t && speakers.includes(t.speaker) && !!e.excerpt?.trim() && norm(t.content).includes(norm(e.excerpt).slice(0, 60));
      })
      .filter((e) => !OUT_OF_SCOPE.test(e.note))
      .slice(0, 3);
    const suggestion = OUT_OF_SCOPE.test(a.suggestion ?? "") ? "" : (a.suggestion ?? "").trim();
    if (!examples.length || !suggestion) return null;
    return { examples, suggestion };
  };
  const clarity = area(raw.clarity, ["representative"]);
  const listening = area(raw.listening, ["representative", "physician"]);
  return clarity || listening ? { clarity, listening } : null;
}
