import type { VoiceSnapshot } from "./voice-connection";

/** Words for the microphone / connection state shown to the representative. */
export function voiceStatusLabel(s: VoiceSnapshot, physician: string): { text: string; tone: "ok" | "warn" | "bad" | "muted" } {
  switch (s.status) {
    case "idle":
      return { text: "Conectando…", tone: "muted" };
    case "requesting_mic":
      return { text: "Conectando… Permití el acceso al micrófono si el navegador lo pide.", tone: "muted" };
    case "mic_denied":
      return { text: "Micrófono bloqueado", tone: "bad" };
    case "connecting":
      return { text: "Conectando…", tone: "muted" };
    case "live":
      if (s.muted) return { text: "Micrófono silenciado", tone: "warn" };
      if (s.state.repSpeaking) return { text: "Te está escuchando", tone: "ok" };
      if (s.state.physicianSpeaking) return { text: `${physician} está hablando`, tone: "ok" };
      return { text: "Micrófono abierto · podés hablar", tone: "ok" };
    case "lost":
      return { text: "Se cortó la conexión de voz", tone: "bad" };
    case "closing":
      return { text: "Guardando lo último que se dijo…", tone: "muted" };
    case "error":
      return { text: "No se pudo conectar la voz", tone: "bad" };
    case "budget_exhausted":
      return { text: "Se alcanzó el tope de voz de esta práctica", tone: "warn" };
    default:
      return { text: "Voz en pausa", tone: "muted" };
  }
}

/**
 * Which controls the voice panel offers in each state (pure, unit-tested). Any failure keeps the
 * visit alive: «Continuar por chat» becomes the primary action of the same session.
 */
export function voiceControls(s: VoiceSnapshot) {
  const failed = s.status === "mic_denied" || s.status === "lost" || s.status === "error" || s.status === "budget_exhausted";
  return {
    failed,
    showMute: s.status === "live",
    showReconnect: s.status === "lost" || s.status === "error",
    showToChat: true,
    toChatPrimary: failed,
    toChatDisabled: s.status === "closing",
    finishDisabled: s.status === "closing",
    /** Server/provider reason to show as is (blocked by budget, scenario, environment…). */
    reason: s.error,
  };
}


export type VoiceVisualKey = "connecting" | "listening" | "preparing" | "speaking" | "interrupted" | "closing" | "closed";

export type VoiceVisual = {
  key: VoiceVisualKey;
  title: string;
  /** Reason or hint shown under the title (server/provider reason when known). */
  detail: string | null;
  muted: boolean;
  /** The representative is speaking now (pulse of the indicator). */
  repSpeaking: boolean;
  /** Voice is being sent but nothing is audible after a while: playback problem on the device. */
  playbackWarning: boolean;
};

/** How the indicator names the simulated client (any industry): neutral, never a profession. */
export function physicianNoun(_displayName: string): string {
  return "El cliente";
}

/**
 * The indicator state is tied to the call events AND the actual playback (level detector):
 * "speaking" only while the voice is audible; "preparing" between the end of the representative's
 * turn and the first audible audio. Muted is an overlay valid in every state.
 */
export function voiceVisual(s: VoiceSnapshot, physicianName: string): VoiceVisual {
  const noun = physicianNoun(physicianName);
  const base = { muted: s.muted, repSpeaking: false, playbackWarning: !!s.playbackWarning, detail: null as string | null };
  switch (s.status) {
    case "idle":
    case "requesting_mic":
    case "connecting":
      return {
        ...base,
        key: "connecting",
        title: "Conectando…",
        detail: s.status === "requesting_mic" ? "Permití el acceso al micrófono si el navegador lo pide." : null,
      };
    case "mic_denied":
      return { ...base, key: "interrupted", title: "Micrófono bloqueado", detail: s.error };
    case "lost":
      return { ...base, key: "interrupted", title: "Se cortó la conexión de voz", detail: s.error ?? "La conversación hasta acá está guardada." };
    case "budget_exhausted":
      return { ...base, key: "interrupted", title: "Se alcanzó el tope de voz de esta práctica", detail: s.error };
    case "error":
      return { ...base, key: "interrupted", title: "No se pudo conectar la voz", detail: s.error };
    case "closing":
      return { ...base, key: "closing", title: "Guardando lo último que se dijo…" };
    case "closed":
      return { ...base, key: "closed", title: "Llamada finalizada" };
    case "live": {
      if (s.state.physicianAudible) return { ...base, key: "speaking", title: `${noun} está hablando` };
      if (s.state.awaitingResponse || s.state.physicianSpeaking)
        return { ...base, key: "preparing", title: `${noun} está preparando su respuesta` };
      return { ...base, key: "listening", title: `${noun} te escucha`, repSpeaking: s.state.repSpeaking && !s.muted };
    }
  }
}
