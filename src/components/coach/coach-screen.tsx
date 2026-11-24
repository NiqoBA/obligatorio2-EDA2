"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { memo, type ReactNode, useEffect, useReducer, useRef, useState, useTransition } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  History,
  Lock,
  MessageCircleQuestion,
  Plus,
  Send,
  ShieldCheck,
  Square,
  Stethoscope,
  Trash2,
  X,
} from "lucide-react";
import { deleteConsultChatAction } from "@/app/(app)/coach/actions";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { type ChatMessage, chatReducer, createNdjsonParser, initChat } from "@/components/learning/coach-chat-state";
import { Markdown } from "@/components/learning/markdown";
import { Button, buttonVariants } from "@/components/ui/button";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import type { ConsultAction, ConsultChatDetail, ConsultChatSummary } from "@/modules/learning/coach-consult";

/**
 * «Coach» — mobile first (a rep checks it right before or during a visit). One column on phones:
 * header (Conversaciones · Nuevo chat) + chat; conversations live in a sheet. Desktop adds a
 * conversation list on the left. Each answer: approved message to share (if any) → brief answer →
 * notices → sources.
 */
export function CoachScreen({ chats, chat, scopeLabel }: { chats: ConsultChatSummary[]; chat: ConsultChatDetail | null; scopeLabel: string }) {
  const router = useRouter();
  const [listOpen, setListOpen] = useState(false);
  const [text, setText] = useState("");
  const [chat$, dispatch] = useReducer(chatReducer, chat?.messages ?? [], (m) => initChat(m));
  const chatIdRef = useRef<string | null>(chat?.id ?? null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stick = useRef(true);
  const busy = chat$.inFlight != null;

  // Server data (after refresh) is authoritative (e.g. a withdrawn approved message).
  useEffect(() => {
    if (chat) dispatch({ type: "sync", server: chat.messages });
  }, [chat]);
  useEffect(() => () => abortRef.current?.abort(), []);

  // Follow the conversation while the reader is at the bottom: new messages, streamed text and the
  // final answer (approved message, notices and sources appear only when it completes).
  const last = chat$.messages.at(-1);
  const follow = `${chat$.messages.length}:${last?.id}:${last?.status}:${last?.content.length ?? 0}`;
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTo({ top: el.scrollHeight });
  }, [follow]);

  // Auto-grow the composer (1–5 lines).
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text]);

  async function run(chatId: string, clientId: string, body: string, created: boolean) {
    const controller = new AbortController();
    abortRef.current = controller;
    stick.current = true;
    let pending = "";
    let frame = 0;
    const flush = () => {
      frame = 0;
      if (pending) dispatch({ type: "delta", clientId, text: pending });
      pending = "";
    };
    let finished = false;
    let ok = false;
    try {
      const res = await fetch(`/api/coach/sessions/${chatId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // A new chat is created by this same request (its id is generated here, so a retry reuses it).
        body: JSON.stringify({ text: body, clientMessageId: clientId, ...(created ? { newConsult: true } : {}) }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        dispatch({ type: "error", clientId, error: err.error ?? "No se pudo enviar la pregunta.", retryable: res.status >= 500 || res.status === 409 });
        return;
      }
      const parser = createNdjsonParser((ev) => {
        if (ev.type === "user_message") dispatch({ type: "ack", clientId });
        else if (ev.type === "delta") {
          pending += String(ev.text ?? "");
          if (!frame) frame = requestAnimationFrame(flush);
        } else if (ev.type === "done") {
          if (frame) cancelAnimationFrame(frame);
          frame = 0;
          pending = "";
          finished = ok = true;
          dispatch({ type: "done", clientId, message: ev.message as Omit<ChatMessage, "status"> });
        } else if (ev.type === "error") {
          if (frame) cancelAnimationFrame(frame);
          frame = 0;
          finished = true;
          dispatch({ type: "error", clientId, error: String(ev.error ?? "Error"), retryable: !!ev.retryable, partialDiscarded: !!ev.partialDiscarded });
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
      if (!finished) dispatch({ type: "error", clientId, error: "La conexión se cortó antes de terminar la respuesta.", retryable: true, partialDiscarded: true });
    } catch {
      if (frame) cancelAnimationFrame(frame);
      dispatch({
        type: "error",
        clientId,
        error: controller.signal.aborted ? "Respuesta detenida. No se guardó." : "Error de red. Tu pregunta no se perdió.",
        retryable: true,
        partialDiscarded: true,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
    if (ok) {
      // A new chat gets its own URL (reopenable from «Conversaciones»); otherwise refresh the list.
      if (created) router.replace(routes.coach(chatId), { scroll: false });
      else router.refresh();
    }
  }

  async function send(msg?: string) {
    const body = (msg ?? text).trim();
    if (!body || busy) return;
    const clientId = crypto.randomUUID();
    setText("");
    dispatch({ type: "send", clientId, text: body });
    let id = chatIdRef.current;
    let created = false;
    if (!id) {
      id = chatIdRef.current = crypto.randomUUID();
      created = true;
    }
    void run(id, clientId, body, created);
  }

  function retry(clientId: string) {
    const m = chat$.messages.find((x) => x.id === clientId);
    if (!m || busy) return;
    dispatch({ type: "retry", clientId });
    const id = chatIdRef.current;
    if (id) void run(id, clientId, m.content, !chat);
    else {
      dispatch({ type: "error", clientId, error: "Volvé a enviar la pregunta.", retryable: false });
    }
  }

  function fill(t: string) {
    setText(t);
    requestAnimationFrame(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(t.length, t.length);
    });
  }

  const lastCoach = chat$.messages.filter((m) => m.role === "coach" && m.status === "sent").at(-1);
  const followUps = !busy ? ((lastCoach?.action as ConsultAction | null)?.followUps ?? []) : [];
  const product = scopeLabel.split(" · ")[0] ?? "el producto";

  return (
    <div className="flex h-[calc(100dvh-49px)] lg:h-dvh" data-coach>
      {/* Desktop: conversations on the left. */}
      <aside className="bg-card hidden w-72 shrink-0 flex-col border-r lg:flex" aria-label="Conversaciones">
        <ConversationList chats={chats} currentId={chat?.id ?? null} />
      </aside>

      <section className="flex min-w-0 flex-1 flex-col" aria-label="Chat con el Coach">
        <header className="bg-background/95 flex items-center gap-2 border-b px-3 py-2 sm:px-4">
          <Button type="button" variant="ghost" size="sm" className="lg:hidden" onClick={() => setListOpen(true)} data-open-conversations>
            <History className="size-4" /> Conversaciones
          </Button>
          <div className="min-w-0 flex-1 lg:flex lg:items-baseline lg:gap-3">
            <h1 className="hidden text-base font-semibold lg:block">Coach</h1>
            <p className="text-muted-foreground truncate text-center text-xs lg:text-left" data-scope>
              {scopeLabel}
            </p>
          </div>
          <Link href={routes.coach()} className={buttonVariants({ variant: "outline", size: "sm" })} data-new-chat>
            <Plus className="size-4" /> Nuevo chat
          </Link>
        </header>

        <div ref={scroller} onScroll={() => {
          const el = scroller.current;
          if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6" aria-live="polite" aria-busy={busy} data-coach-messages>
          <div className="mx-auto max-w-2xl space-y-4">
            {chat$.messages.length === 0 && <Welcome product={product} scopeLabel={scopeLabel} onPick={fill} />}
            {chat$.messages.map((m) => (
              <Bubble key={m.id} m={m} scopeLabel={scopeLabel} onRetry={m.status === "failed" ? retry : undefined} busy={busy} />
            ))}
          </div>
        </div>

        <div className="bg-background shrink-0 border-t px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-6">
          <div className="mx-auto max-w-2xl space-y-2">
            {followUps.length > 0 && (
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" data-follow-ups>
                {followUps.map((f) => (
                  <button key={f} type="button" onClick={() => void send(f)} className="bg-muted hover:bg-muted/70 shrink-0 rounded-full px-3 py-1.5 text-xs">
                    {f}
                  </button>
                ))}
              </div>
            )}
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <textarea
                ref={input}
                rows={1}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
                enterKeyHint="send"
                placeholder={busy ? "El Coach está respondiendo…" : "Escribí tu pregunta…"}
                aria-label="Tu pregunta para el Coach"
                className="border-input bg-background min-h-11 min-w-0 flex-1 resize-none rounded-2xl border px-3.5 py-2.5 text-base leading-snug sm:text-sm"
                data-coach-input
              />
              {busy ? (
                <Button type="button" variant="outline" className="size-11 shrink-0 rounded-full p-0" onClick={() => abortRef.current?.abort()} aria-label="Detener respuesta">
                  <Square className="size-4" />
                </Button>
              ) : (
                <Button type="submit" className="size-11 shrink-0 rounded-full p-0" disabled={!text.trim()} aria-label="Enviar" data-coach-send>
                  <Send className="size-4" />
                </Button>
              )}
            </form>
            <p className="text-muted-foreground flex items-center gap-1.5 text-[11px] leading-tight">
              <Lock className="size-3 shrink-0" aria-hidden />
              Sin datos personales · No resuelve casos individuales · No cambia tu progreso
            </p>
          </div>
        </div>
      </section>

      {/* Mobile: conversations in a sheet. */}
      {listOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Conversaciones">
          <div className="bg-foreground/40 absolute inset-0" onClick={() => setListOpen(false)} />
          <div className="bg-card absolute inset-y-0 left-0 flex w-[min(20rem,88vw)] flex-col shadow-xl">
            <button type="button" aria-label="Cerrar conversaciones" onClick={() => setListOpen(false)} className="text-muted-foreground absolute top-3 right-3 grid size-9 place-items-center rounded-full">
              <X className="size-5" />
            </button>
            <ConversationList chats={chats} currentId={chat?.id ?? null} onNavigate={() => setListOpen(false)} />
          </div>
        </div>
      )}
    </div>
  );
}

function ConversationList({ chats, currentId, onNavigate }: { chats: ConsultChatSummary[]; currentId: string | null; onNavigate?: () => void }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState<ConsultChatSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const remove = (c: ConsultChatSummary) =>
    start(async () => {
      const res = await deleteConsultChatAction(c.id);
      if (res.error) {
        setError(res.error);
        return;
      }
      setConfirming(null);
      // The open conversation no longer exists: go to a new chat. Otherwise the list refreshes.
      if (c.id === currentId) router.replace(routes.coach(), { scroll: false });
      else router.refresh();
    });
  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3 pr-14 lg:pr-4">
        <h2 className="text-sm font-semibold">Conversaciones</h2>
        <Link href={routes.coach()} onClick={onNavigate} className="text-teal hidden items-center gap-1 text-xs font-semibold lg:inline-flex">
          <Plus className="size-3.5" /> Nuevo
        </Link>
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto p-2" data-conversation-list>
        <Link
          href={routes.coach()}
          onClick={onNavigate}
          className={cn("mb-1 flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium lg:hidden", currentId == null ? "bg-teal/10 text-teal" : "hover:bg-muted")}
        >
          <Plus className="size-4" /> Nuevo chat
        </Link>
        {chats.length === 0 && <p className="text-muted-foreground px-3 py-4 text-xs">Tus conversaciones aparecen acá. Solo vos las ves.</p>}
        {chats.map((c) => (
          <div key={c.id} className="group relative">
            <Link
              href={routes.coach(c.id)}
              onClick={onNavigate}
              aria-current={c.id === currentId ? "page" : undefined}
              className={cn("block rounded-lg py-2.5 pr-11 pl-3 text-sm", c.id === currentId ? "bg-teal/10 text-teal font-medium" : "hover:bg-muted")}
              data-conversation={c.id}
            >
              <span className="line-clamp-2">{c.title}</span>
              <span className="text-muted-foreground mt-0.5 block text-[11px]">{when(c.lastMessageAt)}</span>
            </Link>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setConfirming(c);
              }}
              aria-label={`Eliminar conversación: ${c.title}`}
              title="Eliminar conversación"
              className={cn(
                "text-muted-foreground hover:text-destructive hover:bg-muted focus-visible:ring-ring absolute top-1.5 right-1.5 flex size-8 items-center justify-center rounded-md outline-none focus-visible:ring-2",
                // Touch: always visible. Desktop: on hover/focus, and on the open conversation.
                c.id === currentId ? "" : "lg:opacity-0 lg:group-hover:opacity-100 lg:focus-visible:opacity-100",
              )}
              data-delete-conversation={c.id}
            >
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
      </nav>
      <Dialog open={confirming != null} onOpenChange={(open) => !open && !pending && setConfirming(null)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>¿Eliminar esta conversación?</DialogTitle>
            <DialogDescription>
              Se borran tus preguntas y las respuestas del Coach de «{confirming?.title}». No se puede deshacer.
            </DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(null)} disabled={pending}>
              Cancelar
            </Button>
            <Button variant="destructive" onClick={() => confirming && remove(confirming)} disabled={pending} data-confirm-delete>
              {pending ? "Eliminando…" : "Eliminar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function when(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? `Hoy, ${d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}`
    : d.toLocaleDateString("es-MX", { day: "numeric", month: "short" });
}

function Welcome({ product, scopeLabel, onPick }: { product: string; scopeLabel: string; onPick: (t: string) => void }) {
  const examples = [`¿Qué es ${product} en pocas palabras?`, "¿Qué le puedo decir a la doctora sobre ", "¿Cómo es el proceso para enviar una muestra?"];
  return (
    <div className="py-6 text-center sm:py-10" data-coach-welcome>
      <span className="bg-teal-soft text-teal mx-auto grid size-12 place-items-center rounded-full">
        <MessageCircleQuestion className="size-6" />
      </span>
      <h2 className="mt-3 text-lg font-semibold">¿En qué te ayudo?</h2>
      <p className="text-muted-foreground mx-auto mt-1 max-w-sm text-sm">Respuestas breves con las fichas y los mensajes aprobados para {scopeLabel}.</p>
      <div className="mx-auto mt-5 flex max-w-sm flex-col gap-2">
        {examples.map((e) => (
          <button key={e} type="button" onClick={() => onPick(e)} className="bg-card hover:bg-muted min-h-11 rounded-xl border px-4 py-2 text-left text-sm">
            {e.endsWith(" ") ? `${e}…?` : e}
          </button>
        ))}
      </div>
    </div>
  );
}

const Bubble = memo(function Bubble({ m, scopeLabel, onRetry, busy }: { m: ChatMessage; scopeLabel: string; onRetry?: (id: string) => void; busy: boolean }) {
  if (m.role === "user") {
    return (
      <div className={cn("bg-teal text-primary-foreground ml-auto w-fit max-w-[88%] rounded-2xl rounded-br-md px-4 py-2.5 text-sm whitespace-pre-wrap", m.status === "sending" && "opacity-70", m.status === "failed" && "ring-destructive/60 ring-2")} data-status={m.status}>
        {m.content}
        {m.status === "failed" && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
            <span>{m.error}</span>
            {m.retryable !== false && onRetry && (
              <button type="button" onClick={() => onRetry(m.id)} disabled={busy} className="text-teal rounded-full bg-white/90 px-2.5 py-0.5 font-semibold disabled:opacity-60">
                Reintentar
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  if (m.status === "streaming" && !m.content) {
    return (
      <div className="bg-muted text-muted-foreground mr-auto inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-xs" role="status">
        <span className="inline-flex gap-1" aria-hidden>
          <span className="bg-muted-foreground/60 size-1.5 rounded-full motion-safe:animate-bounce [animation-delay:-0.2s]" />
          <span className="bg-muted-foreground/60 size-1.5 rounded-full motion-safe:animate-bounce [animation-delay:-0.1s]" />
          <span className="bg-muted-foreground/60 size-1.5 rounded-full motion-safe:animate-bounce" />
        </span>
        Buscando en las fichas aprobadas…
      </div>
    );
  }
  const a = (m.status === "sent" ? (m.action as ConsultAction | null) : null) ?? null;
  const consult = a?.type === "CONSULT_ANSWER" ? a : null;
  const sources = m.status === "sent" && Array.isArray(m.citations) ? (m.citations as { cardId?: string; title?: string; excerpt?: string; internalUse?: boolean }[]) : [];
  const internal = consult?.intent === "what_to_say";
  return (
    <article className="mr-auto max-w-[94%] space-y-2.5" data-coach-answer data-status={consult?.status ?? m.status}>
      {consult?.shareClaims.map((c) => <ShareBlock key={c.id} c={c} />)}
      {/* Same slot as an approved message: the reader sees first whether there is one to share. */}
      {consult?.noShareableMessage && (
        <Notice tone="warn" icon={<AlertTriangle className="size-4" />} data="no-shareable">
          No hay un mensaje aprobado para compartir sobre esto en {scopeLabel}. No improvisés uno: consultalo con tu gerente.
        </Notice>
      )}
      {m.content.trim() && (
        <div className="bg-muted rounded-2xl rounded-bl-md px-4 py-3 text-sm leading-relaxed">
          {internal && (
            <p className="text-muted-foreground mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase" data-internal-label>
              <Lock className="size-3" aria-hidden /> Uso interno · no es un mensaje para la doctora
            </p>
          )}
          <Markdown text={m.content} />
        </div>
      )}
      {consult?.status === "no_support" && !consult.noShareableMessage && (
        <Notice tone="warn" icon={<AlertTriangle className="size-4" />} data="no-support">
          Sin respaldo aprobado en {scopeLabel}. No lo usés con el cliente: consultalo con tu gerente antes de responder.
        </Notice>
      )}
      {consult?.status === "patient_case" && (
        <Notice tone="info" icon={<Stethoscope className="size-4" />} data="patient-case">
          El Coach no resuelve casos individuales ni necesita datos personales de terceros.
        </Notice>
      )}
      {sources.length > 0 && <Sources sources={sources} />}
    </article>
  );
});

function ShareBlock({ c }: { c: ConsultAction["shareClaims"][number] }) {
  const [copied, setCopied] = useState(false);
  if (!c.current) {
    return (
      <Notice tone="warn" icon={<AlertTriangle className="size-4" />} data="claim-withdrawn">
        El mensaje aprobado que se mostró acá ({c.claimCode}) ya no está vigente. No lo usés.
      </Notice>
    );
  }
  return (
    <div className="border-teal/40 bg-teal/5 rounded-2xl border-2 px-4 py-3" data-share-claim={c.claimCode}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="text-teal flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase">
          <ShieldCheck className="size-3.5" aria-hidden /> Mensaje aprobado para compartir
        </p>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(c.exactText).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="text-teal inline-flex min-h-8 items-center gap-1 rounded-full px-2 text-xs font-semibold"
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copiado" : "Copiar"}
        </button>
      </div>
      <p className="text-sm leading-relaxed font-medium">«{c.exactText}»</p>
      {c.allowedContext && <p className="text-muted-foreground mt-2 text-xs"><span className="font-semibold">Cuándo usarlo:</span> {c.allowedContext}</p>}
      {c.mandatoryLimitations && <p className="text-muted-foreground mt-1 text-xs"><span className="font-semibold">Limitación obligatoria:</span> {c.mandatoryLimitations}</p>}
      <p className="text-muted-foreground mt-1.5 text-[11px]">Texto exacto aprobado ({c.claimCode}). No lo parafraseés.</p>
    </div>
  );
}

function Notice({ tone, icon, children, data }: { tone: "warn" | "info"; icon: ReactNode; children: ReactNode; data: string }) {
  return (
    <div className={cn("flex gap-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed", tone === "warn" ? "bg-warning-soft" : "bg-card border")} role="note" data-notice={data}>
      <span className={cn("mt-0.5 shrink-0", tone === "warn" ? "text-warning" : "text-navy")}>{icon}</span>
      <span className="text-foreground">{children}</span>
    </div>
  );
}

function Sources({ sources }: { sources: { cardId?: string; title?: string; excerpt?: string; internalUse?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="text-xs" data-sources>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="text-muted-foreground hover:text-foreground inline-flex min-h-8 items-center gap-1.5 font-semibold">
        <BookOpen className="size-3.5" aria-hidden /> Fuentes ({sources.length})
        <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {!open && <p className="text-muted-foreground line-clamp-1 pl-5">{sources.map((s) => s.title).join(" · ")}</p>}
      {open && (
        <ul className="mt-1 space-y-1.5">
          {sources.map((s, i) => (
            <li key={s.cardId ?? i} className="bg-card rounded-lg border px-3 py-2">
              <p className="font-medium">
                {s.title}
                {s.internalUse && <span className="text-muted-foreground ml-1.5 font-normal">· uso interno</span>}
              </p>
              {s.excerpt && <p className="text-muted-foreground mt-1 line-clamp-4 whitespace-pre-wrap">{s.excerpt}</p>}
              {s.cardId && (
                <a href={routes.card(s.cardId)} target="_blank" rel="noreferrer" className="text-teal mt-1 inline-block font-semibold underline">
                  Abrir la ficha
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
