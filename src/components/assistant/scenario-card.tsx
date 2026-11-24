"use client";

import { AudiencePicker } from "@/components/audience-picker";
import type { AudienceChoice } from "@/modules/assistant/contracts";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, Pencil, SlidersHorizontal } from "lucide-react";
import { saveScenarioDraftAction, updateScenarioProposalAction } from "@/app/(app)/gerente/asistente/actions";
import { Pill } from "@/components/kit";
import { Button, buttonVariants } from "@/components/ui/button";
import { ATTITUDES, DIFFICULTIES, MODES, type ScenarioArtifactView, type ScenarioProposal } from "@/modules/assistant/contracts";

const ATTITUDE_LABEL: Record<string, string> = {
  receptive: "Receptiva",
  neutral: "Neutral",
  skeptical: "Escéptica",
  resistant: "Resistente",
  hostile: "Hostil",
};
const DIFFICULTY_LABEL: Record<string, string> = { basic: "Básico", intermediate: "Intermedio", advanced: "Avanzado" };
const MODE_LABEL: Record<string, string> = { practice: "Práctica", evaluated: "Visita evaluada" };

const field =
  "border-input bg-background focus-visible:ring-ring w-full rounded-lg border px-2.5 py-1.5 text-sm outline-none focus-visible:ring-2";
const lbl = "text-muted-foreground mb-1 block text-[11px] font-medium";

