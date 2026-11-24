/**
 * Realtime voice spend (pure, unit-tested): exact cost of each usage report and the safety
 * margin that must stay reserved while a call is live.
 *
 * Why a margin: usage is only known when a response finishes (`response.done`) or a turn is
 * transcribed. Between two reports at most ONE response can be generated, and its cost is bounded
 * by caps the server fixes on the call (max_output_tokens and the context token limit). The margin
 * is that worst response plus the transcription of the longest turn priced in.
 */

export type RealtimeRates = {
  audioInPer1M: number;
  audioOutPer1M: number;
  textInPer1M: number;
  textOutPer1M: number;
  cachedAudioInPer1M: number;
  cachedTextInPer1M: number;
  /** Transcription billed by duration (USD per audio minute). */
  transcribePerMinute: number;
  /** Transcription billed by tokens (gpt-4o-transcribe family). */
  transcribeAudioInPer1M: number;
  transcribeTextOutPer1M: number;
  /** Upper bound per minute for audio not yet transcribed when a call is cut. */
  transcribePendingPerMinute: number;
};

/** Realtime `response.done` usage (GA shape). */
export type RealtimeResponseUsage = {
  input_tokens?: number;
  output_tokens?: number;
  input_token_details?: {
    text_tokens?: number;
    audio_tokens?: number;
    image_tokens?: number;
    cached_tokens?: number;
    cached_tokens_details?: { text_tokens?: number; audio_tokens?: number; image_tokens?: number };
  };
  output_token_details?: { text_tokens?: number; audio_tokens?: number };
};

export type CostLine = {
  usd: number;
  tokens: { textIn: number; audioIn: number; cachedTextIn: number; cachedAudioIn: number; textOut: number; audioOut: number };
};

/**
 * Cost of one response. Cached tokens are priced at the cached rate of their modality; when the
 * provider does not split cached tokens by modality, they are priced as cached AUDIO (the higher
 * cached rate), never under-estimating.
 */
export function responseCost(u: RealtimeResponseUsage, r: RealtimeRates): CostLine {
  const d = u.input_token_details ?? {};
  const textIn = d.text_tokens ?? 0;
  const audioIn = d.audio_tokens ?? Math.max(0, (u.input_tokens ?? 0) - textIn);
  const cached = d.cached_tokens ?? 0;
  const cachedText = Math.min(textIn, d.cached_tokens_details?.text_tokens ?? 0);
  const cachedAudio = Math.min(audioIn, d.cached_tokens_details ? (d.cached_tokens_details.audio_tokens ?? 0) : cached - cachedText);
  const o = u.output_token_details ?? {};
  const textOut = o.text_tokens ?? 0;
  const audioOut = o.audio_tokens ?? Math.max(0, (u.output_tokens ?? 0) - textOut);
  const usd =
    ((textIn - cachedText) * r.textInPer1M +
      cachedText * r.cachedTextInPer1M +
      (audioIn - cachedAudio) * r.audioInPer1M +
      cachedAudio * r.cachedAudioInPer1M +
      textOut * r.textOutPer1M +
      audioOut * r.audioOutPer1M) /
    1_000_000;
  return {
    usd,
    tokens: { textIn: textIn - cachedText, audioIn: audioIn - cachedAudio, cachedTextIn: cachedText, cachedAudioIn: cachedAudio, textOut, audioOut },
  };
}

/**
 * Transcription usage: by duration when reported in seconds; by tokens otherwise (all input priced
 * at the audio-input rate, output at the text-output rate). Without usage, nothing is charged here:
 * an unreported transcription is covered by the pending amount at the cut.
 */
export function transcriptionCost(
  usage: { type?: string; seconds?: number; input_tokens?: number; output_tokens?: number; total_tokens?: number } | null | undefined,
  r: RealtimeRates,
): number {
  if (!usage) return 0;
  if (typeof usage.seconds === "number") return (usage.seconds / 60) * r.transcribePerMinute;
  const input = usage.input_tokens ?? Math.max(0, (usage.total_tokens ?? 0) - (usage.output_tokens ?? 0));
  return (input * r.transcribeAudioInPer1M + (usage.output_tokens ?? 0) * r.transcribeTextOutPer1M) / 1_000_000;
}

export type CallCaps = { maxOutputTokens: number; contextTokens: number; instructionTokens: number; maxTurnMinutes: number };

/** Worst cost of ONE response under the caps: all output as audio, all context uncached audio. */
export function worstResponseUsd(c: CallCaps, r: RealtimeRates): number {
  return (c.maxOutputTokens * r.audioOutPer1M + c.contextTokens * r.audioInPer1M + c.instructionTokens * r.textInPer1M) / 1_000_000;
}

/** Audio that can still be untranscribed at a cut: the turn being spoken + the previous one in flight. */
export function pendingTranscriptionUsd(c: CallCaps, r: RealtimeRates): number {
  return 2 * c.maxTurnMinutes * r.transcribePendingPerMinute;
}

/**
 * Standing reservation while a call is live, ROUNDED UP to the next cent: one response in flight
 * (only one can run at a time) + everything that can still be pending transcription.
 */
export function voiceMarginUsd(c: CallCaps, r: RealtimeRates): number {
  return Math.ceil((worstResponseUsd(c, r) + pendingTranscriptionUsd(c, r)) * 100 - 1e-9) / 100;
}

/** Instructions are JSON-heavy Spanish: ~3 chars per token over-estimates (same rule as the run budget). */
export const estimateInstructionTokens = (instructions: string) => Math.ceil(instructions.length / 3);
