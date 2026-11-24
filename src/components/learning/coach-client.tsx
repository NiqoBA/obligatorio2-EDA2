"use client";

import {
  type ReactNode,
  memo,
  useEffect,
  useReducer,
  useRef,
  useState,
  useTransition,
} from "react";
import { useRouter } from "next/navigation";
import { BookOpen, ChevronDown, Send, Sparkles, Square } from "lucide-react";
import { endCoachAction, startCoachAction } from "@/app/(app)/learning-actions";
import { ActionForm } from "@/components/action-form";
import { Panel, PanelTitle, Pill } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  type ChatMessage,
  chatReducer,
  createNdjsonParser,
  initChat,
} from "./coach-chat-state";
import {
  LearningRoute,
  type RouteObjective,
  type RoutePhase,
} from "./learning-route";
import { Markdown } from "./markdown";

type Msg = {
  id: string;
  role: string;
  content: string;
  action: unknown;
  citations: unknown;
  createdAt: Date | string;
};

type Session = {
  id: string;
  status: string;
  isDemo: boolean;
  activeObjective: {
    id: string;
    code: string;
    title: string;
    description: string | null;
  } | null;
  messages: Msg[];
  summary: unknown;
  plan: {
    id: string;
    currentObjective: { id: string; title: string } | null;
    objectives: RouteObjective[];
    phases?: RoutePhase[];
  } | null;
};

export function CoachStart({
  planId,
  isDemo,
  returnTo,
}: {
  planId: string;
  isDemo: boolean;
  /** Where to land after starting (keeps the lesson/card context of the consult). */
  returnTo?: string;
}) {
  return (
    <Panel className="max-w-xl space-y-3">
      <PanelTitle icon={<Sparkles className="text-teal size-4" />}>
        Coach de capacitación
      </PanelTitle>
      <p className="text-muted-foreground text-sm">
        Consultá dudas, pedí explicaciones desde cero, ejemplos o preguntas de
        práctica. El coach responde con las fichas aprobadas y el progreso lo
        controla el sistema.
      </p>
      <ActionForm
        action={startCoachAction}
        submitLabel="Iniciar sesión con el coach"
        pendingLabel="Abriendo…"
      >
        <input type="hidden" name="planId" value={planId} />
        <input type="hidden" name="isDemo" value={isDemo ? "true" : "false"} />
        {returnTo && <input type="hidden" name="returnTo" value={returnTo} />}
      </ActionForm>
    </Panel>
  );
}

