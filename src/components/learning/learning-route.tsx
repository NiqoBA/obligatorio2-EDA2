"use client";

import { useId, useState } from "react";
import { CheckCircle2, ChevronDown, Circle, CircleDot, MinusCircle } from "lucide-react";
import { Pill } from "@/components/kit";
import { cn } from "@/lib/utils";

export type RouteObjective = {
  id: string;
  code: string;
  title: string;
  state: string;
  phaseOrder: number | null;
  phaseTitle: string | null;
};

export type RoutePhase = { orderIndex: number; code: string; title: string };

const STATE: Record<string, { label: string; tone: "success" | "teal" | "muted" | "info"; Icon: typeof Circle }> = {
  completed: { label: "Completado", tone: "success", Icon: CheckCircle2 },
  in_progress: { label: "En curso", tone: "teal", Icon: CircleDot },
  skipped_check: { label: "Verificado", tone: "info", Icon: MinusCircle },
  pending: { label: "Pendiente", tone: "muted", Icon: Circle },
};
const stateOf = (s: string) => STATE[s] ?? STATE.pending!;
const isDone = (s: string) => s === "completed" || s === "skipped_check";

/**
 * «Mi ruta de aprendizaje»: the plan's objectives grouped by program phase as an accordion.
 * Display only — order, progress and unlocking come from the backend unchanged.
 */
export function LearningRoute({
  phases,
  objectives,
  currentObjectiveId,
}: {
  phases: RoutePhase[];
  objectives: RouteObjective[];
  currentObjectiveId: string | null;
}) {
  const baseId = useId();
  // Phases of the program version; objectives keep the plan's queue order inside each phase.
  const known = new Map(phases.map((p) => [p.orderIndex, p]));
  for (const o of objectives) {
    if (o.phaseOrder != null && !known.has(o.phaseOrder)) {
      known.set(o.phaseOrder, { orderIndex: o.phaseOrder, code: `fase-${o.phaseOrder}`, title: o.phaseTitle ?? `Fase ${o.phaseOrder}` });
    }
  }
  const groups = [...known.values()]
    .sort((a, b) => a.orderIndex - b.orderIndex)
    .map((p) => ({ phase: p, items: objectives.filter((o) => o.phaseOrder === p.orderIndex) }));
  const ungrouped = objectives.filter((o) => o.phaseOrder == null);
  if (ungrouped.length > 0) {
    groups.push({ phase: { orderIndex: Number.MAX_SAFE_INTEGER, code: "otros", title: "Otros objetivos" }, items: ungrouped });
  }

  const currentPhase =
    groups.find((g) => g.items.some((o) => o.id === currentObjectiveId))?.phase.orderIndex ??
    groups.find((g) => g.items.some((o) => !isDone(o.state)))?.phase.orderIndex ??
    null;
  const [open, setOpen] = useState<Set<number>>(() => new Set(currentPhase == null ? [] : [currentPhase]));
  const toggle = (i: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  const total = objectives.length;
  const done = objectives.filter((o) => isDone(o.state)).length;

  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">Mi ruta de aprendizaje</h2>
        <span className="text-muted-foreground text-xs" aria-label={`${done} de ${total} objetivos completados`}>
          {done}/{total} completados
        </span>
      </div>
      <ul className="space-y-1.5">
        {groups.map(({ phase, items }) => {
          const i = phase.orderIndex;
          const expanded = open.has(i);
          const phaseDone = items.filter((o) => isDone(o.state)).length;
          const hasCurrent = items.some((o) => o.id === currentObjectiveId);
          const panelId = `${baseId}-phase-${i}`;
          const label = i === Number.MAX_SAFE_INTEGER ? phase.title : `Fase ${i}: ${phase.title}`;
          return (
            <li key={phase.code + i} className={cn("rounded-xl border", hasCurrent && "border-teal")}>
              <h3>
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={panelId}
                  onClick={() => toggle(i)}
                  disabled={items.length === 0}
                  className="hover:bg-muted/60 focus-visible:ring-teal flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs focus-visible:ring-2 focus-visible:outline-none disabled:cursor-default disabled:opacity-60"
                >
                  <ChevronDown
                    aria-hidden
                    className={cn("size-3.5 shrink-0 transition-transform", expanded ? "rotate-0" : "-rotate-90")}
                  />
                  <span className="min-w-0 flex-1 font-medium">{label}</span>
                  <span className="text-muted-foreground shrink-0">
                    {items.length === 0 ? "Sin objetivos" : `${phaseDone}/${items.length}`}
                  </span>
                </button>
              </h3>
              {expanded && items.length > 0 && (
                <ul id={panelId} className="space-y-1.5 px-3 pb-2.5">
                  {items.map((o) => {
                    const st = stateOf(o.state);
                    const current = o.id === currentObjectiveId;
                    return (
                      <li
                        key={o.id}
                        aria-current={current ? "step" : undefined}
                        className={cn("flex items-start gap-2 rounded-lg px-1.5 py-1 text-xs", current && "bg-teal/10")}
                      >
                        <st.Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", current ? "text-teal" : "text-muted-foreground")} />
                        <span className="min-w-0 flex-1">
                          {o.code && <span className="text-muted-foreground mr-1">{o.code}</span>}
                          {o.title}
                        </span>
                        <Pill tone={st.tone} className="shrink-0">
                          {current ? "Actual" : st.label}
                        </Pill>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
