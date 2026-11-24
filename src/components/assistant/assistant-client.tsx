"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { FileUp, History, MessageSquarePlus, Package, Paperclip, Send, SlidersHorizontal, Sparkles, Square, X } from "lucide-react";
import { type ChatMessage, chatReducer, createNdjsonParser, initChat } from "@/components/learning/coach-chat-state";
import { Markdown } from "@/components/learning/markdown";
import type { UploadLimits } from "@/components/import/upload-transport";
import { Pill } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  ACCEPTED_IMPORT_EXT,
  assistantTaskHref,
  type ArtifactView,
  type AssistantMessageDto,
  type AssistantTask,
  type ImportArtifactView,
  type ScenarioArtifactView,
} from "@/modules/assistant/contracts";
import type { TaskActionResult } from "@/app/(app)/gerente/asistente/actions";
import { ImportTaskForm, PlanTaskIntro, ProductCard, ProductTaskForm, ScenarioTaskIntro } from "./task-panels";
import { PlanCard } from "./plan-card";
import { formatBytes, newLocalId, registerFile } from "./file-registry";
import { ImportCard } from "./import-card";
import { ScenarioCard } from "./scenario-card";

type Attachment = { localId: string; name: string; size: number; type: string };
type MessageMeta = { attachments: Attachment[]; artifactIds: string[] };
type ConversationItem = { id: string; title: string; updatedAt: string };

const toChat = (m: AssistantMessageDto): Omit<ChatMessage, "status"> => ({
  id: m.id,
  role: m.role,
  content: m.content,
  createdAt: m.createdAt,
  action: { attachments: m.attachments, artifactIds: m.artifactIds } satisfies MessageMeta,
});

const metaOf = (m: ChatMessage): MessageMeta => {
  const a = m.action as Partial<MessageMeta> | undefined;
  return { attachments: a?.attachments ?? [], artifactIds: a?.artifactIds ?? [] };
};

