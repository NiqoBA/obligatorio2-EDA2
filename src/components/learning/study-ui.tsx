import {
  BookOpenCheck,
  CircleDashed,
  GraduationCap,
  Target,
} from "lucide-react";
import { Pill } from "@/components/kit";

/**
 * Learning-state indicators. Study (reading), practice (coach evidence) and mastery
 * (evaluation-based) are shown separately on purpose: reading never implies mastery.
 */
/** Coach entry points: the outline button border is too faint on the page background. */
export const COACH_CTA =
  "border-teal/40 text-teal hover:bg-teal-soft hover:text-teal";

export const MASTERY: Record<
  string,
  { label: string; tone: "success" | "info" | "muted" }
> = {
  demonstrated: { label: "Objetivo demostrado", tone: "success" },
  verified: { label: "Verificado en diagnóstico", tone: "info" },
  pending: { label: "Dominio pendiente", tone: "muted" },
};

export const STUDY: Record<
  string,
  { label: string; tone: "success" | "teal" | "muted" }
> = {
  studied: { label: "Estudiada", tone: "success" },
  opened: { label: "En lectura", tone: "teal" },
  pending: { label: "Pendiente", tone: "muted" },
};

export function ObjectiveSignals({
  cardsTotal,
  cardsStudied,
  practiced,
  mastery,
  compact = false,
}: {
  cardsTotal: number;
  cardsStudied: number;
  practiced: boolean;
  mastery: string;
  compact?: boolean;
}) {
  const m = MASTERY[mastery] ?? MASTERY.pending!;
  const studyDone = cardsTotal > 0 && cardsStudied >= cardsTotal;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Pill tone={studyDone ? "success" : cardsStudied > 0 ? "teal" : "muted"}>
        <BookOpenCheck aria-hidden className="size-3" />
        {cardsTotal === 0
          ? "Sin material"
          : `${cardsStudied}/${cardsTotal} ${compact ? "" : "fichas "}estudiadas`}
      </Pill>
      <Pill tone={practiced ? "teal" : "muted"}>
        <Target aria-hidden className="size-3" />
        {practiced ? "Práctica realizada" : "Sin práctica"}
      </Pill>
      <Pill tone={m.tone}>
        {mastery === "pending" ? (
          <CircleDashed aria-hidden className="size-3" />
        ) : (
          <GraduationCap aria-hidden className="size-3" />
        )}
        {m.label}
      </Pill>
    </div>
  );
}

export function SignalsLegend() {
  return (
    <p className="text-muted-foreground text-xs">
      <strong>Estudiada</strong> = leíste la ficha y la marcaste.{" "}
      <strong>Práctica</strong> = respondiste preguntas del coach sobre el
      objetivo. <strong>Demostrado</strong> = lo acreditaste con evaluación;
      leer no alcanza para demostrarlo.
    </p>
  );
}