export function CoachWorkspace({
  session,
  variant = "panel",
  context,
  initialText = "",
  createOnFirstSend = false,
  showEnd = true,
  emptyHint,
}: {
  /**
   * The session does not exist yet (client-generated id): the first message creates it on the
   * server (`newTraining`), so an unsent chat leaves nothing behind. Retries reuse the same ids.
   */
  createOnFirstSend?: boolean;
  /** «Finalizar sesión» (coach page); the presentation panel has no end-of-session flow. */
  showEnd?: boolean;
  /** Shown while the conversation has no messages. */
  emptyHint?: ReactNode;
  session: Session;
  /** "full": full-screen consultant chat (no side route panel). */
  variant?: "panel" | "full";
  /** Study context sent with every message (lesson objective / card being read). */
  context?: { objectiveId?: string; cardId?: string };
  /** Suggested question prefilled in the input (never auto-sent). */
  initialText?: string;
}) {
  const router = useRouter();
  const [text, setText] = useState(initialText);
  const full = variant === "full";
  const [ending, startTransition] = useTransition();
  const [chat, dispatch] = useReducer(chatReducer, session.messages, (m) =>
    initChat(m.map((x) => ({ ...x, createdAt: x.createdAt }))),
  );
  const [routeOpen, setRouteOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const stickToBottom = useRef(true);
  const mounted = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const busy = chat.inFlight != null;
  // Until the server acknowledges the first question, it must create the chat (idempotent).
  const created = useRef(!createOnFirstSend);

  // Server data (after router.refresh) is authoritative; local optimistic items are kept.
  useEffect(() => {
    dispatch({ type: "sync", server: session.messages.map((m) => ({ ...m })) });
  }, [session.messages]);

  // Track whether the user is following the latest messages (don't yank them down otherwise).
  function onScroll() {
    const el = scroller.current;
    if (!el) return;
    stickToBottom.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }
  const lastContentLength = chat.messages.at(-1)?.content.length ?? 0;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (!mounted.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: "auto" });
      mounted.current = true;
      return;
    }
    if (stickToBottom.current)
      el.scrollTo({ top: el.scrollHeight, behavior: "auto" });
  }, [chat.messages.length, lastContentLength]);

  // Abort an in-flight stream if the component unmounts (navigation).
  useEffect(() => () => abortRef.current?.abort(), []);

  async function run(clientId: string, body: string) {
    const controller = new AbortController();
    abortRef.current = controller;
    stickToBottom.current = true;
    // Batch deltas per animation frame: smooth UI on long answers.
    let pendingText = "";
    let frame = 0;
    const flush = () => {
      frame = 0;
      if (pendingText) {
        dispatch({ type: "delta", clientId, text: pendingText });
        pendingText = "";
      }
    };
    let finished = false;
    try {
      const res = await fetch(`/api/coach/sessions/${session.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: body,
          clientMessageId: clientId,
          context,
          ...(created.current ? {} : { newTraining: true }),
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        dispatch({
          type: "error",
          clientId,
          error: err.error ?? "No se pudo enviar el mensaje.",
          retryable: res.status >= 500 || res.status === 409,
        });
        return;
      }
      const parser = createNdjsonParser((ev) => {
        if (ev.type === "user_message") {
          created.current = true;
          dispatch({ type: "ack", clientId });
        }
        else if (ev.type === "delta") {
          pendingText += String(ev.text ?? "");
          if (!frame) frame = requestAnimationFrame(flush);
        } else if (ev.type === "done") {
          if (frame) cancelAnimationFrame(frame);
          frame = 0;
          pendingText = "";
          finished = true;
          dispatch({
            type: "done",
            clientId,
            message: ev.message as Omit<ChatMessage, "status">,
          });
        } else if (ev.type === "error") {
          if (frame) cancelAnimationFrame(frame);
          frame = 0;
          finished = true;
          dispatch({
            type: "error",
            clientId,
            error: String(ev.error ?? "Error"),
            retryable: !!ev.retryable,
            partialDiscarded: !!ev.partialDiscarded,
          });
        }
      });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      parser.end();
      if (!finished) {
        dispatch({
          type: "error",
          clientId,
          error: "La conexión se cortó antes de terminar la respuesta.",
          retryable: true,
          partialDiscarded: true,
        });
      } else {
        router.refresh(); // plan progress / objective may have changed
      }
    } catch {
      if (frame) cancelAnimationFrame(frame);
      dispatch({
        type: "error",
        clientId,
        error: controller.signal.aborted
          ? "Respuesta detenida. No se guardó."
          : "Error de red. Tu mensaje no se perdió.",
        retryable: true,
        partialDiscarded: true,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      input.current?.focus();
    }
  }

  function send(msg?: string) {
    const body = (msg ?? text).trim();
    if (!body || busy) return;
    const clientId = crypto.randomUUID();
    setText("");
    dispatch({ type: "send", clientId, text: body });
    void run(clientId, body);
  }

  function retry(clientId: string) {
    const m = chat.messages.find((x) => x.id === clientId);
    if (!m || busy) return;
    dispatch({ type: "retry", clientId });
    void run(clientId, m.content);
  }

  function stop() {
    abortRef.current?.abort();
  }

  function end() {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("sessionId", session.id);
      await endCoachAction({}, fd);
      router.refresh();
    });
  }

  const lastAction = chat.messages
    .filter((m) => m.role === "coach" && m.status === "sent")
    .at(-1)?.action as
    | {
        type?: string;
        suggestions?: string[];
        question?: string;
        bullets?: string[];
        reason?: string;
      }
    | null
    | undefined;

  const currentId =
    session.activeObjective?.id ?? session.plan?.currentObjective?.id ?? null;
  const objectives = session.plan?.objectives ?? [];
  const currentState =
    objectives.find((o) => o.id === currentId)?.state ?? null;
  const done = objectives.filter(
    (o) => o.state === "completed" || o.state === "skipped_check",
  ).length;
  const routeId = "coach-learning-route";

  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-4",
        full ? "min-h-0 flex-1" : "lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-5",
      )}
    >
      {/* Chat: bounded to the viewport; messages scroll inside, the input stays visible. */}
      <section
        aria-label="Conversación con el coach"
        className={cn(
          "flex flex-col",
          // full: the page is a viewport-tall flex column and the chat fills what is left.
          full
            ? "h-full min-h-[320px]"
            : "h-[calc(100dvh-8rem)] min-h-[360px] lg:h-[calc(100dvh-16.5rem)]",
        )}
      >
        <div
          ref={scroller}
          onScroll={onScroll}
          className="bg-card shadow-card min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain rounded-2xl border p-4"
          aria-live="polite"
          aria-busy={busy}
        >
          {chat.messages.length === 0 && emptyHint}
          {chat.messages.map((m) =>
            m.status === "failed" ? (
              <MessageBubble key={m.id} m={m} busy={busy} onRetry={retry} />
            ) : (
              <MessageBubble key={m.id} m={m} busy={false} />
            ),
          )}
          {session.status === "completed" && session.summary != null ? (
            <Panel className="mt-3">
              <PanelTitle>Resumen de la sesión</PanelTitle>
              <pre className="text-muted-foreground overflow-x-auto text-xs whitespace-pre-wrap">
                {JSON.stringify(session.summary, null, 2)}
              </pre>
            </Panel>
          ) : null}
        </div>
        {session.status === "active" && (
          <div className="mt-3 shrink-0 space-y-2">
            {lastAction?.suggestions && lastAction.suggestions.length > 0 && (
              <div className="flex max-h-20 flex-wrap gap-2 overflow-y-auto">
                {lastAction.suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={busy}
                    onClick={() => send(s)}
                    className="bg-muted hover:bg-muted/80 rounded-full px-3 py-1 text-xs"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <input
                ref={input}
                className="border-input bg-background min-w-0 flex-1 rounded-xl border px-3 py-2 text-sm"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={
                  busy
                    ? "El coach está respondiendo…"
                    : "Escribí tu respuesta o pregunta…"
                }
                aria-label="Tu mensaje para el coach"
                disabled={ending}
              />
              {busy ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={stop}
                  aria-label="Detener respuesta"
                  className="shrink-0"
                >
                  <Square className="size-3.5" />
                  Detener
                </Button>
              ) : (
                <Button
                  type="submit"
                  disabled={!text.trim() || ending}
                  aria-label="Enviar"
                >
                  <Send className="size-4" />
                </Button>
              )}
              {showEnd && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || ending}
                  onClick={end}
                  className="shrink-0"
                >
                  Finalizar sesión
                </Button>
              )}
            </form>
          </div>
        )}
      </section>

      {/* Side panel: compact current objective + phase accordion; bounded height, own scroll. */}
      {!full && (
        <aside
          aria-label="Objetivo y ruta de aprendizaje"
          className="order-first space-y-3 lg:sticky lg:top-4 lg:order-none lg:max-h-[calc(100dvh-16.5rem)] lg:self-start lg:overflow-y-auto lg:overscroll-contain"
        >
          <Panel className="p-4">
            <div className="flex items-center justify-between gap-2">
              <PanelTitle>Objetivo actual</PanelTitle>
              {currentState && (
                <Pill
                  tone={
                    currentState === "completed"
                      ? "success"
                      : currentState === "in_progress"
                        ? "teal"
                        : "muted"
                  }
                >
                  {currentState === "completed"
                    ? "Completado"
                    : currentState === "in_progress"
                      ? "En curso"
                      : "Pendiente"}
                </Pill>
              )}
            </div>
            {session.activeObjective ? (
              <div className="mt-1 space-y-1 text-sm">
                <div className="font-medium">
                  <span className="text-teal mr-1.5 text-xs font-semibold">
                    {session.activeObjective.code}
                  </span>
                  {session.activeObjective.title}
                </div>
                {session.activeObjective.description && (
                  <p
                    className="text-muted-foreground line-clamp-3 text-xs"
                    title={session.activeObjective.description}
                  >
                    {session.activeObjective.description}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-muted-foreground text-xs">
                Sin objetivo activo.
              </p>
            )}
            {/* Small screens: the route is collapsed by default to give priority to the chat. */}
            <button
              type="button"
              aria-expanded={routeOpen}
              aria-controls={routeId}
              onClick={() => setRouteOpen((v) => !v)}
              className="text-teal focus-visible:ring-teal mt-3 flex w-full items-center justify-between rounded-lg text-xs font-semibold focus-visible:ring-2 focus-visible:outline-none lg:hidden"
            >
              {routeOpen ? "Ocultar mi ruta" : "Ver mi ruta de aprendizaje"} (
              {done}/{objectives.length})
              <ChevronDown
                aria-hidden
                className={cn(
                  "size-4 transition-transform",
                  routeOpen && "rotate-180",
                )}
              />
            </button>
          </Panel>
          <div
            id={routeId}
            className={cn("lg:block", routeOpen ? "block" : "hidden")}
          >
            <Panel className="max-h-[55dvh] overflow-y-auto overscroll-contain p-4 lg:max-h-none lg:overflow-visible">
              <LearningRoute
                phases={session.plan?.phases ?? []}
                objectives={objectives}
                currentObjectiveId={currentId}
              />
            </Panel>
          </div>
          {lastAction?.type === "ESCALATE_UNSUPPORTED_QUESTION" && (
            <Panel className="border-warning/40">
              <PanelTitle>Fuente no disponible</PanelTitle>
              <p className="text-muted-foreground text-xs">
                {lastAction.reason}
              </p>
            </Panel>
          )}
        </aside>
      )}
    </div>
  );
}

/**
 * One chat bubble. Memoized: while a reply streams only the streaming bubble changes identity,
 * so earlier messages (and their Markdown) are not re-parsed on every delta or keystroke.
 */
const MessageBubble = memo(function MessageBubble({
  m,
  busy,
  onRetry,
}: {
  m: ChatMessage;
  busy: boolean;
  onRetry?: (id: string) => void;
}) {
  return (
    <div
      key={m.id}
      className={cn(
        "max-w-[90%] rounded-2xl px-4 py-3 text-sm leading-relaxed",
        m.role === "user"
          ? "bg-teal text-primary-foreground ml-auto w-fit"
          : "bg-muted mr-auto",
        m.status === "sending" && "opacity-70",
        m.status === "failed" && "ring-destructive/60 ring-2",
      )}
      data-status={m.status}
    >
      {m.role === "coach" && m.status === "streaming" && !m.content ? (
        <span
          className="text-muted-foreground inline-flex items-center gap-2 text-xs"
          role="status"
        >
          <span className="inline-flex gap-1" aria-hidden>
            <span className="bg-muted-foreground/60 size-1.5 animate-bounce rounded-full [animation-delay:-0.2s]" />
            <span className="bg-muted-foreground/60 size-1.5 animate-bounce rounded-full [animation-delay:-0.1s]" />
            <span className="bg-muted-foreground/60 size-1.5 animate-bounce rounded-full" />
          </span>
          El coach está preparando la respuesta…
        </span>
      ) : m.role === "coach" ? (
        <Markdown text={m.content} />
      ) : (
        <div className="whitespace-pre-wrap">{m.content}</div>
      )}
      {m.status === "sending" && (
        <div className="mt-1 text-[10px] opacity-80">Enviando…</div>
      )}
      {m.status === "failed" && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
          <span>{m.error}</span>
          {m.retryable !== false && (
            <button
              type="button"
              onClick={() => onRetry?.(m.id)}
              disabled={busy}
              className="rounded-full bg-white/90 px-2.5 py-0.5 font-semibold text-teal hover:bg-white disabled:opacity-60"
            >
              Reintentar
            </button>
          )}
        </div>
      )}
      {m.status === "sent" &&
        Array.isArray(m.citations) &&
        m.citations.length > 0 && (
          <div className="mt-3 space-y-1.5 border-t border-black/10 pt-2 text-xs">
            <div className="font-semibold opacity-80">Fichas consultadas</div>
            {(
              m.citations as {
                cardId?: string;
                title?: string;
                excerpt?: string;
              }[]
            ).map((c, i) => (
              <details
                key={i}
                className="group rounded-lg bg-white/60 px-2 py-1.5"
              >
                <summary className="flex cursor-pointer list-none items-start gap-1.5">
                  <BookOpen aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  <span className="flex-1 font-medium">{c.title}</span>
                  <span className="text-teal shrink-0 text-[11px] group-open:hidden">
                    Ver
                  </span>
                </summary>
                {c.excerpt && (
                  <p className="mt-1.5 text-[12px] leading-relaxed whitespace-pre-wrap opacity-90">
                    {String(c.excerpt)}
                  </p>
                )}
                {c.cardId && (
                  <a
                    href={`/fichas/${c.cardId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-teal mt-1 inline-block text-[11px] font-semibold underline"
                  >
                    Abrir la ficha completa
                  </a>
                )}
              </details>
            ))}
          </div>
        )}
    </div>
  );
});
