"use client";

import { ActionForm } from "@/components/action-form";
import { Panel, PanelTitle } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { updateScenarioDraftAction } from "@/app/(app)/roleplay-actions";

type PublicConfig = {
  specialty: string;
  physicianDisplayName: string;
  physicianInitials: string;
  personalitySummary: string;
  consultationContext: string;
  priorProductKnowledge: string;
  initialAttitude: string;
  explicitNeeds: string[];
  visitObjective: string;
  estimatedMinutes: number;
  barriersVisible: string[];
};

type HiddenConfig = {
  personalityInternal: string;
  hiddenNeeds: string[];
  hiddenObjections: string[];
  adoptionBarriers: string[];
  knowledgeLimits: string[];
  acceptableOutcomes: string[];
  systemGuardrails: string[];
};

const field =
  "border-input bg-background focus-visible:ring-ring w-full rounded-xl border px-3 py-2 text-sm outline-none focus-visible:ring-2";
const label = "text-muted-foreground mb-1 block text-xs font-medium";

function Area({
  name,
  labelText,
  defaultValue,
  rows = 3,
}: {
  name: string;
  labelText: string;
  defaultValue?: string;
  rows?: number;
}) {
  return (
    <label className="block">
      <span className={label}>{labelText}</span>
      <textarea name={name} rows={rows} defaultValue={defaultValue} className={field} />
    </label>
  );
}

function Input({ name, labelText, defaultValue, required }: { name: string; labelText: string; defaultValue?: string; required?: boolean }) {
  return (
    <label className="block">
      <span className={label}>{labelText}</span>
      <input name={name} defaultValue={defaultValue} required={required} className={field} />
    </label>
  );
}

export function EditScenarioDraftForm({
  scenarioId,
  versionId,
  title,
  description,
  mode,
  difficulty,
  publicConfig,
  hiddenConfig,
  approvedCardIds,
}: {
  scenarioId: string;
  versionId: string;
  title: string;
  description: string | null;
  mode: string;
  difficulty: string;
  publicConfig: PublicConfig;
  hiddenConfig: HiddenConfig;
  approvedCardIds: string[];
}) {
  return (
    <Panel className="space-y-4">
      <PanelTitle>Editar borrador</PanelTitle>
      <ActionForm action={updateScenarioDraftAction} submitLabel="Guardar" pendingLabel="Guardando…">
        <input type="hidden" name="scenarioId" value={scenarioId} />
        <input type="hidden" name="versionId" value={versionId} />
        <Input name="title" labelText="Nombre" defaultValue={title} required />
        <Area name="description" labelText="Descripción" defaultValue={description ?? ""} />
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className={label}>Modalidad</span>
            <select name="mode" className={field} defaultValue={mode}>
              <option value="practice">Práctica</option>
              <option value="evaluated">Evaluada</option>
            </select>
          </label>
          <label className="block">
            <span className={label}>Dificultad</span>
            <select name="difficulty" className={field} defaultValue={difficulty}>
              <option value="basic">Básica</option>
              <option value="intermediate">Intermedia</option>
              <option value="advanced">Avanzada</option>
            </select>
          </label>
        </div>
        <Input name="approvedCardIds" labelText="IDs de fichas aprobadas (coma)" defaultValue={approvedCardIds.join(",")} />
        <PublicFields defaults={publicConfig} />
        <HiddenFields defaults={hiddenConfig} />
      </ActionForm>
    </Panel>
  );
}

function PublicFields({ defaults }: { defaults?: PublicConfig }) {
  return (
    <div className="space-y-3 border-t pt-4">
      <h4 className="text-sm font-semibold">Visible para el representante</h4>
      <div className="grid gap-3 sm:grid-cols-3">
        <Input name="specialty" labelText="Rol / perfil del cliente" defaultValue={defaults?.specialty ?? ""} required />
        <Input name="physicianDisplayName" labelText="Nombre del cliente (ficticio)" defaultValue={defaults?.physicianDisplayName ?? ""} required />
        <Input name="physicianInitials" labelText="Iniciales" defaultValue={defaults?.physicianInitials ?? "MD"} required />
      </div>
      <Area name="personalitySummary" labelText="Personalidad (resumen)" defaultValue={defaults?.personalitySummary} />
      <Area name="consultationContext" labelText="Contexto de consulta" defaultValue={defaults?.consultationContext} />
      <Area name="priorProductKnowledge" labelText="Conocimiento previo del producto" defaultValue={defaults?.priorProductKnowledge} />
      <label className="block">
        <span className={label}>Actitud inicial</span>
        <select name="initialAttitude" className={field} defaultValue={defaults?.initialAttitude ?? "neutral"}>
          <option value="receptive">Receptiva</option>
          <option value="neutral">Neutral</option>
          <option value="skeptical">Escéptica</option>
          <option value="resistant">Resistente</option>
          <option value="hostile">Hostil</option>
        </select>
      </label>
      <Area name="explicitNeeds" labelText="Necesidades explícitas (una por línea)" defaultValue={(defaults?.explicitNeeds ?? []).join("\n")} />
      <Area name="visitObjective" labelText="Objetivo de la visita" defaultValue={defaults?.visitObjective} />
      <Input name="estimatedMinutes" labelText="Duración orientativa (min)" defaultValue={String(defaults?.estimatedMinutes ?? 15)} />
      <Area name="barriersVisible" labelText="Barreras visibles (una por línea)" defaultValue={(defaults?.barriersVisible ?? []).join("\n")} />
    </div>
  );
}

function HiddenFields({ defaults }: { defaults?: HiddenConfig }) {
  return (
    <div className="space-y-3 border-t pt-4">
      <h4 className="text-sm font-semibold">Oculto (solo cliente virtual / evaluador)</h4>
      <p className="text-muted-foreground text-xs">No se expone a APIs del representante durante la visita.</p>
      <Area name="personalityInternal" labelText="Personalidad interna" defaultValue={defaults?.personalityInternal} rows={4} />
      <Area name="hiddenNeeds" labelText="Necesidades ocultas" defaultValue={(defaults?.hiddenNeeds ?? []).join("\n")} />
      <Area name="hiddenObjections" labelText="Objeciones ocultas" defaultValue={(defaults?.hiddenObjections ?? []).join("\n")} />
      <Area name="adoptionBarriers" labelText="Barreras de adopción" defaultValue={(defaults?.adoptionBarriers ?? []).join("\n")} />
      <Area name="knowledgeLimits" labelText="Límites de conocimiento" defaultValue={(defaults?.knowledgeLimits ?? []).join("\n")} />
      <Area name="acceptableOutcomes" labelText="Desenlaces aceptables" defaultValue={(defaults?.acceptableOutcomes ?? []).join("\n")} />
      <Area name="systemGuardrails" labelText="Guardrails" defaultValue={(defaults?.systemGuardrails ?? []).join("\n")} />
      <Button type="submit" className="sr-only" tabIndex={-1} aria-hidden>
        submit
      </Button>
    </div>
  );
}