function List({ items, empty = "—" }: { items: string[]; empty?: string }) {
  if (!items.length) return <p className="text-muted-foreground text-xs">{empty}</p>;
  return (
    <ul className="list-disc space-y-0.5 pl-4 text-sm">
      {items.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
  );
}

function Section({ title, hidden, children }: { title: string; hidden?: boolean; children: React.ReactNode }) {
  return (
    <section className="space-y-1">
      <h4 className="text-muted-foreground flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase">
        {title}
        {hidden && <Pill tone="navy">Oculto al representante</Pill>}
      </h4>
      {children}
    </section>
  );
}

const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

export function ScenarioCard({ view, onChange }: { view: ScenarioArtifactView; onChange: (v: ScenarioArtifactView) => void }) {
  const p = view.proposal;
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const lockRef = useRef(false);
  const saved = view.saved;
  const needsSave = !saved || saved.dirty;
  // Audience: chosen once, when the scenario is created (later saves keep it).
  const [audience, setAudience] = useState<AudienceChoice | null>(null);

  const apply = (r: Awaited<ReturnType<typeof saveScenarioDraftAction>>) => {
    if (r.ok) {
      setError(null);
      onChange(r.artifact as ScenarioArtifactView);
    } else setError(r.error);
    return r.ok;
  };

  const save = () => {
    if (lockRef.current) return; // same-tick double click
    lockRef.current = true;
    start(async () => {
      try {
        apply(await saveScenarioDraftAction(view.id, saved ? null : audience));
      } finally {
        lockRef.current = false;
      }
    });
  };

  const submitEdit = (fd: FormData) =>
    start(async () => {
      const s = (k: string) => String(fd.get(k) ?? "");
      const next: ScenarioProposal = {
        ...p,
        title: s("title"),
        visitObjective: s("visitObjective"),
        consultationContext: s("consultationContext"),
        physicianDisplayName: s("physicianDisplayName"),
        physicianInitials: s("physicianInitials"),
        specialty: s("specialty"),
        initialAttitude: s("initialAttitude") as ScenarioProposal["initialAttitude"],
        difficulty: s("difficulty") as ScenarioProposal["difficulty"],
        mode: s("mode") as ScenarioProposal["mode"],
        personalitySummary: s("personalitySummary"),
        personalityInternal: s("personalityInternal"),
        hiddenObjections: lines(s("hiddenObjections")),
        successConditions: lines(s("successConditions")),
        acceptableOutcomes: lines(s("acceptableOutcomes")),
      };
      if (apply(await updateScenarioProposalAction(view.id, next, view.revision))) setEditing(false);
    });

  const status =
    view.status === "saving"
      ? { tone: "info" as const, label: "Guardando…" }
      : saved
        ? saved.dirty
          ? { tone: "warning" as const, label: "Cambios sin guardar" }
          : { tone: "success" as const, label: saved.scenarioStatus === "published" ? "Publicado" : "Borrador guardado" }
        : { tone: "muted" as const, label: "Propuesta" };

  return (
    <article className="bg-card shadow-card w-full space-y-3 rounded-2xl border p-4" data-artifact={view.id} aria-label="Propuesta de escenario">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-muted-foreground flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase">
            <SlidersHorizontal className="text-teal size-3.5" aria-hidden /> Escenario · {view.scope.productName} · {view.scope.marketCode}
          </p>
          <h3 className="mt-0.5 font-semibold break-words">{p.title || "Sin nombre"}</h3>
        </div>
        <Pill tone={status.tone}>{status.label}</Pill>
      </header>

      {view.missing.length > 0 && (
        <div className="bg-warning-soft flex gap-2 rounded-xl p-2.5 text-xs" role="status">
          <AlertTriangle className="text-warning size-4 shrink-0" aria-hidden />
          <span>
            Falta: <strong>{view.missing.join(", ")}</strong>. Respondé en el chat o editá la tarjeta.
          </span>
        </div>
      )}

      {editing ? (
        <form action={submitEdit} className="space-y-2.5">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block sm:col-span-2">
              <span className={lbl}>Nombre del escenario</span>
              <input name="title" defaultValue={p.title} className={field} />
            </label>
            <label className="block sm:col-span-2">
              <span className={lbl}>Objetivo de la visita</span>
              <input name="visitObjective" defaultValue={p.visitObjective} className={field} />
            </label>
            <label className="block">
              <span className={lbl}>Cliente (ficticio)</span>
              <input name="physicianDisplayName" defaultValue={p.physicianDisplayName} className={field} />
            </label>
            <label className="block">
              <span className={lbl}>Iniciales</span>
              <input name="physicianInitials" defaultValue={p.physicianInitials} maxLength={8} className={field} />
            </label>
            <label className="block">
              <span className={lbl}>Especialidad</span>
              <input name="specialty" defaultValue={p.specialty} className={field} />
            </label>
            <label className="block">
              <span className={lbl}>Actitud inicial</span>
              <select name="initialAttitude" defaultValue={p.initialAttitude} className={field}>
                {ATTITUDES.map((a) => (
                  <option key={a} value={a}>
                    {ATTITUDE_LABEL[a]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className={lbl}>Dificultad</span>
              <select name="difficulty" defaultValue={p.difficulty} className={field}>
                {DIFFICULTIES.map((d) => (
                  <option key={d} value={d}>
                    {DIFFICULTY_LABEL[d]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className={lbl}>Modalidad</span>
              <select name="mode" defaultValue={p.mode} className={field}>
                {MODES.map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block">
            <span className={lbl}>Briefing (contexto de la consulta, visible)</span>
            <textarea name="consultationContext" defaultValue={p.consultationContext} rows={3} className={field} />
          </label>
          <label className="block">
            <span className={lbl}>Perfil visible</span>
            <textarea name="personalitySummary" defaultValue={p.personalitySummary} rows={2} className={field} />
          </label>
          <label className="block">
            <span className={lbl}>Personalidad interna (oculta)</span>
            <textarea name="personalityInternal" defaultValue={p.personalityInternal} rows={3} className={field} />
          </label>
          <label className="block">
            <span className={lbl}>Objeciones ocultas (una por línea)</span>
            <textarea name="hiddenObjections" defaultValue={p.hiddenObjections.join("\n")} rows={3} className={field} />
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block">
              <span className={lbl}>Criterios de éxito (una por línea)</span>
              <textarea name="successConditions" defaultValue={p.successConditions.join("\n")} rows={3} className={field} />
            </label>
            <label className="block">
              <span className={lbl}>Desenlaces aceptables (una por línea)</span>
              <textarea name="acceptableOutcomes" defaultValue={p.acceptableOutcomes.join("\n")} rows={3} className={field} />
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? "Guardando cambios…" : "Aplicar cambios"}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Section title="Objetivo">
            <p className="text-sm">{p.visitObjective || <span className="text-muted-foreground">Sin definir</span>}</p>
          </Section>
          <Section title="Cliente">
            <p className="text-sm">
              <strong>{p.physicianDisplayName || "Sin nombre"}</strong>
              {p.specialty ? ` · ${p.specialty}` : ""}
            </p>
            <div className="flex flex-wrap gap-1">
              <Pill tone="muted">Actitud: {ATTITUDE_LABEL[p.initialAttitude]}</Pill>
              <Pill tone="muted">{DIFFICULTY_LABEL[p.difficulty]}</Pill>
              <Pill tone="info">{MODE_LABEL[p.mode]}</Pill>
              <Pill tone="muted">~{p.estimatedMinutes} min</Pill>
            </div>
            {p.personalitySummary && <p className="text-muted-foreground text-xs">{p.personalitySummary}</p>}
          </Section>
          <div className="sm:col-span-2">
            <Section title="Briefing público">
              <p className="text-sm whitespace-pre-wrap">{p.consultationContext || <span className="text-muted-foreground">Sin definir</span>}</p>
            </Section>
          </div>
          <Section title="Objeciones ocultas" hidden>
            <List items={p.hiddenObjections} />
          </Section>
          <Section title="Personalidad interna" hidden>
            <p className="text-sm">{p.personalityInternal || <span className="text-muted-foreground">Sin definir</span>}</p>
          </Section>
          <Section title="Criterios de éxito">
            <List items={p.successConditions} />
          </Section>
          <Section title="Desenlaces aceptables" hidden>
            <List items={p.acceptableOutcomes} />
          </Section>
        </div>
      )}

      {error && (
        <p role="alert" className="bg-destructive-soft text-destructive rounded-xl p-2.5 text-xs">
          {error}
        </p>
      )}

      {!editing && !saved && <AudiencePicker value={audience} onChange={setAudience} disabled={pending || view.status === "saving"} />}

      {!editing && (
        <footer className="flex flex-wrap items-center gap-2 border-t pt-3">
          {needsSave && (!saved || saved.editable) && (
            <Button size="sm" onClick={save} disabled={pending || view.status === "saving" || view.missing.length > 0}>
              {pending || view.status === "saving" ? "Guardando…" : saved ? "Guardar cambios en el borrador" : "Guardar borrador"}
            </Button>
          )}
          {saved && (
            <Link href={saved.href} className={buttonVariants({ size: "sm", variant: needsSave ? "outline" : "default" })}>
              <ExternalLink className="size-3.5" aria-hidden /> {saved.scenarioStatus === "published" ? "Abrir escenario" : "Abrir borrador"}
            </Link>
          )}
          {(!saved || saved.editable) && (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)} disabled={pending || view.status === "saving"}>
              <Pencil className="size-3.5" aria-hidden /> Editar
            </Button>
          )}
          {saved && !saved.dirty && (
            <span className="text-muted-foreground inline-flex items-center gap-1 text-xs">
              <CheckCircle2 className="text-success size-3.5" aria-hidden /> Se publica desde Escenarios.
            </span>
          )}
          {saved && saved.dirty && !saved.editable && (
            <span className="text-muted-foreground text-xs">La versión ya no es borrador: editala desde Escenarios.</span>
          )}
        </footer>
      )}
    </article>
  );
}
