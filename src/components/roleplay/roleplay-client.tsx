"use client";

import { useEffect, useReducer, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Circle, Loader2, MessageSquareText, Mic, Pause, Play, Send, Square } from "lucide-react";
import {
  hintPauseAction,
  hintResumeAction,
  pauseRoleplayAction,
  resumeRoleplayAction,
  sayRoleplayAction,
} from "@/app/(app)/roleplay-actions";
import { Panel, PanelTitle, Pill } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { createNdjsonParser } from "@/components/learning/coach-chat-state";
import {
  FINISH_STAGES,
  type FinishStageKey,
  initialRoleplayUi,
  isBusy,
  roleplayUiReducer,
  stageStatus,
} from "./roleplay-ui-state";
import { VoicePanel } from "./voice-panel";

type Msg = {
  id: string;
  turnIndex: number;
  speaker: string;
  content: string;
  assisted: boolean;
  modality?: string;
  voiceMeta?: {
    itemId?: string;
    interrupted: boolean;
    incomplete: boolean;
    uncertainTerms: { term: string; heard: string; ambiguous: boolean; note: string }[];
  } | null;
  createdAt: Date | string;
};

type Session = {
  id: string;
  status: string;
  mode: string;
  isDemo: boolean;
  hintPaused: boolean;
  physicianState: {
    interest: number;
    trust: number;
    comprehension: number;
    nextStepWillingness: number;
    attitude: string;
    activeObjectionCount: number;
    resolvedObjectionCount: number;
    objectionStatus?: {
      pending: number;
      partiallyAddressed: number;
      resolved: number;
      reopened: number;
      needsEvidence: number;
    };
  };
  scenario: {
    voice?: { enabled: boolean; available: boolean; voice: string | null };
    public: {
      physicianDisplayName: string;
      physicianInitials: string;
      specialty: string;
      visitObjective: string;
      consultationContext: string;
      explicitNeeds: string[];
      estimatedMinutes: number;
    };
  };
  messages: Msg[];
  evaluation: null | {
    overallScore: number | null;
    scoreBreakdown: {
      definitiveScore: number | null;
      partialWeighted: number | null;
      comparable: boolean;
      evaluatedKeys: string[];
      incompleteKeys: string[];
      incompleteReasons: { key: string; reason: string }[];
      hasMandatoryIncomplete: boolean;
    } | null;
    dimensionScores: {
      key: string;
      label: string;
      score: number | null;
      result: string;
      criterionStatus?: string;
      incompleteReason?: string | null;
      opportunityPresent?: boolean;
      sourceAvailable?: boolean;
      evidence: { turnIndex: number; excerpt: string; note: string }[];
      whatMet: string;
      whatMissing: string;
    }[];
    strengths: string[];
    weaknesses: string[];
    feedback: {
      kind: string;
      text: string;
      turnIndex: number | null;
      excerpt: string | null;
      dimensionKey: string | null;
    }[];
    knowledgeAvailability: {
      approvedCardCount: number;
      approvedClaimCount: number;
      limitations: string[];
      sufficientForFullReadiness: boolean;
      sourceUnavailableDimensions: string[];
    } | null;
    commercialOutcome: {
      code: string;
      label: string;
      alignedWithScenario: boolean;
      dependsOn: string[];
      note: string;
    } | null;
    objectionsHandled: string[];
    objectionsPending: string[];
    criticalErrors: { key: string; turnIndex: number; excerpt: string; note: string }[];
    complianceGate: string;
    readinessProvisional: string;
    visitSummary: string | null;
    observableOutcome: string | null;
    coachRecommendations: { objectiveId?: string; objectiveTitle?: string; reason: string }[];
  };
};

/** Display text for the simulated physician's attitude (stored as an internal code). */
const ATTITUDE: Record<string, string> = {
  receptive: "Con apertura",
  neutral: "Neutral",
  skeptical: "Con escepticismo",
  resistant: "Con resistencia",
  hostile: "Hostil",
};

type UiPhase = "active" | "result" | "paused";
type Modality = "choose" | "chat" | "voice";

const noopSubscribe = () => () => undefined;

/** False in the server HTML and until React hydrates the page; true once client handlers exist. */
function useHydrated(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}