export function AssistantClient({
  conversationId: initialId,
  title: initialTitle,
  messages,
  artifacts: initialArtifacts,
  conversations: initialConversations,
  scope,
  permissions,
  limits,
  task = null,
}: {
  /** Task opened from Escenarios / Conocimiento (?tarea=), resolved and validated by the server. */
  task?: AssistantTask | null;
  conversationId: string | null;
  title: string | null;
  messages: AssistantMessageDto[];
  artifacts: ArtifactView[];
  conversations: ConversationItem[];
  scope: { productName: string; marketName: string; marketCode: string };
  permissions: { scenario: boolean; import: boolean; product: boolean };
  limits: UploadLimits;
}) {
  const [conversationId, setConversationId] = useState<string | null>(initialId);
  /** Stable id for a new conversation + synchronous send guard (double click / repeated Enter). */
  const idRef = useRef<string | null>(initialId);
  const sendingRef = useRef(false);
  const [title, setTitle] = useState(initialTitle);
  const [chat, dispatch] = useReducer(chatReducer, messages.map(toChat), initChat);
  const [artifacts, setArtifacts] = useState<Record<string, ArtifactView>>(() =>
    Object.fromEntries(initialArtifacts.map((a) => [a.id, a])),
  );
  const [conversations, setConversations] = useState(initialConversations);
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [sentMeta, setSentMeta] = useState<Record<string, MessageMeta>>({});
  const [historyOpen, setHistoryOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const busy = chat.inFlight != null;

  // Keep the newest content in view while streaming.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.messages]);

  // Auto-grow composer.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  const updateArtifact = useCallback((v: ArtifactView) => setArtifacts((prev) => ({ ...prev, [v.id]: v })), []);
  /** Import cards whose transfer the manager already confirmed in a task form. */
  const [autoTransfer, setAutoTransfer] = useState<Set<string>>(() => new Set());

  const taskConversationId = () => (idRef.current ??= crypto.randomUUID());
  function onTaskDone(r: Extract<TaskActionResult, { ok: true }>) {
    idRef.current = r.conversationId;
    setConversationId(r.conversationId);
    for (const a of r.artifacts) updateArtifact(a);
    setAutoTransfer(new Set(r.artifacts.filter((a) => a.kind === "import").map((a) => a.id)));
    dispatch({ type: "sync", server: r.messages.map(toChat) });
    setTitle(r.title);
    setConversations((prev) => [{ id: r.conversationId, title: r.title, updatedAt: new Date().toISOString() }, ...prev.filter((c) => c.id !== r.conversationId)]);
    if (window.location.pathname !== `/gerente/asistente/${r.conversationId}`) {
      window.history.replaceState(null, "", `/gerente/asistente/${r.conversationId}`);
    }
  }

  // Show each card once, at the LAST message that touched it (its current state).
  const lastRef = useMemo(() => {
    const m = new Map<string, string>();
    for (const msg of chat.messages) for (const id of metaOf(msg).artifactIds) m.set(id, msg.id);
    return m;
  }, [chat.messages]);

  function addFiles(list: FileList | File[] | null) {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    const ok = files.filter((f) => ACCEPTED_IMPORT_EXT.some((e) => f.name.toLowerCase().endsWith(e)));
    if (ok.length < files.length) setNotice("Algunos archivos no tienen un formato admitido (PDF, DOCX, TXT, MD, PPTX, PNG, JPG o ZIP).");
    else setNotice(null);
    setAttachments((prev) => [
      ...prev,
      ...ok.map((f) => {
        const localId = newLocalId();
        registerFile(localId, f);
        return { localId, name: f.name, size: f.size, type: f.type || "application/octet-stream" };
      }),
    ]);
  }

  async function run(clientId: string, body: string, files: Attachment[]) {
    if (!idRef.current) idRef.current = crypto.randomUUID();
    const id = idRef.current;
    if (!conversationId) setConversationId(id);
    const controller = new AbortController();
    abortRef.current = controller;
    let finished = false;
    try {
      const res = await fetch(`/api/assistant/conversations/${id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientMessageId: clientId, text: body, attachments: files }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({}));
        dispatch({ type: "error", clientId, error: err.error ?? "No se pudo enviar", retryable: res.status >= 500, partialDiscarded: false });
        return;
      }
      const parser = createNdjsonParser((ev) => {
        if (ev.type === "user_message") {
          dispatch({ type: "ack", clientId });
          if (!initialId && window.location.pathname !== `/gerente/asistente/${id}`) {
            window.history.replaceState(null, "", `/gerente/asistente/${id}`);
          }
        } else if (ev.type === "delta") {
          dispatch({ type: "delta", clientId, text: String(ev.text ?? "") });
        } else if (ev.type === "done") {
          finished = true;
          const message = ev.message as AssistantMessageDto;
          for (const a of (ev.artifacts as ArtifactView[]) ?? []) updateArtifact(a);
          dispatch({ type: "done", clientId, message: toChat(message) });
          const t = String(ev.title ?? "");
          setTitle(t);
          setConversations((prev) => [
            { id, title: t, updatedAt: new Date().toISOString() },
            ...prev.filter((c) => c.id !== id),
          ]);
        } else if (ev.type === "error") {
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
        dispatch({ type: "error", clientId, error: "La conexión se cortó antes de terminar la respuesta.", retryable: true, partialDiscarded: true });
      }
    } catch {
      dispatch({
        type: "error",
        clientId,
        error: controller.signal.aborted ? "Respuesta detenida. Podés reintentar." : "Error de red. Tu mensaje no se perdió: reintentá.",
        retryable: true,
        partialDiscarded: true,
      });
    } finally {
      sendingRef.current = false;
      if (abortRef.current === controller) abortRef.current = null;
      input.current?.focus();
    }
  }

  function send(override?: string) {
    const body = (override ?? text).trim();
    if ((!body && attachments.length === 0) || busy || sendingRef.current) return;
    sendingRef.current = true;
    const clientId = crypto.randomUUID();
    const files = attachments;
    setSentMeta((m) => ({ ...m, [clientId]: { attachments: files, artifactIds: [] } }));
    setText("");
    setAttachments([]);
    dispatch({ type: "send", clientId, text: body || "(adjuntos)" });
    void run(clientId, body, files);
  }

  function retry(clientId: string) {
    const m = chat.messages.find((x) => x.id === clientId);
    if (!m || busy || sendingRef.current) return;
    sendingRef.current = true;
    dispatch({ type: "retry", clientId });
    void run(clientId, m.content === "(adjuntos)" ? "" : m.content, sentMeta[clientId]?.attachments ?? []);
  }

  const empty = chat.messages.length === 0;

  return (
    <div className="grid h-[calc(100dvh-7.5rem)] min-h-[420px] grid-cols-1 gap-4 lg:h-[calc(100dvh-9rem)] lg:grid-cols-[240px_minmax(0,1fr)]">
      {/* History */}
      <aside
        className={cn(
          "bg-card shadow-card flex min-h-0 flex-col rounded-2xl border p-3",
          historyOpen ? "fixed inset-x-3 top-16 bottom-3 z-40 lg:static" : "hidden lg:flex",
        )}
        aria-label="Historial de conversaciones"
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Conversaciones</h2>
          <button type="button" className="lg:hidden" onClick={() => setHistoryOpen(false)} aria-label="Cerrar historial">
            <X className="size-4" />
          </button>
        </div>
        <Link href="/gerente/asistente" className="hover:bg-muted mb-2 flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium">
          <MessageSquarePlus className="text-teal size-4" aria-hidden /> Nueva conversación
        </Link>
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {conversations.length === 0 && <li className="text-muted-foreground px-2 text-xs">Todavía no hay conversaciones.</li>}
          {conversations.map((c) => (
            <li key={c.id}>
              <Link
                href={`/gerente/asistente/${c.id}`}
                className={cn(
                  "block truncate rounded-lg px-2 py-1.5 text-sm",
                  c.id === conversationId ? "bg-teal-soft text-teal font-medium" : "hover:bg-muted",
                )}
                title={c.title}
              >
                {c.title}
              </Link>
            </li>
          ))}
        </ul>
      </aside>

      {/* Conversation */}
      <section className="flex min-h-0 flex-col" aria-label="Conversación con el Asistente">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              className="hover:bg-muted rounded-lg border p-1.5 lg:hidden"
              onClick={() => setHistoryOpen(true)}
              aria-label="Ver historial"
            >
              <History className="size-4" />
            </button>
            <h1 className="truncate text-lg font-semibold">{title && !empty ? title : "Asistente"}</h1>
          </div>
          <Pill tone="teal">
            {scope.productName} · {scope.marketName}
          </Pill>
        </div>

        <div
          ref={scroller}
          className="bg-card shadow-card min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain rounded-2xl border p-3 sm:p-5"
          aria-live="polite"
          aria-busy={busy}
        >
          {empty && task?.kind === "producto" ? (
            <ProductTaskForm task={task} conversationId={taskConversationId} onDone={onTaskDone} />
          ) : empty && (task?.kind === "material" || task?.kind === "fichas") ? (
            <ImportTaskForm task={task} conversationId={taskConversationId} onDone={onTaskDone} maxFileMb={limits.maxFileMb} />
          ) : empty && task?.kind === "plan" ? (
            <PlanTaskIntro task={task} conversationId={taskConversationId} onDone={onTaskDone} />
          ) : empty && task?.kind === "escenario" ? (
            <ScenarioTaskIntro
              task={task}
              onExample={(t) => {
                setText(t);
                input.current?.focus();
              }}
            />
          ) : empty ? (
            <div className="mx-auto flex max-w-xl flex-col items-center gap-4 py-8 text-center">
              <span className="bg-teal-soft text-teal grid size-11 place-items-center rounded-2xl">
                <Sparkles className="size-5" aria-hidden />
              </span>
              <div>
                <h2 className="text-lg font-semibold">¿Qué preparamos hoy?</h2>
                <p className="text-muted-foreground mt-1 text-sm">
                  Describí un escenario de roleplay o adjuntá documentación para que el pipeline genere propuestas de fichas.
                  Nada se guarda ni se procesa hasta que lo confirmes en la tarjeta.
                </p>
              </div>
              <div className="grid w-full gap-2 sm:grid-cols-3">
                {[
                  { kind: "escenario" as const, allowed: permissions.scenario, icon: SlidersHorizontal, title: "Crear escenario", desc: "Describí la visita; el Asistente arma la propuesta." },
                  { kind: "material" as const, allowed: permissions.import, icon: FileUp, title: "Cargar material", desc: "Archivos o un ZIP para generar propuestas de fichas." },
                  { kind: "producto" as const, allowed: permissions.product, icon: Package, title: "Agregar producto", desc: "Nombre y mercado del producto nuevo." },
                ].map((t) =>
                  t.allowed ? (
                    <a
                      key={t.kind}
                      href={assistantTaskHref(t.kind)}
                      className="hover:border-teal hover:bg-teal-soft/30 flex items-start gap-3 rounded-2xl border p-4 text-left transition-colors"
                    >
                      <t.icon className="text-teal mt-0.5 size-5 shrink-0" aria-hidden />
                      <span>
                        <span className="block text-sm font-semibold">{t.title}</span>
                        <span className="text-muted-foreground block text-xs">{t.desc}</span>
                      </span>
                    </a>
                  ) : null,
                )}
              </div>
            </div>
          ) : (
            chat.messages.map((m) => {
              const meta = m.role === "user" ? (sentMeta[m.id] ?? metaOf(m)) : metaOf(m);
              const cards = meta.artifactIds.filter((id) => lastRef.get(id) === m.id && artifacts[id]);
              const movedOn = meta.artifactIds.filter((id) => lastRef.get(id) !== m.id);
              return (
                <div key={m.id} className="space-y-2">
                  <Bubble m={m} attachments={meta.attachments} onRetry={retry} busy={busy} />
                  {movedOn.length > 0 && m.role !== "user" && (
                    <p className="text-muted-foreground pl-1 text-[11px]">La tarjeta se actualizó más abajo.</p>
                  )}
                  {cards.map((id) => {
                    const a = artifacts[id]!;
                    return a.kind === "scenario" ? (
                      <ScenarioCard key={id} view={a as ScenarioArtifactView} onChange={updateArtifact} />
                    ) : a.kind === "product" ? (
                      <ProductCard key={id} view={a} />
                    ) : a.kind === "plan" ? (
                      <PlanCard key={id} view={a} onChange={updateArtifact} />
                    ) : (
                      <ImportCard key={id} view={a as ImportArtifactView} onChange={updateArtifact} limits={limits} autoTransfer={autoTransfer.has(id)} />
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        {/* Composer: always visible at the bottom (also on mobile). */}
        <form
          className="bg-card shadow-card mt-3 shrink-0 rounded-2xl border p-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (permissions.import) addFiles(e.dataTransfer.files);
          }}
        >
          {attachments.length > 0 && (
            <ul className="mb-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto px-1" aria-label="Adjuntos">
              {attachments.map((a) => (
                <li key={a.localId} className="bg-muted inline-flex max-w-full items-center gap-1 rounded-full py-0.5 pr-1 pl-2.5 text-xs">
                  <span className="truncate">{a.name}</span>
                  <span className="text-muted-foreground shrink-0">{formatBytes(a.size)}</span>
                  <button
                    type="button"
                    className="hover:bg-background rounded-full p-0.5"
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.localId !== a.localId))}
                    aria-label={`Quitar ${a.name}`}
                  >
                    <X className="size-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {notice && <p className="text-warning mb-1 px-1 text-xs">{notice}</p>}
          <div className="flex items-end gap-1.5">
            <input
              ref={filePicker}
              type="file"
              multiple
              className="sr-only"
              accept={ACCEPTED_IMPORT_EXT.join(",")}
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0"
              disabled={!permissions.import}
              onClick={() => filePicker.current?.click()}
              aria-label="Adjuntar archivos"
              title={permissions.import ? "Adjuntar archivos o un ZIP" : "Sin permiso para importar documentos"}
            >
              <Paperclip className="size-4" />
            </Button>
            <textarea
              ref={input}
              value={text}
              rows={1}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Pedile al Asistente un escenario o adjuntá documentos…"
              aria-label="Mensaje para el Asistente"
              className="max-h-44 min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-sm outline-none"
            />
            {busy ? (
              <Button type="button" size="icon" variant="outline" className="shrink-0" onClick={() => abortRef.current?.abort()} aria-label="Detener">
                <Square className="size-3.5" />
              </Button>
            ) : (
              <Button type="submit" size="icon" className="shrink-0" disabled={!text.trim() && attachments.length === 0} aria-label="Enviar">
                <Send className="size-4" />
              </Button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}

function Bubble({
  m,
  attachments,
  onRetry,
  busy,
}: {
  m: ChatMessage;
  attachments: Attachment[];
  onRetry: (id: string) => void;
  busy: boolean;
}) {
  const user = m.role === "user";
  return (
    <div
      className={cn(
        "max-w-[92%] rounded-2xl px-4 py-3 text-sm leading-relaxed sm:max-w-[80%]",
        user ? "bg-teal text-primary-foreground ml-auto w-fit" : "bg-muted mr-auto",
        m.status === "sending" && "opacity-70",
        m.status === "failed" && "ring-destructive/60 ring-2",
      )}
      data-status={m.status}
    >
      {!user && m.status === "streaming" && !m.content ? (
        <span className="text-muted-foreground inline-flex items-center gap-2 text-xs" role="status">
          <span className="inline-flex gap-1" aria-hidden>
            <span className="bg-muted-foreground/60 size-1.5 animate-bounce rounded-full [animation-delay:-0.2s]" />
            <span className="bg-muted-foreground/60 size-1.5 animate-bounce rounded-full [animation-delay:-0.1s]" />
            <span className="bg-muted-foreground/60 size-1.5 animate-bounce rounded-full" />
          </span>
          Pensando…
        </span>
      ) : user ? (
        m.content !== "(adjuntos)" && <div className="whitespace-pre-wrap">{m.content}</div>
      ) : (
        <Markdown text={m.content} />
      )}
      {attachments.length > 0 && (
        <ul className={cn("flex flex-wrap gap-1", user && m.content !== "(adjuntos)" && "mt-2")}>
          {attachments.map((a) => (
            <li key={a.localId} className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[11px]">
              <Paperclip className="size-3" aria-hidden /> {a.name}
            </li>
          ))}
        </ul>
      )}
      {m.status === "sending" && <div className="mt-1 text-[10px] opacity-80">Enviando…</div>}
      {m.status === "failed" && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
          <span>{m.error}</span>
          {m.retryable !== false && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onRetry(m.id)}
              className="text-teal rounded-full bg-white/90 px-2.5 py-0.5 font-semibold hover:bg-white disabled:opacity-60"
            >
              Reintentar
            </button>
          )}
        </div>
      )}
    </div>
  );
}
