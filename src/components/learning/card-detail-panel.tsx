"use client";

import { useEffect, useRef } from "react";
import { AlertTriangle, ArrowLeft, MessageCircleQuestion, Quote, X } from "lucide-react";
import { cleanTitle, type PresentationCard } from "@/modules/learning/presentation";
import { BLUE, MAGENTA } from "./slide-canvas";

const USAGE: Record<string, string> = {
  scientific_educational: "Uso de capacitación",
  internal_operational: "Uso interno operativo",
  commercial_approved: "Uso comercial autorizado",
  pending_review: "Pendiente de revisión",
};

/**
 * «Ver detalle y fuentes»: the complete card (explanation, key points, warnings, citations…) in a
 * panel of the viewer. Closing it returns to the very same slide — nothing navigates.
 */
export function CardDetailPanel({
  card,
  open,
  onClose,
  onAskCoach,
}: {
  card: PresentationCard | null;
  open: boolean;
  onClose: () => void;
  onAskCoach?: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !card) return null;
  const expires = card.expiresAt ? new Date(card.expiresAt).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : null;
  const h = "mb-2 text-xs font-semibold tracking-[0.08em] uppercase";

  return (
    <div className="fixed inset-0 z-[70] flex justify-end" role="dialog" aria-modal="true" aria-labelledby="detail-title" data-detail-panel>
      <button type="button" className="absolute inset-0 hidden bg-black/30 sm:block" aria-label="Cerrar detalle" onClick={onClose} tabIndex={-1} />
      <div className="bg-background relative flex h-full w-full flex-col shadow-2xl sm:w-[min(620px,46vw)]">
        <header className="flex items-center justify-between gap-3 border-b px-4 py-3 sm:px-6">
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold"
            style={{ color: BLUE }}
            data-detail-close
          >
            <ArrowLeft className="size-4" /> Volver a la diapositiva
          </button>
          <button type="button" onClick={onClose} className="hover:bg-muted rounded-lg p-2" aria-label="Cerrar">
            <X className="size-5" />
          </button>
        </header>

        <article className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5 text-[15px] leading-relaxed sm:px-7">
          <div className="space-y-2">
            <p className={h} style={{ color: MAGENTA }}>
              Detalle y fuentes
            </p>
            <h2 id="detail-title" className="text-xl leading-snug font-semibold sm:text-2xl">
              {card.title}
            </h2>
            <p className="text-muted-foreground text-xs">
              {[USAGE[card.usageClassification] ?? null, expires ? `Vigente hasta ${expires}` : null, card.pendingReview ? "Pendiente de revisión: no es material oficial" : null]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>

          <section className="border-l-4 py-1 pl-4" style={{ borderColor: MAGENTA }}>
            <p className={h} style={{ color: MAGENTA }}>
              Concepto principal
            </p>
            <p className="font-semibold">{card.mainConcept}</p>
          </section>

          {card.introExplanation?.trim() && (
            <section>
              <h3 className="mb-1 text-base font-semibold">Explicación</h3>
              <p className="whitespace-pre-wrap">{card.introExplanation}</p>
            </section>
          )}
          {card.advancedExplanation?.trim() && (
            <section>
              <h3 className="mb-1 text-base font-semibold">Profundización</h3>
              <p className="whitespace-pre-wrap">{card.advancedExplanation}</p>
            </section>
          )}
          {card.keyPoints.length > 0 && (
            <section>
              <h3 className="mb-1 text-base font-semibold">Puntos clave</h3>
              <ol className="list-decimal space-y-1 pl-5">
                {card.keyPoints.map((k) => (
                  <li key={k}>{k}</li>
                ))}
              </ol>
            </section>
          )}
          {card.limitations.length > 0 && (
            <section className="rounded-xl border p-4" style={{ borderColor: `${MAGENTA}55` }}>
              <h3 className="mb-2 flex items-center gap-2 text-base font-semibold" style={{ color: MAGENTA }}>
                <AlertTriangle className="size-4" aria-hidden /> Advertencias y límites
              </h3>
              <ul className="list-disc space-y-1 pl-5">
                {card.limitations.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </section>
          )}
          {((card.learningObjectives?.length ?? 0) > 0 || (card.prerequisites?.length ?? 0) > 0) && (
            <section className="grid gap-4 sm:grid-cols-2">
              {(card.learningObjectives?.length ?? 0) > 0 && (
                <div>
                  <h3 className="mb-1 text-sm font-semibold">Al terminar, deberías poder</h3>
                  <ul className="list-disc space-y-1 pl-5 text-sm">
                    {card.learningObjectives!.map((o) => (
                      <li key={o}>{o}</li>
                    ))}
                  </ul>
                </div>
              )}
              {(card.prerequisites?.length ?? 0) > 0 && (
                <div>
                  <h3 className="mb-1 text-sm font-semibold">Conviene saber antes</h3>
                  <ul className="list-disc space-y-1 pl-5 text-sm">
                    {card.prerequisites!.map((o) => (
                      <li key={o}>{o}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}
          <section>
            <h3 className="mb-2 text-base font-semibold">Fuentes y citas</h3>
            {card.evidence.length === 0 ? (
              <p className="text-muted-foreground text-sm">Esta ficha no tiene citas registradas.</p>
            ) : (
              <ul className="space-y-3">
                {card.evidence.map((e) => (
                  <li key={e.id} className="bg-muted/40 rounded-xl p-3 text-sm">
                    {e.quote && (
                      <blockquote className="flex gap-2">
                        <Quote className="mt-0.5 size-4 shrink-0 opacity-60" aria-hidden />
                        <span>{e.quote.replace(/\s+/g, " ").trim()}</span>
                      </blockquote>
                    )}
                    <p className="text-muted-foreground mt-1 text-xs break-words">{[cleanTitle(e.documentTitle) ?? "Fuente", e.locator].filter(Boolean).join(" · ")}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </article>

        {onAskCoach && (
          <footer className="border-t px-5 py-3 sm:px-7">
            <button type="button" onClick={onAskCoach} className="inline-flex items-center gap-1.5 text-sm font-semibold" style={{ color: BLUE }}>
              <MessageCircleQuestion className="size-4" /> Consultar al coach sobre esta ficha
            </button>
          </footer>
        )}
      </div>
    </div>
  );
}
