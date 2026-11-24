/**
 * Medical Roleplay Engine — Sprint 3.
 * Runtime: scenario-service, session-service, physician-state, rubric.
 * Voice (STT/TTS) is intentionally NOT implemented; contracts reserved below.
 */

export type RecordingState = "unavailable" | "idle" | "listening" | "processing";

/** Future voice provider seam — do not wire a real audio vendor in Sprint 3. */
export interface VoiceProviderContract {
  readonly name: string;
  readonly available: false;
  transcribe(_audio: ArrayBuffer): Promise<never>;
  synthesize(_text: string): Promise<never>;
}

export const voiceNotAvailable: VoiceProviderContract = {
  name: "none",
  available: false,
  async transcribe() {
    throw new Error("Proveedor de voz no configurado (reservado para un sprint posterior).");
  },
  async synthesize() {
    throw new Error("Proveedor de voz no configurado (reservado para un sprint posterior).");
  },
};
