import { AudioLines, Ear, Lightbulb, Mic } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  type CommunicationArea,
  type CommunicationCoaching,
  type MarkerKind,
  type Timeline,
  type VoiceMetrics,
} from "@/modules/roleplay/voice/report";

/**
 * Voice section of the roleplay report (server component, no client JS): a two-track timeline
 * with evidence markers that jump to the turn, speaking time / system wait / pace, and the
 * clarity & listening coaching. Nothing here scores accent, energy or filler words.
 */

const MARKER_STYLE: Record<MarkerKind, string> = {
  discovery: "bg-info",
  product: "bg-teal",
  objection: "bg-warning",
  followup: "bg-success",
};

const fmtSec = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s` : `${s} s`;
};

export function VoiceReport({
  timeline,
  metrics,
  communication,
  physicianInitials,
}: {
  timeline: Timeline;
  metrics: VoiceMetrics | null;
  communication: CommunicationCoaching | null;
  physicianInitials: string;
}) {
  return (
    <section className="bg-card shadow-card mt-5 space-y-6 rounded-2xl border p-5 sm:p-6" aria-labelledby="voz-informe" data-voice-report>
      <h2 id="voz-informe" className="flex items-center gap-2 text-base font-semibold">
        <AudioLines className="text-teal size-4" /> Cómo fue la conversación
      </h2>

      <TimelineView timeline={timeline} physicianInitials={physicianInitials} />

      {metrics && (
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4" data-voice-metrics>
          <Metric label="Tu tiempo de habla" value={fmtSec(metrics.speakingMs.representative)} />
          <Metric label="Tiempo de habla del cliente" value={fmtSec(metrics.speakingMs.physician)} />
          <Metric
            label="Espera del sistema"
            value={fmtSec(metrics.waitMs)}
            hint={metrics.latency.medianMs != null ? `Mediana ${(metrics.latency.medianMs / 1000).toFixed(1)} s por respuesta · no cuenta como habla` : "No cuenta como tiempo de habla"}
          />
          <Metric
            label="Tu ritmo estimado"
            value={metrics.repWordsPerMinute != null ? `${metrics.repWordsPerMinute} palabras/min` : "Sin datos suficientes"}
            hint={metrics.paceNote ?? undefined}
          />
          {(metrics.interruptedTurns > 0 || metrics.uncertainTurns > 0) && (
            <p className="text-muted-foreground col-span-full text-xs">
              {metrics.interruptedTurns > 0 && `${metrics.interruptedTurns} respuesta(s) del cliente fueron interrumpidas y se marcaron como incompletas. `}
              {metrics.uncertainTurns > 0 && `${metrics.uncertainTurns} intervención(es) tuyas tienen una sigla de transcripción dudosa: lo que depende de ella figura como no verificable.`}
            </p>
          )}
        </dl>
      )}

      {communication && (
        <div className="grid gap-4 md:grid-cols-2" data-communication>
          {communication.clarity && <CommArea icon={<Lightbulb className="size-4" />} title="Claridad" area={communication.clarity} />}
          {communication.listening && <CommArea icon={<Ear className="size-4" />} title="Escucha" area={communication.listening} />}
        </div>
      )}
    </section>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="bg-muted/40 rounded-xl p-3">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="mt-0.5 font-semibold">{value}</dd>
      {hint && <dd className="text-muted-foreground mt-1 text-[11px] leading-snug">{hint}</dd>}
    </div>
  );
}

function CommArea({ icon, title, area }: { icon: React.ReactNode; title: string; area: CommunicationArea }) {
  return (
    <div className="rounded-xl border p-4">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <span className="text-teal">{icon}</span> {title}
      </h3>
      <ul className="space-y-2 text-sm">
        {area.examples.map((e) => (
          <li key={`${e.turnIndex}-${e.excerpt.slice(0, 20)}`}>
            <a href={`#turno-${e.turnIndex}`} className="text-teal text-xs font-semibold hover:underline">
              Turno {e.turnIndex}
            </a>
            <blockquote className="text-muted-foreground border-l-2 pl-2 italic">«{e.excerpt}»</blockquote>
            <p className="text-xs">{e.note}</p>
          </li>
        ))}
      </ul>
      <p className="bg-teal/10 mt-3 rounded-lg px-3 py-2 text-sm">
        <span className="font-semibold">Probá esto: </span>
        {area.suggestion}
      </p>
    </div>
  );
}

