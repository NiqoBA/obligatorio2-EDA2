"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, GraduationCap, HelpCircle, Loader2, ShieldAlert } from "lucide-react";
import { type CardActionResult, confirmPlanChangeAction, discardPlanChangeAction, publishPlanAction } from "@/app/(app)/gerente/asistente/actions";
import { Pill } from "@/components/kit";
import { Button, buttonVariants } from "@/components/ui/button";
import type { ArtifactView, PlanArtifactView } from "@/modules/assistant/contracts";

/**
 * Plan card (plan-mode products). The manager reviews the PLAN — phases, topics, presentations —
 * never loose cards, and asks the Asistente for changes in the chat. Data changes that affect other
 * cards wait here («Esto también cambia») until the manager confirms them.
 */
export function PlanCard({ view, onChange }: { view: PlanArtifactView; onChange: (a: ArtifactView) => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const handle = (p: Promise<CardActionResult>) =>
    start(async () => {
      setError(null);
      const r = await p;
      if (r.ok) onChange(r.artifact);
      else setError(r.error);
    });

  return (
    <article className="bg-card space-y-4 rounded-2xl border p-4" data-plan-card aria-label="Plan de capacitación">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <span className="bg-teal-soft text-teal grid size-9 shrink-0 place-items-center rounded-xl">
            <GraduationCap className="size-4" aria-hidden />
          </span>
          <div>
            <h3 className="font-semibold">Plan de capacitación</h3>
            <p className="text-muted-foreground text-xs">
              {view.scope.productName} · {view.scope.marketCode}
              {view.basedOnVersion != null && ` · borrador sobre la versión ${view.basedOnVersion} publicada`}
            </p>
          </div>
        </div>
        {view.status === "published" ? (
          <Pill tone="success">Publicado{view.published ? ` · v${view.published.versionNumber}` : ""}</Pill>
        ) : (
          <Pill tone="warning">Borrador</Pill>
        )}
      </header>

      <ol className="space-y-3" aria-label="Fases">
        {view.phases.map((p) => (
          <li key={p.order} className="rounded-xl border p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold">
                  Fase {p.order} · {p.title}
                </p>
                {p.description && <p className="text-muted-foreground text-xs">{p.description}</p>}
              </div>
              {p.topics.some((t) => t.cards.length > 0) && (
                <Link href={p.previewHref} className={buttonVariants({ size: "sm", variant: "outline" })} target="_blank" rel="noreferrer">
                  Ver presentación <ExternalLink className="size-3" aria-hidden />
                </Link>
              )}
            </div>
            {p.topics.length > 0 && (
              <ul className="mt-2 space-y-1.5">
                {p.topics.map((t) => (
                  <li key={t.code} className="text-sm">
                    <span className="text-muted-foreground mr-1.5 font-mono text-[11px]">{t.code}</span>
                    {t.title}
                    {t.cards.length === 0 ? (
                      <span className="text-warning ml-1.5 text-xs">· sin material</span>
                    ) : (
                      <span className="text-muted-foreground ml-1.5 text-xs">· {t.cards.length === 1 ? "1 ficha" : `${t.cards.length} fichas`}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>

      {view.complementary.count > 0 && (
        <p className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>
            Material complementario: <strong>{view.complementary.count}</strong> {view.complementary.count === 1 ? "ficha" : "fichas"} (se aprueba con el plan)
          </span>
          {view.complementary.previewHref && (
            <Link href={view.complementary.previewHref} className={buttonVariants({ size: "sm", variant: "ghost" })} target="_blank" rel="noreferrer">
              Ver <ExternalLink className="size-3" aria-hidden />
            </Link>
          )}
        </p>
      )}

      {view.gaps.length > 0 && (
        <section className="bg-warning-soft space-y-1 rounded-xl p-3 text-sm" aria-label="Huecos del plan">
          <p className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="size-4" aria-hidden /> Falta material
          </p>
          <ul className="list-disc space-y-0.5 pl-5 text-xs">
            {view.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </section>
      )}

      {view.pendingChanges.map((c) => (
        <PendingChange key={c.id} change={c} disabled={pending} onConfirm={(ids) => handle(confirmPlanChangeAction(view.id, c.id, ids))} onDiscard={() => handle(discardPlanChangeAction(view.id, c.id))} />
      ))}

      {view.questions.length > 0 && (
        <section className="bg-teal-soft/40 space-y-1 rounded-xl p-3 text-sm" aria-label="Preguntas pendientes">
          <p className="flex items-center gap-1.5 font-semibold">
            <HelpCircle className="size-4" aria-hidden /> Preguntas pendientes · respondelas en el chat
          </p>
          <ul className="space-y-1 text-xs">
            {view.questions.map((q) => (
              <li key={q.id}>
                <span className="font-mono">{q.tag}</span> · {q.question}
              </li>
            ))}
          </ul>
        </section>
      )}

      {view.restrictions.length > 0 && (
        <section className="space-y-1 text-sm" aria-label="Nunca prometer">
          <p className="flex items-center gap-1.5 font-semibold">
            <ShieldAlert className="size-4" aria-hidden /> Nunca prometer
          </p>
          <ul className="list-disc space-y-0.5 pl-5 text-xs">
            {view.restrictions.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </section>
      )}

      {view.status === "draft" && view.blockers.length > 0 && (
        <ul className="text-muted-foreground space-y-0.5 text-xs" aria-label="Antes de publicar">
          {view.blockers.map((b) => (
            <li key={b}>• {b}</li>
          ))}
        </ul>
      )}

      {view.status === "draft" && view.publication && (
        <Publish view={view} disabled={pending} onPublish={(expiresAt) => handle(publishPlanAction(view.id, expiresAt))} />
      )}
      {view.status === "published" && (
        <p className="bg-success-soft flex items-center gap-1.5 rounded-xl p-2.5 text-xs">
          <CheckCircle2 className="size-3.5" aria-hidden /> Publicado: los representantes estudian esta versión y el Coach y el evaluador usan su conocimiento. Para cambiarlo, pedímelo en el chat: armo un borrador nuevo.
        </p>
      )}

      {pending && (
        <p className="text-muted-foreground inline-flex items-center gap-1 text-xs">
          <Loader2 className="size-3 animate-spin" aria-hidden /> Aplicando…
        </p>
      )}
      {error && (
        <p role="alert" className="bg-destructive-soft text-destructive rounded-xl p-2.5 text-xs">
          {error}
        </p>
      )}
    </article>
  );
}

function PendingChange({
  change,
  disabled,
  onConfirm,
  onDiscard,
}: {
  change: PlanArtifactView["pendingChanges"][number];
  disabled: boolean;
  onConfirm: (cardIds: string[]) => void;
  onDiscard: () => void;
}) {
  const [kept, setKept] = useState<Set<string>>(() => new Set(change.cards.map((c) => c.cardId)));
  const toggle = (id: string) => setKept((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  return (
    <section className="space-y-2 rounded-xl border border-dashed p-3 text-sm" aria-label="Esto también cambia" data-pending-change>
      <p className="font-semibold">
        Esto también cambia: «{change.oldFact}» → «{change.newFact}»
      </p>
      <p className="text-muted-foreground text-xs">Estas fichas dicen el mismo dato. Elegí cuáles corregir: las demás quedan como están.</p>
      <ul className="space-y-2">
        {change.cards.map((c) => (
          <li key={c.cardId}>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={kept.has(c.cardId)} onChange={() => toggle(c.cardId)} disabled={disabled} />
              <span className="min-w-0">
                <span className="font-medium">{c.title}</span>
                <span className="text-muted-foreground block text-xs line-through">{c.before}</span>
                <span className="block text-xs">{c.after}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => onConfirm([...kept])} disabled={disabled || kept.size === 0}>
          <CheckCircle2 className="size-3.5" aria-hidden /> Corregir {kept.size === 1 ? "1 ficha" : `${kept.size} fichas`}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDiscard} disabled={disabled}>
          No cambiar ninguna
        </Button>
      </div>
    </section>
  );
}

function Publish({ view, disabled, onPublish }: { view: PlanArtifactView; disabled: boolean; onPublish: (expiresAt: string | null) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [expiresAt, setExpiresAt] = useState("");
  const p = view.publication!;
  const needsDate = p.needsExpiry > 0 && !expiresAt;
  return (
    <section className="space-y-2 rounded-xl border p-3 text-sm" aria-label="Publicar plan" data-plan-publish>
      <p>
        Al publicar se {p.toApprove === 1 ? "aprueba 1 ficha" : `aprueban ${p.toApprove} fichas`} de conocimiento junto con el plan
        {p.selfApprovals > 0 && ` (${p.selfApprovals} con información que aportaste vos: la autoaprobación queda registrada)`}. Desde ese momento el Coach y el evaluador las
        usan y los representantes ven esta versión.
      </p>
      {p.needsExpiry > 0 && (
        <label className="block text-xs">
          <span className="mb-1 block font-medium">El plan tiene precios o condiciones: ¿hasta cuándo valen?</span>
          <input type="date" className="bg-card rounded-lg border px-2 py-1" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} disabled={disabled} />
        </label>
      )}
      {!confirming ? (
        <Button size="sm" onClick={() => setConfirming(true)} disabled={disabled || !view.canPublish || needsDate}>
          Publicar plan
        </Button>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium">¿Publicar ahora?</span>
          <Button size="sm" onClick={() => onPublish(expiresAt || null)} disabled={disabled}>
            Sí, publicar
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={disabled}>
            Cancelar
          </Button>
        </div>
      )}
    </section>
  );
}
