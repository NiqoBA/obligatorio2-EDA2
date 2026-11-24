"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ListOrdered,
  Maximize2,
  MessageCircleQuestion,
  Minimize2,
  X,
} from "lucide-react";
import {
  markPresentationCardAction,
  savePresentationPositionAction,
} from "@/app/(app)/capacitacion/presentaciones/actions";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { blockStarts, type PresentationCard, type Slide } from "@/modules/learning/presentation";
import { CardDetailPanel } from "./card-detail-panel";
import { CoachSidePanel } from "./coach-side-panel";
import { BLUE, SlideCanvas } from "./slide-canvas";

type Block = {
  id: string;
  code: string;
  title: string;
  cards: {
    cardId: string;
    title: string;
    status: "pending" | "opened" | "studied";
  }[];
};

/** Thumbnails render the real slide at this design size, scaled down. */
const THUMB_W = 168;
const DESIGN_W = 960;

export function PresentationViewer({
  presentationKey,
  mode,
  heading,
  basePath: _basePath,
  slides,
  blocks,
  initialIndex,
  resumed,
  nextHref,
  nextLabel,
  readOnly = false,
  details = {},
  initialDetail = false,
}: {
  /** Full content of each card, for «Ver detalle y fuentes». */
  details?: Record<string, PresentationCard>;
  /** Open the detail of the starting card on arrival (links from search, coach, old readers). */
  initialDetail?: boolean;
  presentationKey: string;
  mode: "phase" | "complementary" | "preview";
  heading: string;
  /** Path of this presentation (used to come back to the same slide). */
  basePath: string;
  slides: Slide[];
  blocks: Block[];
  initialIndex: number;
  resumed: boolean;
  nextHref?: string | null;
  nextLabel?: string | null;
  /** Draft preview: no progress is recorded. */
  readOnly?: boolean;
}) {
  const [index, setIndex] = useState(initialIndex);
  const [indexOpen, setIndexOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [resumeNote, setResumeNote] = useState(resumed && initialIndex > 0);
  const [status, setStatus] = useState<
    Record<string, "pending" | "opened" | "studied">
  >(() =>
    Object.fromEntries(
      blocks.flatMap((b) =>
        b.cards.map((c) => [`${b.id}:${c.cardId}`, c.status]),
      ),
    ),
  );
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  // The coach starts closed (arrival, reload, direct link) and closes when the slide changes;
  // reopening it consults about the slide then on screen.
  const [coachOpen, setCoachOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(initialDetail && slides[initialIndex]?.kind === "card");
  const stage = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLOListElement>(null);
  const starts = useMemo(() => blockStarts(slides), [slides]);
  const slide = slides[index]!;
  const total = slides.length;
  const activeBlock =
    slide.kind === "card" || slide.kind === "section" ? slide.blockId : null;

  const go = useCallback(
    (i: number) => {
      const next = Math.max(0, Math.min(slides.length - 1, i));
      if (next === index) return;
      setIndex(next);
      setCoachOpen(false);
    },
    [slides.length, index],
  );

  // Full screen: the Fullscreen API when the browser grants it; otherwise (iPhone, denied request)
  // the stage covers the whole window. Esc exits both.
  const [windowFill, setWindowFill] = useState(false);
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    if (windowFill) {
      setWindowFill(false);
      return;
    }
    const el = stage.current;
    if (el?.requestFullscreen)
      el.requestFullscreen().catch(() => setWindowFill(true));
    else setWindowFill(true);
  }, [windowFill]);
  useEffect(() => {
    const onChange = () =>
      setFullscreen(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  useEffect(() => {
    if (!windowFill) return;
    const onEsc = (e: KeyboardEvent) =>
      e.key === "Escape" && setWindowFill(false);
    window.addEventListener("keydown", onEsc);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onEsc);
      document.body.style.overflow = prev;
    };
  }, [windowFill]);
  const immersive = fullscreen || windowFill;

  // Keyboard navigation (also in full screen).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && /input|textarea|select/i.test(t.tagName)) return;
      if (detailOpen) return; // the detail panel handles its own keys (Esc closes it)
      if (e.key === "ArrowRight" || e.key === "PageDown") go(index + 1);
      else if (e.key === "ArrowLeft" || e.key === "PageUp") go(index - 1);
      else if (e.key === "Home") go(0);
      else if (e.key === "End") go(slides.length - 1);
      else if (e.key.toLowerCase() === "f" && !e.metaKey && !e.ctrlKey)
        toggleFullscreen();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, index, slides.length, toggleFullscreen, detailOpen]);

  // Fit: if a slide does not fit the 16:9 canvas, shrink its type slightly (never below 82%);
  // if it still does not fit, the canvas scrolls and says so. Re-run on resize / full screen.
  useLayoutEffect(() => {
    const box = canvasRef.current;
    const fit = box?.querySelector<HTMLElement>("[data-fit]");
    if (!box || !fit) return;
    const run = () => {
      let k = 1;
      fit.style.setProperty("--k", "1");
      while (box.scrollHeight > box.clientHeight + 1 && k > 0.82) {
        k = Math.round((k - 0.04) * 100) / 100;
        fit.style.setProperty("--k", String(k));
      }
      setOverflowing(box.scrollHeight > box.clientHeight + 1);
    };
    run();
    const ro = new ResizeObserver(run);
    ro.observe(box);
    return () => ro.disconnect();
  }, [slide, fullscreen, windowFill]);

  // Keep the selected thumbnail in view.
  useEffect(() => {
    strip.current
      ?.querySelector<HTMLElement>(`[data-thumb="${index}"]`)
      ?.scrollIntoView({
        block: "nearest",
        inline: "center",
        behavior: "smooth",
      });
  }, [index]);

  // URL + server position (debounced). A main-card slide is recorded as OPENED (never studied).
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("d", slide.key);
    url.searchParams.delete("objetivo");
    url.searchParams.delete("ficha");
    url.searchParams.delete("detalle");
    url.searchParams.delete("fase");
    window.history.replaceState(window.history.state, "", url.toString());
    if (readOnly) return;
    const card = slide.kind === "card" && mode === "phase" ? slide : null;
    const t = setTimeout(() => {
      void savePresentationPositionAction({
        presentationKey,
        slideKey: slide.key,
        objectiveId: card?.blockId ?? null,
        cardId: card?.cardId ?? null,
      });
      if (card) {
        setStatus((s) => {
          const k = `${card.blockId}:${card.cardId}`;
          return s[k] === "pending" ? { ...s, [k]: "opened" } : s;
        });
      }
    }, 700);
    return () => clearTimeout(t);
  }, [slide, presentationKey, mode, readOnly]);

  const toggleStudied = (objectiveId: string, cardId: string) => {
    const k = `${objectiveId}:${cardId}`;
    const next = status[k] !== "studied";
    start(async () => {
      const r = await markPresentationCardAction(objectiveId, cardId, next);
      if (r.ok) {
        setError(null);
        setStatus((s) => ({ ...s, [k]: r.studied ? "studied" : "opened" }));
      } else setError(r.error ?? "No se pudo guardar");
    });
  };

  const card = slide.kind === "card" ? slide : null;
  const coachObjective = card
    ? mode === "complementary"
      ? card.relatedObjectives?.[0]?.id
      : card.blockId
    : undefined;
  // The coach consults about what is on screen: the objective of the block and the card being read.
  const coachContext =
    mode === "phase" && slide.kind === "section"
      ? { objectiveId: slide.blockId }
      : card
        ? {
            objectiveId: coachObjective,
            cardId: mode === "complementary" ? undefined : card.cardId,
          }
        : undefined;
  const blockCode = (id: string) => blocks.find((b) => b.id === id)?.code ?? "";
  const coachLabel =
    slide.kind === "card"
      ? `${blockCode(slide.blockId)} · ${slide.cardTitle}`
      : slide.kind === "section"
        ? `${slide.code} · ${slide.title}`
        : null;
  const studiedKey = card ? `${card.blockId}:${card.cardId}` : "";

  return (
    <div className="flex w-full items-start">
      {mode !== "preview" && (
        <CoachSidePanel
          open={coachOpen}
          onClose={() => setCoachOpen(false)}
          context={coachContext}
          contextLabel={coachLabel}
        />
      )}
      <div className="mx-auto w-full max-w-[1180px] min-w-0 flex-1 px-3 py-4 sm:px-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Link
            href={mode === "preview" ? routes.program : routes.training}
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm"
          >
            <ArrowLeft className="size-4" />{" "}
            {mode === "preview" ? "Programa" : "Capacitación"}
          </Link>
          <h1 className="order-last w-full truncate text-base font-semibold sm:order-none sm:w-auto">
            {heading}
          </h1>
          <div className="relative">
            <button
              type="button"
              onClick={() => setIndexOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium"
              style={{ color: BLUE }}
              aria-expanded={indexOpen}
            >
              <ListOrdered className="size-4" /> Índice
            </button>
            {indexOpen && (
              <nav
                aria-label="Índice por objetivo"
                className="bg-card absolute right-0 z-40 mt-2 max-h-[70dvh] w-[min(92vw,380px)] overflow-y-auto rounded-2xl border p-2 text-sm shadow-lg"
              >
                <div className="mb-1 flex items-center justify-between px-2 py-1">
                  <span className="text-muted-foreground text-xs font-semibold uppercase">
                    Índice
                  </span>
                  <button
                    type="button"
                    aria-label="Cerrar índice"
                    onClick={() => setIndexOpen(false)}
                  >
                    <X className="size-4" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => (go(0), setIndexOpen(false))}
                  className="hover:bg-muted w-full rounded-lg px-2 py-1.5 text-left"
                  style={
                    index === 0 ? { color: BLUE, fontWeight: 600 } : undefined
                  }
                >
                  Portada
                </button>
                {blocks.map((b, bi) => (
                  <div key={b.id} className="mt-1">
                    <button
                      type="button"
                      onClick={() => (
                        go(starts.get(b.id) ?? 0),
                        setIndexOpen(false)
                      )}
                      className="hover:bg-muted flex w-full gap-2 rounded-lg px-2 py-1.5 text-left"
                      style={
                        activeBlock === b.id
                          ? { color: BLUE, fontWeight: 600 }
                          : undefined
                      }
                      aria-current={activeBlock === b.id ? "step" : undefined}
                    >
                      <span className="tabular-nums">
                        {String(bi + 1).padStart(2, "0")}
                      </span>
                      <span>{b.title}</span>
                    </button>
                    <ul className="ml-7">
                      {b.cards.map((c) => {
                        const first = slides.findIndex(
                          (s) =>
                            s.kind === "card" &&
                            s.blockId === b.id &&
                            s.cardId === c.cardId,
                        );
                        return (
                          <li key={c.cardId}>
                            <button
                              type="button"
                              onClick={() => (go(first), setIndexOpen(false))}
                              className="text-muted-foreground hover:text-foreground flex w-full items-start gap-1.5 px-1 py-1 text-left text-xs"
                            >
                              {status[`${b.id}:${c.cardId}`] === "studied" && (
                                <CheckCircle2
                                  className="mt-0.5 size-3 shrink-0 text-[#2f7d4f]"
                                  aria-label="Estudiada"
                                />
                              )}
                              <span>{c.title}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </nav>
            )}
          </div>
        </div>

        {resumeNote && (
          <div
            className="mb-3 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-sm"
            style={{ borderColor: `${BLUE}55` }}
            role="status"
          >
            <span>
              Retomaste donde quedaste: diapositiva {initialIndex + 1} de{" "}
              {total}.
            </span>
            <span className="flex gap-3">
              <button
                type="button"
                className="font-semibold"
                style={{ color: BLUE }}
                onClick={() => (go(0), setResumeNote(false))}
              >
                Ir al comienzo
              </button>
              <button
                type="button"
                aria-label="Cerrar aviso"
                onClick={() => setResumeNote(false)}
              >
                <X className="size-4" />
              </button>
            </span>
          </div>
        )}

        {/* Stage: discreet frame around a 16:9 canvas; the same element goes full screen. */}
        <div
          ref={stage}
          className={cn(
            "rounded-[22px] bg-[#F1EFF5] p-2 sm:p-4",
            immersive &&
              "flex flex-col items-center justify-center gap-3 rounded-none bg-[#1b1a22] p-4",
            windowFill && "fixed inset-0 z-[60]",
          )}
          data-immersive={immersive || undefined}
        >
          <div
            className={cn(
              "relative overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-black/5 md:mx-auto md:aspect-video md:w-[min(100%,calc((100dvh-21rem)*16/9))]",
              !coachOpen && "md:min-w-[640px]",
              immersive &&
                "aspect-video w-[min(100%,calc((100dvh-7rem)*16/9))] md:w-[min(100%,calc((100dvh-7rem)*16/9))]",
            )}
            data-slide-kind={slide.kind}
            data-slide-key={slide.key}
            aria-roledescription="diapositiva"
            aria-label={`Diapositiva ${index + 1} de ${total}`}
            aria-live="polite"
          >
            <div
              ref={canvasRef}
              className="h-full md:absolute md:inset-0 md:overflow-y-auto"
              data-canvas
            >
              <SlideCanvas
                slide={slide}
                studied={!!card && status[studiedKey] === "studied"}
              />
            </div>
          </div>

          {overflowing && (
            <p
              className="mx-auto mt-2 text-center text-xs text-[#6b6680]"
              role="note"
            >
              Esta diapositiva sigue más abajo: desplazá dentro de ella o abrí
              «Ver material completo».
            </p>
          )}
          <div
            className={cn(
              "mx-auto mt-3 flex items-center justify-between gap-2 md:w-[min(100%,calc((100dvh-21rem)*16/9))]",
              !coachOpen && "md:min-w-[640px]",
              immersive &&
                "mt-0 w-[min(100%,calc((100dvh-7rem)*16/9))] text-white md:w-[min(100%,calc((100dvh-7rem)*16/9))]",
            )}
          >
            <button
              type="button"
              onClick={() => go(index - 1)}
              disabled={index === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold disabled:opacity-35"
              style={{
                color: immersive ? "#fff" : BLUE,
                borderColor: `${BLUE}55`,
              }}
            >
              <ArrowLeft className="size-4" />{" "}
              <span className="hidden sm:inline">Anterior</span>
            </button>
            <span className="text-sm tabular-nums" data-counter>
              {index + 1} / {total}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleFullscreen}
                className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold"
                style={{
                  color: immersive ? "#fff" : BLUE,
                  borderColor: `${BLUE}55`,
                }}
                aria-label={
                  immersive ? "Salir de pantalla completa" : "Pantalla completa"
                }
                data-fullscreen
              >
                {immersive ? (
                  <Minimize2 className="size-4" />
                ) : (
                  <Maximize2 className="size-4" />
                )}
                <span className="hidden sm:inline">
                  {immersive ? "Salir" : "Pantalla completa"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => go(index + 1)}
                disabled={index === total - 1}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-35"
                style={{ background: BLUE }}
              >
                <span className="hidden sm:inline">Siguiente</span>{" "}
                <ArrowRight className="size-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Actions of the current slide (outside the canvas, so the slide stays clean). */}
        <div className="mt-3 flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {card && (
          <button
            type="button"
            onClick={() => setDetailOpen(true)}
            className="inline-flex items-center gap-1.5 font-semibold"
            style={{ color: BLUE }}
            data-open-card
          >
            <BookOpen className="size-4" /> Ver detalle y fuentes
          </button>
        )}
          {(card || slide.kind === "section") && mode !== "preview" && (
            <button
              type="button"
              onClick={() => setCoachOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 font-semibold"
              style={{ color: BLUE }}
              aria-expanded={coachOpen}
              data-coach-toggle
            >
              <MessageCircleQuestion className="size-4" />{" "}
              {coachOpen ? "Cerrar el coach" : "Consultar al coach"}
            </button>
          )}
          {card && mode === "phase" && card.lastOfCard && (
            <button
              type="button"
              disabled={pending}
              onClick={() => toggleStudied(card.blockId, card.cardId)}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold disabled:opacity-50"
              style={
                status[studiedKey] === "studied"
                  ? undefined
                  : { color: "#fff", background: BLUE, borderColor: BLUE }
              }
            >
              <CheckCircle2 className="size-4" />
              {status[studiedKey] === "studied"
                ? "Marcar como no estudiada"
                : "Marcar como estudiada"}
            </button>
          )}
          {slide.kind === "end" && nextHref && (
            <Link
              href={nextHref}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold text-white"
              style={{ background: BLUE }}
            >
              {nextLabel ?? "Continuar"} <ArrowRight className="size-4" />
            </Link>
          )}
          {slide.kind === "end" && mode !== "preview" && (
            <button
              type="button"
              onClick={() => setCoachOpen(true)}
              className="inline-flex items-center gap-1.5 font-semibold"
              style={{ color: BLUE }}
            >
              <MessageCircleQuestion className="size-4" /> Practicar con el
              coach
            </button>
          )}
          {card && mode === "phase" && !card.lastOfCard && (
            <span className="text-muted-foreground text-xs">
              Ver la diapositiva registra tu lectura; el dominio se demuestra
              con práctica y evaluación.
            </span>
          )}
        </div>
        {error && (
          <p
            role="alert"
            className="bg-destructive-soft text-destructive mt-2 rounded-xl p-2.5 text-xs"
          >
            {error}
          </p>
        )}

        {/* Strip of real slide thumbnails. */}
        <ol
          ref={strip}
          className="mt-4 flex snap-x gap-2.5 overflow-x-auto pb-3"
          aria-label="Miniaturas de las diapositivas"
        >
          {slides.map((s, i) => (
            <Thumb
              key={s.key}
              slide={s}
              index={i}
              selected={i === index}
              onSelect={() => go(i)}
            />
          ))}
        </ol>
        <CardDetailPanel
          card={card ? (details[card.cardId] ?? null) : null}
          open={detailOpen && !!card}
          onClose={() => setDetailOpen(false)}
          onAskCoach={mode === "preview" ? undefined : () => (setDetailOpen(false), setCoachOpen(true))}
        />
      </div>
    </div>
  );
}

/** Real slide rendered at design size and scaled; mounted when it scrolls into view. */
function Thumb({
  slide,
  index,
  selected,
  onSelect,
}: {
  slide: Slide;
  index: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    const io = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setVisible(true),
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);
  const scale = THUMB_W / DESIGN_W;
  return (
    <li ref={ref} className="shrink-0 snap-center" data-thumb={index}>
      <button
        type="button"
        onClick={onSelect}
        aria-label={`Ir a la diapositiva ${index + 1}`}
        aria-current={selected ? "true" : undefined}
        className="block rounded-lg p-[3px] transition"
        style={{
          boxShadow: selected ? `0 0 0 2px ${BLUE}` : "0 0 0 1px #e2dfe8",
        }}
      >
        <div
          className="relative overflow-hidden rounded-md bg-white"
          style={{ width: THUMB_W, height: (THUMB_W * 9) / 16 }}
        >
          {visible && (
            <div
              style={{
                width: DESIGN_W,
                height: (DESIGN_W * 9) / 16,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
              }}
            >
              <SlideCanvas slide={slide} thumbnail />
            </div>
          )}
        </div>
      </button>
      <span
        className="mt-1 block text-center text-[11px] tabular-nums"
        style={{
          color: selected ? BLUE : "#6b6680",
          fontWeight: selected ? 600 : 400,
        }}
      >
        {index + 1}
      </span>
    </li>
  );
}