function TimelineView({ timeline, physicianInitials }: { timeline: Timeline; physicianInitials: string }) {
  if (!timeline.blocks.length) return null;
  const tracks: { key: "representative" | "physician"; label: string }[] = [
    { key: "representative", label: "Representante" },
    { key: "physician", label: `Médica (${physicianInitials})` },
  ];
  return (
    <div data-timeline>
      <div className="text-muted-foreground mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span>
          {timeline.timed && timeline.durationMs ? `Duración aproximada: ${fmtSec(timeline.durationMs)}` : "Turnos en orden (sin tiempos medidos)"}
        </span>
        <span className="flex flex-wrap gap-3">
          {(["discovery", "product", "objection", "followup"] as MarkerKind[]).map((k) => (
            <span key={k} className="inline-flex items-center gap-1">
              <span className={cn("size-2 rounded-full", MARKER_STYLE[k])} aria-hidden />
              {{ discovery: "Descubrimiento", product: "Producto", objection: "Objeciones", followup: "Seguimiento" }[k]}
            </span>
          ))}
        </span>
      </div>
      <div className="space-y-1.5">
        {/* Markers track: only turns cited as evidence by the evaluation. */}
        <div className="relative ml-28 h-5" aria-label="Momentos clave">
          {timeline.markers.map((m) => (
            <a
              key={`${m.kind}-${m.turnIndex}`}
              href={`#turno-${m.turnIndex}`}
              title={`${m.label} · turno ${m.turnIndex}: ${m.note}`}
              aria-label={`${m.label}, turno ${m.turnIndex}`}
              className={cn("ring-background absolute top-0.5 size-3.5 -translate-x-1/2 rounded-full ring-2 hover:scale-125", MARKER_STYLE[m.kind])}
              style={{ left: `${(m.at * 100).toFixed(2)}%` }}
              data-marker={m.kind}
            />
          ))}
        </div>
        {tracks.map((t) => (
          <div key={t.key} className="flex items-center gap-2">
            <span className="text-muted-foreground w-26 shrink-0 text-right text-xs">{t.label}</span>
            <div className="bg-muted/50 relative h-6 flex-1 overflow-hidden rounded-md">
              {timeline.blocks
                .filter((b) => b.track === t.key)
                .map((b) => (
                  <a
                    key={b.turnIndex}
                    href={`#turno-${b.turnIndex}`}
                    title={`Turno ${b.turnIndex}${b.interrupted ? " · interrumpido" : b.incomplete ? " · incompleto" : ""}${b.modality === "voice" ? " · voz" : " · chat"}`}
                    aria-label={`Turno ${b.turnIndex}`}
                    className={cn(
                      "absolute inset-y-1 rounded-sm hover:opacity-80",
                      t.key === "representative" ? "bg-teal" : "bg-navy/70",
                      b.incomplete && "opacity-50 [background-image:repeating-linear-gradient(45deg,transparent_0_3px,rgba(255,255,255,.5)_3px_5px)]",
                    )}
                    style={{ left: `${(b.start * 100).toFixed(2)}%`, width: `${Math.max(0.6, (b.end - b.start) * 100).toFixed(2)}%` }}
                  />
                ))}
            </div>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground mt-2 flex items-center gap-1 text-[11px]">
        <Mic className="size-3" aria-hidden /> Los marcadores salen de la evidencia que citó la evaluación. Tocá uno para ir al turno.
      </p>
    </div>
  );
}
