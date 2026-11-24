"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, ChevronDown, ChevronRight, Presentation } from "lucide-react";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";

const BLUE = "#004AFD";

type PhaseRow = {
  orderIndex: number;
  title: string;
  cardsTotal: number;
  cardsStudied: number;
  blocks: { number: string; id: string; code: string; title: string; cards: number; studied: number }[];
};

/**
 * «Presentaciones del programa»: one collapsible row per phase (program order). Expanding and
 * opening are separate actions; each chapter (objective) opens the viewer at its start.
 */
export function ProgramIndex({ phases, currentPhase }: { phases: PhaseRow[]; currentPhase: number }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set([`phase:${currentPhase}`]));
  const toggle = (k: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  return (
    <div className="space-y-3">
      {phases.map((p) => {
        const k = `phase:${p.orderIndex}`;
        const isOpen = open.has(k);
        const hasMaterial = p.cardsTotal > 0;
        return (
          <section
            key={k}
            className={cn("bg-card overflow-hidden rounded-2xl border transition-colors", isOpen && "border-[#2bb3a3]")}
            aria-labelledby={`${k}-title`}
            data-phase-row={p.orderIndex}
          >
            <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
              <button
                type="button"
                onClick={() => toggle(k)}
                aria-expanded={isOpen}
                aria-controls={`${k}-blocks`}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
                data-expand
              >
                {isOpen ? <ChevronDown className="size-5 shrink-0" aria-hidden /> : <ChevronRight className="size-5 shrink-0" aria-hidden />}
                <span id={`${k}-title`} className="min-w-0 text-base font-semibold sm:text-lg">
                  Fase {p.orderIndex} · {p.title}
                </span>
              </button>
              <span className="text-muted-foreground text-sm">
                {p.blocks.length} {p.blocks.length === 1 ? "bloque" : "bloques"}
                {hasMaterial && ` · ${p.cardsStudied}/${p.cardsTotal} estudiadas`}
              </span>
              {hasMaterial ? (
                <Link
                  href={routes.trainingPresentation(p.orderIndex)}
                  className="rounded-xl border px-3.5 py-1.5 text-sm font-semibold"
                  style={{ color: BLUE, borderColor: BLUE }}
                  data-open-phase={p.orderIndex}
                >
                  Abrir presentación
                </Link>
              ) : (
                <span className="text-muted-foreground text-xs">Sin material publicado</span>
              )}
            </div>
            {isOpen && (
              <ol id={`${k}-blocks`} className="bg-muted/30 border-t px-4 py-1 sm:px-5">
                {p.blocks.map((b) => (
                  <li key={b.id} className="border-b last:border-b-0">
                    {b.cards > 0 ? (
                      <Link
                        href={routes.trainingPresentation(p.orderIndex, { objectiveId: b.id })}
                        className="group flex items-center gap-3 py-2.5"
                        data-chapter={b.number}
                      >
                        <ChapterNumber n={b.number} />
                        <span className="min-w-0 flex-1">{b.title}</span>
                        <ArrowRight className="text-muted-foreground size-4 shrink-0 transition group-hover:translate-x-0.5" style={{ color: BLUE }} aria-hidden />
                      </Link>
                    ) : (
                      <div className="text-muted-foreground flex items-center gap-3 py-2.5">
                        <ChapterNumber n={b.number} />
                        <span className="min-w-0 flex-1">{b.title}</span>
                        <span className="text-xs">Sin fichas publicadas</span>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>
        );
      })}

      <ComplementaryRow phases={phases} open={open.has("complementary")} onToggle={() => toggle("complementary")} />
    </div>
  );
}

function ChapterNumber({ n }: { n: string }) {
  return <span className="grid h-8 w-10 shrink-0 place-items-center rounded-lg bg-[#004AFD14] text-sm font-semibold tabular-nums text-[#1E1B2E]">{n}</span>;
}

function ComplementaryRow({ phases, open, onToggle }: { phases: PhaseRow[]; open: boolean; onToggle: () => void }) {
  return (
    <section className="bg-card overflow-hidden rounded-2xl border" aria-labelledby="complementary-title" data-complementary-row>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-3 text-left" data-expand>
          {open ? <ChevronDown className="size-5 shrink-0" aria-hidden /> : <ChevronRight className="size-5 shrink-0" aria-hidden />}
          <Presentation className="size-5 shrink-0" aria-hidden />
          <span id="complementary-title" className="text-base font-semibold sm:text-lg">
            Material complementario
          </span>
        </button>
        <Link href={routes.trainingComplementary} className="rounded-xl border px-3.5 py-1.5 text-sm font-semibold" style={{ color: BLUE, borderColor: BLUE }} data-open-complementary>
          Abrir presentación
        </Link>
      </div>
      {open && (
        <ol className="bg-muted/30 border-t px-4 py-1 sm:px-5">
          {phases.map((p, i) => (
            <li key={p.orderIndex} className="border-b last:border-b-0">
              <Link href={`${routes.trainingComplementary}?fase=${p.orderIndex}`} className="group flex items-center gap-3 py-2.5" data-complementary-phase={p.orderIndex}>
                <ChapterNumber n={String(i + 1).padStart(2, "0")} />
                <span className="min-w-0 flex-1">
                  Fase {p.orderIndex} · {p.title}
                </span>
                <ArrowRight className="size-4 shrink-0" style={{ color: BLUE }} aria-hidden />
              </Link>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
