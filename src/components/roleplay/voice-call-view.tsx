"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, Loader2, MessageSquareText, Mic, MicOff, PhoneOff, RotateCcw, Square, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { LiveEntry } from "@/modules/roleplay/voice/live-transcript";
import type { VoiceVisual } from "./voice-controls";

/**
 * «Roleplay por voz» screen (presentation only; the live connection is in VoicePanel).
 * Desktop: «Llamada» | «Transcripción en vivo». Mobile: one column with the call bar sticky on top,
 * so the status and the microphone stay reachable while reading. Every state is said in words and
 * with an icon (never color alone); animations only run when motion is allowed.
 */
export type VoiceCallViewProps = {
  visual: VoiceVisual;
  physician: { name: string; initials: string; specialty: string };
  entries: LiveEntry[];
  controls: {
    showMute: boolean;
    showReconnect: boolean;
    toChatPrimary: boolean;
    toChatDisabled: boolean;
    finishDisabled: boolean;
  };
  onMute: () => void;
  onToChat: () => void;
  onFinish: () => void;
  onReconnect: () => void;
};

export function VoiceCallView(p: VoiceCallViewProps) {
  return (
    // Responds to its OWN width (container queries): one column on phones / narrow content areas,
    // two panels when there is room — independent of the sidebar.
    <div className="@container" data-voice-call>
      <div className="grid gap-4 @3xl:grid-cols-[minmax(300px,0.85fr)_minmax(0,1.15fr)] @3xl:gap-5">
      <CallPanel {...p} />
      <TranscriptPanel entries={p.entries} physicianName={p.physician.name} />
      </div>
    </div>
  );
}

