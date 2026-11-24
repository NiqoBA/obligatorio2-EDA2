"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { buildLiveTranscript, type StoredTurn } from "@/modules/roleplay/voice/live-transcript";
import { VoiceCallView } from "./voice-call-view";
import { type PeerLike, VoiceConnection } from "./voice-connection";
import { voiceControls, voiceVisual } from "./voice-controls";

/**
 * Level detector on the physician's audio (the remote WebRTC stream): «audible» when sound starts
 * after ≥250 ms of silence, «silent» after 700 ms below the threshold. This is what ties
 * «La médica está hablando» to what is actually heard, and measures end of speech → audible audio.
 */
function watchAudible(stream: MediaStream, onAudible: () => void, onSilent: () => void): () => void {
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return () => undefined;
  const ctx = new Ctx();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  let silentSince = performance.now();
  let sounding = false;
  let reported = false;
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    const rms = Math.sqrt(sum / buf.length);
    const now = performance.now();
    if (rms > 0.015) {
      if (!sounding && now - silentSince >= 250) {
        onAudible();
        reported = true;
      }
      sounding = true;
    } else {
      if (sounding) silentSince = now;
      sounding = false;
      if (reported && now - silentSince >= 700) {
        onSilent();
        reported = false;
      }
    }
  }, 15);
  return () => {
    clearInterval(timer);
    void ctx.close().catch(() => undefined);
  };
}

export function VoicePanel({
  sessionId,
  physicianName,
  physicianInitials,
  physicianSpecialty,
  stored,
  onSwitchToChat,
  onFinish,
  onCommitted,
  disabled,
}: {
  sessionId: string;
  physicianName: string;
  physicianInitials: string;
  physicianSpecialty: string;
  /** Turns already stored for this visit (shown first; live turns merge in by item id). */
  stored: StoredTurn[];
  onSwitchToChat: () => void;
  onFinish: () => void;
  onCommitted: () => void;
  disabled?: boolean;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const stopWatch = useRef<(() => void) | null>(null);
  const connRef = useRef<VoiceConnection | null>(null);
  const committedRef = useRef(onCommitted);
  useEffect(() => {
    committedRef.current = onCommitted;
  }, [onCommitted]);

  const conn = useMemo(
    () =>
      new VoiceConnection(
        sessionId,
        {
          // Echo cancellation must stay on: the physician plays through the same device.
          getUserMedia: () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }),
          createPeer: () => new RTCPeerConnection() as unknown as PeerLike,
          fetch: (...a) => fetch(...a),
          now: () => Date.now(),
          attachRemoteAudio: (stream) => {
            if (audioRef.current) audioRef.current.srcObject = stream;
            stopWatch.current?.();
            stopWatch.current = stream
              ? watchAudible(
                  stream,
                  () => connRef.current?.handleEvent({ type: "client.audible" }),
                  () => connRef.current?.handleEvent({ type: "client.silent" }),
                )
              : null;
          },
        },
        { onCommitted: () => committedRef.current() },
      ),
    [sessionId],
  );
  useEffect(() => {
    connRef.current = conn;
  }, [conn]);
  const snap = useSyncExternalStore(conn.subscribe, conn.getSnapshot, conn.getSnapshot);

  // Connect on mount; leaving the page always releases the microphone.
  useEffect(() => {
    // Deferred so a development double mount (mount → cleanup → mount) opens one connection.
    const t = setTimeout(() => void conn.start(), 0);
    return () => {
      clearTimeout(t);
      stopWatch.current?.();
      void conn.close("unmount");
    };
  }, [conn]);

  // Local playback problems go to the diagnostic timeline (no audio is recorded).
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const log = (e: Event) => conn.diag("audio_element", { event: e.type, paused: a.paused, readyState: a.readyState });
    const types = ["error", "stalled", "waiting", "pause", "suspend"];
    for (const t of types) a.addEventListener(t, log);
    return () => {
      for (const t of types) a.removeEventListener(t, log);
    };
  }, [conn]);

  const controls = voiceControls(snap);
  const visual = voiceVisual(snap, physicianName);
  const entries = buildLiveTranscript(stored, snap.state.slots);

  async function toChat() {
    await conn.drainAndClose("chat");
    onSwitchToChat();
  }
  async function finish() {
    await conn.drainAndClose("finish");
    onFinish();
  }

  return (
    <>
      {/* Live subtitles of this audio are the transcript panel. */}
      <audio ref={audioRef} autoPlay className="hidden" />
      <VoiceCallView
        visual={visual}
        physician={{ name: physicianName, initials: physicianInitials, specialty: physicianSpecialty }}
        entries={entries}
        controls={{
          showMute: controls.showMute,
          showReconnect: controls.showReconnect,
          toChatPrimary: controls.toChatPrimary,
          toChatDisabled: controls.toChatDisabled,
          finishDisabled: !!disabled || controls.finishDisabled,
        }}
        onMute={() => conn.setMuted(!snap.muted)}
        onToChat={() => void toChat()}
        onFinish={() => void finish()}
        onReconnect={() => void conn.start()}
      />
    </>
  );
}
