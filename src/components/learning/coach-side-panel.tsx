"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, History, Loader2, MessageCircleQuestion, Plus, X } from "lucide-react";
import {
  listPresentationCoachChatsAction,
  openPresentationCoachChatAction,
} from "@/app/(app)/capacitacion/presentaciones/actions";
import { cn } from "@/lib/utils";
import type { TrainingChatSummary } from "@/modules/learning/coach-service";
import { CoachWorkspace } from "./coach-client";
import { BLUE } from "./slide-canvas";

type LoadedSession = Extract<Awaited<ReturnType<typeof openPresentationCoachChatAction>>, { ok: true }>["session"];

type View =
  /** Empty chat about the current slide (`n` remounts it); it exists on the server only after its first question. */
  | { kind: "new"; n: number }
  | { kind: "loading"; id: string }
  | { kind: "chat"; session: LoadedSession }
  | { kind: "error"; id: string; error: string };

/**
 * Coach beside the slides: a panel that unfolds next to the app sidebar (1/3 of the screen on
 * desktop, full screen on phones). Every time it opens it starts an EMPTY chat about the slide
 * on screen (nothing is created until the first question is sent). Earlier chats are listed in
 * «Conversaciones anteriores» and loaded only when chosen. The study context (objective + card of
 * the current slide) travels with every message.
 */