function CallPanel({ visual, physician, controls, onMute, onToChat, onFinish, onReconnect }: VoiceCallViewProps) {
  const failed = visual.key === "interrupted";
  return (
    <section
      aria-label="Llamada"
      className="bg-card shadow-card sticky top-[49px] z-20 rounded-2xl border p-3 sm:p-4 @3xl:static @3xl:top-auto @3xl:flex @3xl:flex-col @3xl:items-center @3xl:justify-center @3xl:p-8"
      data-call-panel
      data-visual={visual.key}
    >
      <div className="flex items-center gap-3 @3xl:flex-col @3xl:gap-5 @3xl:text-center">
        <VoiceIndicator visual={visual} initials={physician.initials} />
        <div className="min-w-0 flex-1 @3xl:flex-none">
          <p className="truncate text-sm font-semibold @3xl:text-lg">{physician.name}</p>
          <p className="text-muted-foreground truncate text-xs @3xl:text-sm">{physician.specialty}</p>
          <p className="mt-1 text-sm font-medium @3xl:mt-4 @3xl:text-base" role="status" aria-live="polite" data-voice-status-text>
            {visual.title}
          </p>
          {visual.detail && <p className="text-muted-foreground mt-0.5 hidden text-xs sm:block @3xl:mt-1 @3xl:text-sm">{visual.detail}</p>}
        </div>
        {/* Mobile: the microphone stays one tap away while reading. */}
        {controls.showMute && (
          <Button type="button" size="icon" variant={visual.muted ? "default" : "outline"} onClick={onMute} aria-pressed={visual.muted} className="shrink-0 @3xl:hidden" aria-label={visual.muted ? "Activar micrófono" : "Silenciar micrófono"}>
            {visual.muted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
          </Button>
        )}
      </div>

      {(visual.muted || visual.playbackWarning) && (
        <div className="mt-2 flex flex-wrap justify-center gap-2 @3xl:mt-4">
          {visual.muted && (
            <span className="bg-warning-soft text-warning inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold" data-muted-badge>
              <MicOff className="size-3.5" aria-hidden /> Micrófono silenciado
            </span>
          )}
          {visual.playbackWarning && (
            <span className="bg-muted inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs" role="alert">
              <Volume2 className="size-3.5" aria-hidden /> No se escucha al cliente: revisá el volumen o la salida de audio.
            </span>
          )}
        </div>
      )}

      {failed && visual.detail && <p className="text-muted-foreground mt-2 text-xs sm:hidden">{visual.detail}</p>}

      <div className="mt-3 flex flex-wrap gap-2 @3xl:mt-8 @3xl:w-full @3xl:max-w-sm @3xl:flex-col">
        {controls.showMute && (
          <Button type="button" variant="outline" onClick={onMute} aria-pressed={visual.muted} className="hidden @3xl:inline-flex" data-voice-mute>
            {visual.muted ? <Mic className="size-4" /> : <MicOff className="size-4" />} {visual.muted ? "Activar micrófono" : "Silenciar micrófono"}
          </Button>
        )}
        {controls.showReconnect && (
          <Button type="button" variant="outline" onClick={onReconnect} data-voice-reconnect>
            <RotateCcw className="size-4" /> Reconectar voz
          </Button>
        )}
        <Button type="button" variant={controls.toChatPrimary ? "default" : "secondary"} onClick={onToChat} disabled={controls.toChatDisabled} className="flex-1 @3xl:flex-none" data-voice-to-chat>
          {controls.toChatPrimary ? <MessageSquareText className="size-4" /> : <PhoneOff className="size-4" />} Continuar por chat
        </Button>
        <Button type="button" variant="destructive" onClick={onFinish} disabled={controls.finishDisabled} className="flex-1 @3xl:flex-none" data-voice-finish>
          <Square className="size-4" /> Finalizar visita
        </Button>
      </div>
    </section>
  );
}

/** Circular indicator around the physician's avatar, driven by the real call/playback state. */
function VoiceIndicator({ visual, initials }: { visual: VoiceVisual; initials: string }) {
  const k = visual.key;
  return (
    <div className="relative grid size-14 shrink-0 place-items-center sm:size-16 @3xl:size-44" aria-hidden data-indicator={k}>
      {/* Speaking: a discreet wave around the avatar; it stops as soon as the audio stops. */}
      {k === "speaking" && (
        <>
          <span className="bg-navy/15 absolute inset-0 rounded-full motion-safe:animate-ping motion-safe:[animation-duration:1.8s]" />
          <span className="border-navy/30 absolute -inset-1 rounded-full border-2 @3xl:-inset-3" />
        </>
      )}
      {/* Listening: pulses only while the representative's voice is detected. */}
      {k === "listening" && (
        <span className={cn("border-teal/40 absolute -inset-1 rounded-full border-2 @3xl:-inset-3", visual.repSpeaking && "border-teal motion-safe:animate-pulse")} />
      )}
      {visual.repSpeaking && k === "listening" && <span className="bg-teal/20 absolute inset-0 rounded-full motion-safe:animate-ping motion-safe:[animation-duration:1.2s]" />}
      {k === "connecting" && <span className="border-muted-foreground/30 absolute -inset-1 rounded-full border-2 border-dashed motion-safe:animate-spin motion-safe:[animation-duration:6s] @3xl:-inset-3" />}
      <span
        className={cn(
          "relative grid size-full place-items-center rounded-full text-lg font-semibold @3xl:text-4xl",
          k === "interrupted" ? "bg-muted text-muted-foreground" : "bg-teal-soft text-teal",
        )}
      >
        {initials}
      </span>
      {/* State badge: icon + shape, so the state is readable without color. */}
      <span className="bg-background absolute -right-1 -bottom-1 grid size-6 place-items-center rounded-full border shadow-sm @3xl:right-2 @3xl:bottom-2 @3xl:size-10">
        {visual.muted ? (
          <MicOff className="text-warning size-3.5 @3xl:size-5" />
        ) : k === "connecting" || k === "closing" ? (
          <Loader2 className="size-3.5 motion-safe:animate-spin @3xl:size-5" />
        ) : k === "interrupted" ? (
          <AlertTriangle className="text-destructive size-3.5 @3xl:size-5" />
        ) : k === "speaking" ? (
          <Volume2 className="text-navy size-3.5 @3xl:size-5" />
        ) : k === "preparing" ? (
          <Dots />
        ) : (
          <Mic className="text-teal size-3.5 @3xl:size-5" />
        )}
      </span>
    </div>
  );
}

function Dots() {
  return (
    <span className="flex items-end gap-0.5" data-dots>
      {[0, 150, 300].map((d) => (
        <span key={d} className="bg-foreground/70 size-1 rounded-full motion-safe:animate-bounce @3xl:size-1.5" style={{ animationDelay: `${d}ms` }} />
      ))}
    </span>
  );
}

/**
 * Live transcript with its own scroll. It follows new turns only while the reader is at the
 * bottom; if they scroll up to read, the position is kept and «Volver al último turno» appears.
 */
export function TranscriptPanel({ entries, physicianName }: { entries: LiveEntry[]; physicianName: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const signature = entries.map((e) => `${e.key}:${e.text.length}:${e.status}`).join("|");
  const prevSignature = useRef(signature);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || prevSignature.current === signature) return;
    prevSignature.current = signature;
    if (atBottom) el.scrollTop = el.scrollHeight;
  }, [signature, atBottom]);

  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    setAtBottom(bottom);
  };
  const toBottom = () => {
    const el = box.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    setAtBottom(true);
  };

  return (
    <section aria-label="Transcripción en vivo" className="bg-card shadow-card relative flex min-h-0 flex-col rounded-2xl border" data-transcript-panel>
      <h2 className="border-b px-4 py-3 text-sm font-semibold">Transcripción en vivo</h2>
      <div
        ref={box}
        onScroll={onScroll}
        className="h-[55dvh] space-y-3 overflow-y-auto overscroll-contain px-4 py-4 @3xl:h-[min(68vh,640px)]"
        aria-live="polite"
        data-transcript-scroll
      >
        {entries.length === 0 && <p className="text-muted-foreground text-sm">Cuando empiecen a hablar, la conversación aparece acá.</p>}
        {entries.map((e) => (
          <article
            key={e.key}
            id={e.turnIndex != null ? `turno-${e.turnIndex}` : undefined}
            className={cn("max-w-[92%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed", e.speaker === "representative" ? "bg-teal/10 ml-auto" : "bg-muted mr-auto")}
            data-entry-status={e.status}
          >
            <p className="mb-0.5 flex flex-wrap items-center gap-x-2 text-[11px] font-semibold tracking-wide uppercase opacity-70">
              <span>{e.speaker === "representative" ? "Vos" : physicianName}</span>
              {e.status === "partial" && <span className="font-normal normal-case italic">transcribiendo…</span>}
              {e.interrupted && <span className="bg-background rounded px-1.5 font-semibold normal-case">Interrumpido</span>}
              {!e.interrupted && e.incomplete && <span className="bg-background rounded px-1.5 normal-case">Incompleto</span>}
              {e.modality === "text" && e.turnIndex != null && e.turnIndex > 0 && <span className="font-normal normal-case">chat</span>}
            </p>
            <p className={cn("whitespace-pre-wrap", e.status === "partial" && "text-muted-foreground")}>{e.text}</p>
          </article>
        ))}
      </div>
      {!atBottom && entries.length > 0 && (
        <Button type="button" size="sm" variant="secondary" onClick={toBottom} className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-md" data-back-to-latest>
          <ArrowDown className="size-4" /> Volver al último turno
        </Button>
      )}
    </section>
  );
}
