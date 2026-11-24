"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, ChevronRight, SkipForward } from "lucide-react";
import {
  answerDiagnosticAction,
  createPlanAction,
  finishDiagnosticAction,
  startDiagnosticAction,
} from "@/app/(app)/learning-actions";
import { ActionForm } from "@/components/action-form";
import { Bar, Panel, PanelTitle, Pill } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Question = {
  id: string;
  kind: string;
  prompt: string;
  options: { id: string; label: string }[];
  competencyKey: string;
  competencyLabel: string;
  answered: boolean;
  selectedOptionIds: string[];
  freeText: string | null;
  skipped: boolean;
};

type Attempt = {
  attemptId: string;
  status: string;
  isDemo: boolean;
  questions: Question[];
  results: null | {
    overall: number | null;
    byCompetency: {
      competencyId: string;
      key?: string;
      label?: string;
      score: number | null;
      itemsAsked: number;
      itemsCorrect: number;
      itemsUnanswered: number;
      proposedMastery: string;
    }[];
  };
};

const MASTERY_LABEL: Record<string, string> = {
  not_assessed: "No evaluado",
  needs_foundation: "Necesita bases",
  developing: "En desarrollo",
  proficient: "Competente",
  advanced: "Avanzado",
};

export function DiagnosticWelcome({
  productId,
  marketId,
  isDemo,
  productName,
}: {
  productId: string;
  marketId: string;
  isDemo: boolean;
  productName: string;
}) {
  return (
    <Panel className="max-w-2xl space-y-4">
      <PanelTitle>¿Cómo funciona el diagnóstico?</PanelTitle>
      <ul className="text-muted-foreground list-inside list-disc space-y-2 text-sm">
        <li>Preguntas por competencia, una a la vez.</li>
        <li>Sin pistas ni respuestas correctas hasta finalizar.</li>
        <li>Podés omitir una pregunta; no se califica como incorrecta.</li>
        <li>Al terminar verás resultados por competencia y una ruta recomendada.</li>
        <li>Es una línea de base de aprendizaje, no una autorización comercial.</li>
      </ul>
      <p className="text-sm">
        Producto: <strong>{productName}</strong>
        {isDemo ? " · modo demo" : ""}
      </p>
      <ActionForm action={startDiagnosticAction} submitLabel="Comenzar diagnóstico" pendingLabel="Preparando…">
        <input type="hidden" name="productId" value={productId} />
        <input type="hidden" name="marketId" value={marketId} />
        <input type="hidden" name="isDemo" value={isDemo ? "true" : "false"} />
      </ActionForm>
    </Panel>
  );
}

export function DiagnosticRunner({ attempt }: { attempt: Attempt }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const unanswered = useMemo(
    () => attempt.questions.findIndex((q) => !q.answered),
    [attempt.questions],
  );
  const idx = unanswered === -1 ? attempt.questions.length - 1 : unanswered;
  const q = attempt.questions[idx]!;
  const [selected, setSelected] = useState<string[]>(q.selectedOptionIds);
  const [freeText, setFreeText] = useState(q.freeText ?? "");
  const multi = q.kind === "multi_select";
  const progress = Math.round((attempt.questions.filter((x) => x.answered).length / attempt.questions.length) * 100);

  function toggle(id: string) {
    if (multi) {
      setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    } else {
      setSelected([id]);
    }
  }

  function submit(skip = false) {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("attemptId", attempt.attemptId);
      fd.set("itemId", q.id);
      fd.set("selectedOptionIds", skip ? "" : selected.join(","));
      fd.set("freeText", skip ? "" : freeText);
      if (skip) fd.set("skip", "true");
      await answerDiagnosticAction({}, fd);
      setSelected([]);
      setFreeText("");
      router.refresh();
    });
  }

  function finish() {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("attemptId", attempt.attemptId);
      await finishDiagnosticAction({}, fd);
      router.refresh();
    });
  }

  const allDone = attempt.questions.every((x) => x.answered);

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="space-y-2">
        <div className="text-muted-foreground flex justify-between text-xs">
          <span>
            Pregunta {Math.min(idx + 1, attempt.questions.length)} de {attempt.questions.length}
          </span>
          <span>{progress}%</span>
        </div>
        <Bar value={progress} />
      </div>
      <Panel className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Pill tone="teal">{q.competencyLabel}</Pill>
          <Pill>{q.kind === "clinical_case" ? "Caso conceptual" : "Opción múltiple"}</Pill>
        </div>
        <p className="text-base font-medium leading-relaxed">{q.prompt}</p>
        {q.kind === "short_answer" ? (
          <textarea
            className="border-input bg-background min-h-24 w-full rounded-xl border p-3 text-sm"
            value={freeText}
            onChange={(e) => setFreeText(e.target.value)}
            placeholder="Escribí tu respuesta…"
            disabled={q.answered || pending}
          />
        ) : (
          <div className="space-y-2">
            {q.options.map((o) => {
              const on = selected.includes(o.id);
              return (
                <button
                  key={o.id}
                  type="button"
                  disabled={q.answered || pending}
                  onClick={() => toggle(o.id)}
                  className={cn(
                    "w-full rounded-xl border px-4 py-3 text-left text-sm transition",
                    on ? "border-teal bg-teal-soft" : "hover:bg-muted/50",
                  )}
                >
                  {o.label}
                </button>
              );
            })}
          </div>
        )}
        {!q.answered && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={pending || (!multi && !selected.length && !freeText.trim())} onClick={() => submit(false)}>
              {pending ? "Guardando…" : "Siguiente"}
              <ChevronRight className="size-4" />
            </Button>
            <Button type="button" variant="outline" disabled={pending} onClick={() => submit(true)}>
              <SkipForward className="size-4" />
              Omitir
            </Button>
          </div>
        )}
        {allDone && (
          <Button type="button" disabled={pending} onClick={finish} className="w-full">
            {pending ? "Evaluando…" : "Finalizar y ver resultados"}
          </Button>
        )}
      </Panel>
      <p className="text-muted-foreground text-center text-xs">Sin pistas durante el diagnóstico. Las respuestas correctas se muestran al finalizar.</p>
    </div>
  );
}