export function RoleplayWorkspace({ session, hintText }: { session: Session; hintText?: string }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [text, setText] = useState("");
  const [pending, startTransition] = useTransition();
  const [phase, setPhase] = useState<UiPhase>(
    session.status === "completed" ? "result" : session.status === "paused" || session.hintPaused ? "paused" : "active",
  );
  const [ui, dispatch] = useReducer(roleplayUiReducer, initialRoleplayUi);
  // Synchronous guard against double clicks / Ctrl+Enter repeats before React re-renders.
  const inFlight = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);
  const voice = session.scenario.voice;
  const voiceOffered = !!voice?.enabled && session.status === "active" && !session.hintPaused;
  // The representative chooses the modality at the start; later they can still switch.
  const [modality, setModality] = useState<Modality>(() =>
    voiceOffered && !session.messages.some((m) => m.speaker === "representative") ? "choose" : "chat",
  );
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshSoon = () => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => router.refresh(), 600);
  };
  useEffect(() => () => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
  }, []);
  // Coming back from voice: focus the composer and keep it above the on-screen keyboard.
  const composer = useRef<HTMLTextAreaElement>(null);
  const focusComposerSoon = () => {
    setTimeout(() => {
      const el = composer.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 80);
  };
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    const keepVisible = () => {
      const el = composer.current;
      if (el && document.activeElement === el) el.scrollIntoView({ block: "center" });
    };
    vv.addEventListener("resize", keepVisible);
    return () => vv.removeEventListener("resize", keepVisible);
  }, []);

  // The server transcript caught up: drop the optimistic bubble.
  useEffect(() => {
    dispatch({ type: "transcript", messageCount: session.messages.length });
  }, [session.messages.length]);

  // Follow the conversation while it is live. A finished visit opens on the report instead,
  // so never yank the page down to the transcript.
  const live = session.status !== "completed";
  useEffect(() => {
    if (live) bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [session.messages.length, live, ui.pending]);

  const busy = isBusy(ui) || pending;
  const pub = session.scenario.public;
  const canChat = session.status === "active" && !session.hintPaused && !busy;

  async function send() {
    const body = text.trim();
    if (!body || !canChat || inFlight.current) return;
    inFlight.current = true;
    dispatch({ type: "send", text: body, messageCount: session.messages.length });
    setText("");
    try {
      const fd = new FormData();
      fd.set("sessionId", session.id);
      fd.set("text", body);
      const res = await sayRoleplayAction({}, fd);
      if (res.error) {
        dispatch({ type: "send_failed", error: res.error });
        setText(body); // never lose what the representative wrote
      } else {
        dispatch({ type: "send_ok" });
        router.refresh();
      }
    } catch {
      dispatch({ type: "send_failed", error: "Error de red. Tu mensaje no se envió." });
      setText(body);
    } finally {
      inFlight.current = false;
    }
  }

  async function finish() {
    if (inFlight.current || isBusy(ui)) return;
    inFlight.current = true;
    dispatch({ type: "finish_start" });
    try {
      const res = await fetch(`/api/roleplay/sessions/${session.id}/finish`, { method: "POST" });
      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        dispatch({ type: "finish_failed", error: err.error ?? "No se pudo finalizar la visita." });
        return;
      }
      let settled = false;
      const parser = createNdjsonParser((ev) => {
        if (ev.type === "stage") {
          dispatch({
            type: "finish_stage",
            stage: ev.stage as FinishStageKey,
            fragments: typeof ev.fragments === "number" ? ev.fragments : undefined,
          });
        } else if (ev.type === "done") {
          settled = true;
          dispatch({ type: "finish_done" });
          setPhase("result");
          router.refresh();
        } else if (ev.type === "error") {
          settled = true;
          dispatch({ type: "finish_failed", error: String(ev.error ?? "No se pudo completar la evaluación.") });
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
      if (!settled) {
        dispatch({ type: "finish_failed", error: "Se cortó la conexión. Si la evaluación terminó, la verás al recargar." });
        router.refresh();
      }
    } catch {
      dispatch({ type: "finish_failed", error: "Error de red al finalizar. Tu conversación está guardada." });
    } finally {
      inFlight.current = false;
    }
  }

  function run(action: typeof pauseRoleplayAction, next: UiPhase) {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("sessionId", session.id);
      if (hintText) fd.set("hint", hintText);
      await action({}, fd);
      setPhase(next);
      router.refresh();
    });
  }

  const statusPill =
    ui.finish.status === "running"
      ? { tone: "warning" as const, text: "Analizando la visita…" }
      : ui.pending
        ? { tone: "warning" as const, text: "El cliente está respondiendo…" }
        : ui.finish.status === "error" || ui.sendError
          ? { tone: "danger" as const, text: "Error recuperable" }
          : phase === "result"
            ? { tone: "success" as const, text: "Resultado disponible" }
            : phase === "paused"
              ? { tone: "muted" as const, text: "Pausada" }
              : { tone: "muted" as const, text: "Conversación activa" };
  const objections = session.physicianState.objectionStatus;

  const headerPills = (
  <div className="flex flex-wrap items-center gap-2">
    <Pill tone="teal">{pub.physicianDisplayName}</Pill>
    <Pill tone="muted">{pub.specialty}</Pill>
    <Pill tone={session.mode === "evaluated" ? "warning" : "info"}>
      {session.mode === "evaluated" ? "Evaluada" : "Práctica"}
    </Pill>
    {session.isDemo && <Pill tone="warning">Demo</Pill>}
    <Pill tone={statusPill.tone}>{statusPill.text}</Pill>
  </div>
  );
  const sidePanels = (
    <>
        <Panel>
          <PanelTitle>Briefing (público)</PanelTitle>
          <p className="text-muted-foreground text-xs leading-relaxed">{pub.consultationContext}</p>
          <p className="mt-2 text-sm font-medium">Objetivo</p>
          <p className="text-muted-foreground text-xs">{pub.visitObjective}</p>
          {pub.explicitNeeds?.length > 0 && (
            <ul className="text-muted-foreground mt-2 list-inside list-disc text-xs">
              {pub.explicitNeeds.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <p className="text-muted-foreground mt-2 text-[11px]">
            ~{pub.estimatedMinutes} min · {voice?.enabled ? (voice.available ? "chat o voz" : "voz aún no habilitada") : "solo chat"}
          </p>
        </Panel>

        <Panel>
          <PanelTitle>Señales del cliente</PanelTitle>
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <dt className="text-muted-foreground">Interés</dt>
              <dd className="font-semibold">{Math.round(session.physicianState.interest * 100)}%</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Confianza</dt>
              <dd className="font-semibold">{Math.round(session.physicianState.trust * 100)}%</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Comprensión</dt>
              <dd className="font-semibold">{Math.round(session.physicianState.comprehension * 100)}%</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Actitud</dt>
              <dd className="font-semibold">{ATTITUDE[session.physicianState.attitude] ?? "Sin dato"}</dd>
            </div>
          </dl>
          {objections ? (
            <div className="mt-3 border-t pt-2">
              <p className="text-muted-foreground mb-1 text-[11px] font-semibold">Preocupaciones del cliente</p>
              <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px]">
                <dt className="text-muted-foreground">Sin abordar</dt>
                <dd className="font-semibold">{objections.pending}</dd>
                <dt className="text-muted-foreground">Abordadas en parte</dt>
                <dd className="font-semibold">{objections.partiallyAddressed}</dd>
                <dt className="text-muted-foreground">Resueltas</dt>
                <dd className="font-semibold">{objections.resolved}</dd>
                <dt className="text-muted-foreground">Reabiertas</dt>
                <dd className="font-semibold">{objections.reopened}</dd>
              </dl>
              {objections.needsEvidence > 0 && (
                <p className="text-muted-foreground mt-1 text-[11px]">
                  {objections.needsEvidence === 1
                    ? "1 espera documentación para considerarse resuelta."
                    : `${objections.needsEvidence} esperan documentación para considerarse resueltas.`}
                </p>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground mt-2 text-[11px]">
              Objeciones activas: {session.physicianState.activeObjectionCount} · resueltas:{" "}
              {session.physicianState.resolvedObjectionCount}
            </p>
          )}
        </Panel>
    </>
  );

  // «Roleplay por voz»: the call and the live transcript take the whole width; the briefing and the
  // physician signals move below. Same session, same turns, same finish.
  if (session.status !== "completed" && modality === "voice") {
    return (
      <div className="space-y-5" data-voice-layout>
        {headerPills}
        <VoicePanel
          sessionId={session.id}
          physicianName={pub.physicianDisplayName}
          physicianInitials={pub.physicianInitials}
          physicianSpecialty={pub.specialty}
          stored={session.messages}
          disabled={busy}
          onCommitted={refreshSoon}
          onSwitchToChat={() => {
            setModality("chat");
            focusComposerSoon();
            router.refresh();
          }}
          onFinish={() => {
            setModality("chat");
            void finish();
          }}
        />
        <div className="grid gap-4 md:grid-cols-2">{sidePanels}</div>
      </div>
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_300px]">
      <div className="flex min-h-[60vh] flex-col gap-3">
        {headerPills}

        {session.hintPaused && (
          <Panel className="border-warning/40 bg-warning-soft/40 space-y-2">
            <PanelTitle>Pausa de pista (práctica)</PanelTitle>
            <p className="text-sm">
              Esto <strong>no</strong> lo dijo el cliente. Revisá el objetivo: {pub.visitObjective}
            </p>
            <Button type="button" size="sm" onClick={() => run(hintResumeAction, "active")} disabled={busy}>
              Reanudar visita
            </Button>
          </Panel>
        )}

        <div className="bg-card shadow-card flex-1 space-y-3 overflow-y-auto rounded-2xl border p-4" aria-live="polite">
          {session.messages.map((m) => (
            <div
              key={m.id}
              id={`turno-${m.turnIndex}`}
              className={cn(
                "target:ring-teal max-w-[92%] scroll-mt-24 rounded-2xl px-4 py-3 text-sm leading-relaxed target:ring-2",
                m.speaker === "representative" ? "bg-teal text-primary-foreground ml-auto" : "bg-muted mr-auto",
                m.assisted && "opacity-90",
              )}
            >
              <div className="mb-1 text-[10px] font-semibold tracking-wide uppercase opacity-70">
                {m.speaker === "physician" ? pub.physicianInitials : m.speaker === "system" ? "Sistema" : "Vos"}
                {m.assisted ? " · asistido" : ""} · turno {m.turnIndex}
                {m.modality === "voice" && (
                  <span className="ml-1 inline-flex items-center gap-0.5" title="Dicho por voz (transcripción)">
                    · <Mic className="inline size-3" aria-hidden /> voz
                  </span>
                )}
                {m.voiceMeta?.interrupted ? " · interrumpido" : m.voiceMeta?.incomplete ? " · incompleto" : ""}
              </div>
              <div className="whitespace-pre-wrap">{m.content}</div>
              {m.voiceMeta?.uncertainTerms?.some((t) => t.ambiguous) && (
                <p className="mt-1 flex items-start gap-1 text-[11px] opacity-80">
                  <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
                  Transcripción dudosa:{" "}
                  {m.voiceMeta.uncertainTerms
                    .filter((t) => t.ambiguous)
                    .map((t) => `«${t.heard}» (${t.term})`)
                    .join(", ")}
                  . Lo que dependa de esto no se verifica.
                </p>
              )}
            </div>
          ))}
          {ui.pending && (
            <>
              <div className="bg-teal text-primary-foreground ml-auto max-w-[92%] rounded-2xl px-4 py-3 text-sm leading-relaxed opacity-80">
                <div className="mb-1 text-[10px] font-semibold tracking-wide uppercase opacity-70">
                  Vos · {ui.pending.status === "sending" ? "enviando…" : "enviado"}
                </div>
                <div className="whitespace-pre-wrap">{ui.pending.text}</div>
              </div>
              <div className="text-muted-foreground flex items-center gap-2 text-sm" role="status">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                {pub.physicianDisplayName} está respondiendo…
              </div>
            </>
          )}
          {ui.sendError && (
            <p className="bg-destructive-soft text-destructive rounded-xl px-3 py-2 text-sm" role="alert">
              {ui.sendError.message} Tu texto quedó en el cuadro para reintentar.
            </p>
          )}
          <div ref={bottom} />
        </div>

        {ui.finish.status !== "idle" && ui.finish.status !== "done" && (
          <Panel className="space-y-3" aria-live="polite">
            <PanelTitle>
              {ui.finish.status === "error" ? "No se pudo completar la evaluación" : "Analizando tu visita"}
            </PanelTitle>
            <ol className="space-y-2 text-sm">
              {FINISH_STAGES.map((st) => {
                const status = stageStatus(ui, st.key);
                return (
                  <li key={st.key} className="flex items-center gap-2">
                    {status === "done" ? (
                      <CheckCircle2 className="text-success size-4" aria-hidden />
                    ) : status === "current" ? (
                      <Loader2 className="text-teal size-4 animate-spin" aria-hidden />
                    ) : (
                      <Circle className="text-muted-foreground/50 size-4" aria-hidden />
                    )}
                    <span className={status === "upcoming" ? "text-muted-foreground" : ""}>
                      {st.label}
                      {st.key === "evaluating" && ui.finish.fragments != null && status !== "upcoming"
                        ? ` · ${ui.finish.fragments} fragmentos del material`
                        : ""}
                    </span>
                    <span className="sr-only">
                      {status === "done" ? "completado" : status === "current" ? "en curso" : "pendiente"}
                    </span>
                  </li>
                );
              })}
            </ol>
            {ui.finish.status === "running" && (
              <p className="text-muted-foreground text-xs">Suele tardar alrededor de dos minutos. Podés quedarte en esta página.</p>
            )}
            {ui.finish.status === "error" && (
              <div className="space-y-2">
                <p className="text-destructive text-sm" role="alert">
                  {ui.finish.error}
                </p>
                <Button type="button" size="sm" onClick={finish}>
                  Reintentar
                </Button>
              </div>
            )}
          </Panel>
        )}

        {session.status !== "completed" && modality === "choose" && (
          <div className="grid gap-3 sm:grid-cols-2" role="group" aria-label="Cómo querés practicar" data-modality-chooser data-hydrated={hydrated}>
            {!hydrated && (
              <p className="text-muted-foreground col-span-full flex items-center gap-2 text-xs" role="status">
                <Loader2 className="size-3.5 animate-spin" aria-hidden /> Cargando la práctica… Si no avanza en unos segundos, recargá la página.
              </p>
            )}
            <button
              type="button"
              onClick={() => setModality("chat")}
              disabled={!hydrated}
              className="bg-card hover:border-teal flex items-start gap-3 rounded-2xl border p-4 text-left transition-colors disabled:cursor-wait disabled:opacity-60"
              data-choose="chat"
            >
              <MessageSquareText className="text-teal mt-0.5 size-5 shrink-0" aria-hidden />
              <span>
                <span className="block font-semibold">Practicar por chat</span>
                <span className="text-muted-foreground text-xs">Escribís tus intervenciones y el cliente responde por escrito.</span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => setModality("voice")}
              disabled={!hydrated || !voice?.available}
              className="bg-card hover:border-teal flex items-start gap-3 rounded-2xl border p-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60"
              data-choose="voice"
            >
              <Mic className="text-teal mt-0.5 size-5 shrink-0" aria-hidden />
              <span>
                <span className="block font-semibold">Practicar por voz</span>
                <span className="text-muted-foreground text-xs">
                  {voice?.available
                    ? "Conversás en voz alta con subtítulos en vivo. Te vamos a pedir permiso para el micrófono."
                    : "La voz no está habilitada en este entorno todavía. Podés practicar por chat."}
                </span>
              </span>
            </button>
          </div>
        )}


        {session.status !== "completed" && modality === "chat" && (
          <div className="flex flex-col gap-2">
            <textarea
              ref={composer}
              value={text}
              onChange={(e) => setText(e.target.value)}
              disabled={!canChat}
              rows={3}
              placeholder="Escribí tu intervención como representante…"
              className="border-input bg-background focus-visible:ring-ring w-full rounded-2xl border px-4 py-3 text-sm outline-none focus-visible:ring-2"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => void send()} disabled={!canChat || !text.trim()}>
                {ui.pending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} Enviar
              </Button>
              {session.status === "active" && (
                <Button type="button" variant="outline" onClick={() => run(pauseRoleplayAction, "paused")} disabled={busy}>
                  <Pause className="size-4" /> Pausar
                </Button>
              )}
              {session.status === "paused" && (
                <Button type="button" variant="outline" onClick={() => run(resumeRoleplayAction, "active")} disabled={busy}>
                  <Play className="size-4" /> Retomar
                </Button>
              )}
              {session.mode === "practice" && session.status === "active" && !session.hintPaused && (
                <Button type="button" variant="secondary" onClick={() => run(hintPauseAction, "paused")} disabled={busy}>
                  Pedir pista
                </Button>
              )}
              {voiceOffered && voice?.available && (
                <Button type="button" variant="outline" onClick={() => setModality("voice")} disabled={busy} data-switch-voice>
                  <Mic className="size-4" /> Pasar a voz
                </Button>
              )}
              <Button type="button" variant="destructive" onClick={() => void finish()} disabled={busy}>
                {ui.finish.status === "running" ? <Loader2 className="size-4 animate-spin" /> : <Square className="size-4" />}{" "}
                Finalizar visita
              </Button>
            </div>
          </div>
        )}
      </div>

      <aside className="space-y-4">{sidePanels}</aside>
    </div>
  );
}
