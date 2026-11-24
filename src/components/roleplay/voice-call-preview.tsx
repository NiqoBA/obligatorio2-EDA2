"use client";

import { buildLiveTranscript } from "@/modules/roleplay/voice/live-transcript";
import { initialVoiceState, reduceVoiceEvent, type RealtimeEvent } from "@/modules/roleplay/voice/turns";
import { VoiceCallView } from "./voice-call-view";
import type { VoiceSnapshot } from "./voice-connection";
import { voiceControls, voiceVisual } from "./voice-controls";

const NAME = "Dra. Ana Ríos (sintético)";

/** Scripted (simulated) call events → the same reducer and view the live call uses. */
export function VoiceCallPreview({ estado, ancho }: { estado: string; ancho?: number }) {
  const evs: [number, RealtimeEvent][] = [
    [0, { type: "input_audio_buffer.speech_started", item_id: "r1", audio_start_ms: 0 }],
    [3000, { type: "input_audio_buffer.speech_stopped", item_id: "r1", audio_end_ms: 2600 }],
    [3200, { type: "conversation.item.input_audio_transcription.completed", item_id: "r1", transcript: "Buenos días, doctora. Vengo de SouthGenetics a contarle sobre HER2DX." }],
    [3500, { type: "response.output_item.added", response_id: "x1", item: { id: "p1", type: "message", role: "assistant" } }],
    [3600, { type: "output_audio_buffer.started", response_id: "x1" }],
    [3700, { type: "client.audible" }],
    [3800, { type: "response.output_audio_transcript.done", item_id: "p1", response_id: "x1", transcript: "Buenos días. Tengo pocos minutos: ¿qué aporta HER2DX que no me den IHC e ISH?" }],
    [8000, { type: "output_audio_buffer.stopped", response_id: "x1" }],
    [9000, { type: "input_audio_buffer.speech_started", item_id: "r2", audio_start_ms: 9000 }],
    [9400, { type: "conversation.item.input_audio_transcription.delta", item_id: "r2", delta: "Estima la probabilidad de pCR y" }],
  ];
  const habla = estado === "habla";
  const extra: [number, RealtimeEvent][] = habla
    ? [
        [12_000, { type: "input_audio_buffer.speech_stopped", item_id: "r2", audio_end_ms: 11_800 }],
        [12_100, { type: "conversation.item.input_audio_transcription.completed", item_id: "r2", transcript: "Estima la probabilidad de pCR y ayuda a decidir la intensidad del tratamiento." }],
        [12_300, { type: "response.output_item.added", response_id: "x2", item: { id: "p2", type: "message", role: "assistant" } }],
        [12_400, { type: "output_audio_buffer.started", response_id: "x2" }],
        [12_500, { type: "client.audible" }],
        [12_600, { type: "response.output_audio_transcript.delta", item_id: "p2", response_id: "x2", delta: "¿En qué estudios se validó y en qué pacientes" }],
      ]
    : [];
  let state = initialVoiceState("preview");
  for (const [t, e] of [...evs, ...extra]) state = reduceVoiceEvent(state, e, t);
  const snap: VoiceSnapshot = {
    status: "live",
    muted: estado === "silenciado",
    error: null,
    segmentId: "preview",
    state,
    committedCount: 0,
    pendingPosts: 0,
    closedReason: null,
    playbackWarning: false,
  };
  const c = voiceControls(snap);
  const stored = [{ turnIndex: 0, speaker: "physician", content: "Buenos días. Soy Dra. Ana Ríos (sintético), Oncología médica. ¿En qué puedo ayudarle?", modality: "text", voiceMeta: null }];
  const view = (
    <VoiceCallView
      visual={voiceVisual(snap, NAME)}
      physician={{ name: NAME, initials: "AR", specialty: "Oncología médica" }}
      entries={buildLiveTranscript(stored, state.slots)}
      controls={{ showMute: c.showMute, showReconnect: c.showReconnect, toChatPrimary: c.toChatPrimary, toChatDisabled: false, finishDisabled: false }}
      onMute={() => undefined}
      onToChat={() => undefined}
      onFinish={() => undefined}
      onReconnect={() => undefined}
    />
  );
  // Phone frame: the screen adapts to its container, so this shows the real mobile layout.
  return ancho ? (
    <div className="bg-background mx-auto overflow-hidden rounded-[2rem] border-8 border-neutral-800 p-3" style={{ width: ancho + 16 + 24 }} data-phone-frame>
      {view}
    </div>
  ) : (
    view
  );
}