export function CoachSidePanel({
  open,
  onClose,
  context,
  contextLabel,
}: {
  open: boolean;
  onClose: () => void;
  context?: { objectiveId?: string; cardId?: string };
  contextLabel?: string | null;
}) {
  const [view, setView] = useState<View>({ kind: "new", n: 0 });
  const [newCount, setNewCount] = useState(0);
  const startNew = () => {
    setNewCount((n) => n + 1);
    setView({ kind: "new", n: newCount + 1 });
  };

  // Each opening starts a fresh, unsaved chat (an earlier one is chosen from the menu).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setNewCount(newCount + 1);
      setView({ kind: "new", n: newCount + 1 });
    }
  }

  const choose = (id: string) => {
    setView({ kind: "loading", id });
    openPresentationCoachChatAction(id)
      .then((r) => setView((v) => (v.kind === "loading" && v.id === id ? (r.ok ? { kind: "chat", session: r.session } : { kind: "error", id, error: r.error }) : v)))
      .catch(() => setView((v) => (v.kind === "loading" && v.id === id ? { kind: "error", id, error: "No se pudo abrir la conversación. Reintentá." } : v)));
  };

  const currentId = view.kind === "chat" ? view.session.id : view.kind === "new" ? null : view.id;

  return (
    <aside
      aria-label="Coach de capacitación"
      aria-hidden={!open}
      data-coach-panel={open ? "open" : "closed"}
      className={cn(
        "bg-background flex flex-col overflow-hidden border-r transition-[width,transform,opacity] duration-300 ease-out",
        // Phones / tablets: full-screen sheet over the slides.
        "fixed inset-0 z-[55] lg:static lg:inset-auto lg:z-auto lg:h-dvh lg:shrink-0 lg:self-start lg:sticky lg:top-0",
        open
          ? "translate-x-0 opacity-100 lg:w-[28vw] lg:min-w-[340px]"
          : "pointer-events-none -translate-x-full opacity-0 lg:w-0 lg:min-w-0 lg:translate-x-0 lg:border-r-0",
      )}
    >
      {open && (
        <>
          <header className="border-b px-4 py-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-sm font-semibold">
                  <MessageCircleQuestion className="size-4" style={{ color: BLUE }} aria-hidden /> Coach de capacitación
                </p>
                {contextLabel && (
                  <p className="text-muted-foreground mt-0.5 line-clamp-2 text-xs" data-coach-context>
                    Consultando sobre: {contextLabel}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <EarlierChats currentId={currentId} onNew={startNew} onChoose={choose} />
                <button type="button" onClick={onClose} className="hover:bg-muted rounded-lg p-1.5" aria-label="Cerrar coach">
                  <X className="size-4" />
                </button>
              </div>
            </div>
          </header>
          <div className="flex min-h-0 flex-1 flex-col p-3">
            {view.kind === "new" ? (
              <NewChat key={view.n} context={context} contextLabel={contextLabel} />
            ) : view.kind === "chat" ? (
              <CoachWorkspace key={view.session.id} session={view.session as never} variant="full" context={context} showEnd={false} />
            ) : view.kind === "error" ? (
              <div className="space-y-2 p-2 text-sm" role="alert">
                <p className="text-destructive">{view.error}</p>
                <button type="button" className="font-semibold" style={{ color: BLUE }} onClick={() => choose(view.id)}>
                  Reintentar
                </button>
              </div>
            ) : (
              <p className="text-muted-foreground flex items-center gap-2 p-2 text-sm" role="status">
                <Loader2 className="size-4 animate-spin" /> Abriendo la conversación…
              </p>
            )}
          </div>
        </>
      )}
    </aside>
  );
}

/** Unsaved chat: a stable empty session (its messages live in the workspace until the server has them). */
function NewChat({ context, contextLabel }: { context?: { objectiveId?: string; cardId?: string }; contextLabel?: string | null }) {
  const [id] = useState(() => crypto.randomUUID());
  const session = useMemo(() => ({ id, status: "active", isDemo: false, activeObjective: null, messages: [], summary: null, plan: null }), [id]);
  return (
    <CoachWorkspace
      session={session}
      variant="full"
      context={context}
      createOnFirstSend
      showEnd={false}
      emptyHint={
        <div className="text-muted-foreground px-1 py-6 text-center text-sm" data-coach-empty>
          <p className="text-foreground font-medium">¿Qué querés entender de esta diapositiva?</p>
          <p className="mt-1 text-xs">
            {contextLabel ? <>El Coach responde sobre «{contextLabel}» con las fichas aprobadas.</> : "El Coach responde con las fichas aprobadas."}
          </p>
        </div>
      }
    />
  );
}

/** «Conversaciones anteriores»: the list (titles only) loads when the menu opens; a chat, when chosen. */
function EarlierChats({ currentId, onNew, onChoose }: { currentId: string | null; onNew: () => void; onChoose: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [chats, setChats] = useState<TrainingChatSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listPresentationCoachChatsAction()
      .then((r) => {
        if (cancelled) return;
        if (r.ok) setChats(r.chats);
        else setError(r.error);
      })
      .catch(() => !cancelled && setError("No se pudieron cargar las conversaciones."));
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const pick = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => {
          setError(null);
          setOpen((v) => !v);
        }}
        className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium"
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Conversaciones anteriores"
        title="Conversaciones anteriores"
        data-coach-history
      >
        <History className="size-3.5" aria-hidden />
        <span aria-hidden>Anteriores</span>
        <ChevronDown className="size-3.5" aria-hidden />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Conversaciones anteriores"
          className="bg-popover text-popover-foreground ring-foreground/10 absolute top-full right-0 z-20 mt-1 w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-xl text-sm shadow-lg ring-1"
        >
          <p className="text-muted-foreground px-3 pt-2.5 pb-1 text-[11px] font-semibold tracking-wide uppercase">Conversaciones anteriores</p>
          <button
            type="button"
            role="menuitem"
            onClick={() => pick(onNew)}
            className="hover:bg-muted flex w-full items-center gap-2 border-b px-3 py-2.5 text-left font-medium"
            style={{ color: BLUE }}
            data-coach-new
          >
            <Plus className="size-4" aria-hidden /> Nuevo chat sobre esta diapositiva
          </button>
          <div className="max-h-[min(60vh,22rem)] overflow-y-auto py-1">
            {error ? (
              <p className="text-destructive px-3 py-2 text-xs" role="alert">
                {error}
              </p>
            ) : chats == null ? (
              <p className="text-muted-foreground flex items-center gap-2 px-3 py-2 text-xs" role="status">
                <Loader2 className="size-3.5 animate-spin" /> Cargando…
              </p>
            ) : chats.length === 0 ? (
              <p className="text-muted-foreground px-3 py-2 text-xs">Todavía no hay consultas anteriores.</p>
            ) : (
              chats.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="menuitem"
                  onClick={() => pick(() => onChoose(c.id))}
                  className={cn("hover:bg-muted flex w-full items-start gap-2 px-3 py-2 text-left", c.id === currentId && "bg-muted/60")}
                  data-coach-chat={c.id}
                >
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2">{c.title}</span>
                    <span className="text-muted-foreground mt-0.5 block text-[11px]">
                      {when(c.lastAt)}
                      {c.status !== "active" && " · finalizada"}
                    </span>
                  </span>
                  {c.id === currentId && <Check className="mt-0.5 size-3.5 shrink-0" aria-label="Abierta" />}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function when(iso: string) {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? `Hoy, ${d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}`
    : d.toLocaleDateString("es-MX", { day: "numeric", month: "short" });
}