export function DiagnosticResults({
  attempt,
  productId,
  marketId,
}: {
  attempt: Attempt;
  productId: string;
  marketId: string;
}) {
  const results = attempt.results;
  if (!results) return null;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Panel className="flex items-center gap-4">
        <CheckCircle2 className="text-success size-8 shrink-0" />
        <div>
          <div className="font-semibold">Diagnóstico completado</div>
          <p className="text-muted-foreground text-sm">
            Puntaje global: {results.overall == null ? "— (sin competencias evaluadas)" : `${results.overall}%`}
            {attempt.isDemo ? " · demo" : ""}
          </p>
        </div>
      </Panel>
      <Panel>
        <PanelTitle>Resultados por competencia</PanelTitle>
        <div className="space-y-4">
          {results.byCompetency.map((c) => (
            <div key={c.competencyId} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="font-medium">{c.label ?? c.key}</span>
                <span className="text-muted-foreground text-xs">
                  {c.score == null
                    ? "No evaluado"
                    : `${c.score}% · ${MASTERY_LABEL[c.proposedMastery] ?? c.proposedMastery}`}
                  {c.itemsUnanswered > 0 ? ` · ${c.itemsUnanswered} sin responder` : ""}
                </span>
              </div>
              <Bar value={c.score ?? 0} tone={c.score == null ? "navy" : c.score < 40 ? "warning" : "teal"} />
            </div>
          ))}
        </div>
      </Panel>
      <Panel className="space-y-4">
        <PanelTitle>Elegí tu ruta</PanelTitle>
        <p className="text-muted-foreground text-sm">
          La ruta personalizada prioriza brechas. Empezar desde cero no borra estos resultados del diagnóstico.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <ActionForm
            action={createPlanAction}
            submitLabel="Ruta personalizada"
            pendingLabel="Generando plan…"
          >
            <input type="hidden" name="productId" value={productId} />
            <input type="hidden" name="marketId" value={marketId} />
            <input type="hidden" name="route" value="personalized" />
            <input type="hidden" name="diagnosticAttemptId" value={attempt.attemptId} />
            <input type="hidden" name="isDemo" value={attempt.isDemo ? "true" : "false"} />
          </ActionForm>
          <ActionForm
            action={createPlanAction}
            submitLabel="Empezar desde cero"
            pendingLabel="Generando plan…"
            variant="outline"
          >
            <input type="hidden" name="productId" value={productId} />
            <input type="hidden" name="marketId" value={marketId} />
            <input type="hidden" name="route" value="from_scratch" />
            <input type="hidden" name="diagnosticAttemptId" value={attempt.attemptId} />
            <input type="hidden" name="isDemo" value={attempt.isDemo ? "true" : "false"} />
          </ActionForm>
        </div>
        <p className="text-muted-foreground text-xs">
          Después de crear el plan, continuá en <a className="text-teal underline" href="/capacitacion">Capacitación</a>.
        </p>
      </Panel>
    </div>
  );
}
