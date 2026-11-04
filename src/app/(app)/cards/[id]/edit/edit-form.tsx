"use client";

import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ActionState } from "@/lib/action-result";
import { editCardAction } from "../../../actions";

const selectClass = "border-input h-8 w-full rounded-lg border bg-transparent px-2.5 text-sm";

interface Base {
  id: string;
  title: string;
  categoryId: string | null;
  mainConcept: string;
  introExplanation: string;
  advancedExplanation: string;
  keyPoints: string[];
  learningObjectives: string[];
  prerequisites: string[];
  limitations: string[];
  difficulty: string;
  contentType: string | null;
}

export function EditForm({
  cardId,
  base,
  categories,
  difficulties,
  contentTypes,
}: {
  cardId: string;
  base: Base;
  categories: { id: string; name: string }[];
  difficulties: { value: string; label: string }[];
  contentTypes: { value: string; label: string }[];
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(editCardAction, {});
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="cardId" value={cardId} />
      <input type="hidden" name="baseVersionId" value={base.id} />
      <Field label="Título" name="title">
        <Input id="title" name="title" defaultValue={base.title} required minLength={3} maxLength={200} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Categoría temática" name="categoryId">
          <select id="categoryId" name="categoryId" defaultValue={base.categoryId ?? ""} className={selectClass}>
            <option value="">Sin categoría</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Nivel de dificultad" name="difficulty">
          <select id="difficulty" name="difficulty" defaultValue={base.difficulty} className={selectClass}>
            {difficulties.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Tipo de contenido (define la vigencia; el revisor lo confirma)" name="contentType">
        <select id="contentType" name="contentType" defaultValue={base.contentType ?? ""} className={selectClass}>
          <option value="">Sin definir</option>
          {contentTypes.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Concepto principal" name="mainConcept">
        <Textarea id="mainConcept" name="mainConcept" defaultValue={base.mainConcept} rows={2} required minLength={10} />
      </Field>
      <Field label="Explicación introductoria" name="introExplanation">
        <Textarea id="introExplanation" name="introExplanation" defaultValue={base.introExplanation} rows={4} required minLength={10} />
      </Field>
      <Field label="Explicación avanzada" name="advancedExplanation">
        <Textarea id="advancedExplanation" name="advancedExplanation" defaultValue={base.advancedExplanation} rows={6} required minLength={10} />
      </Field>
      <ListField label="Puntos clave" name="keyPoints" items={base.keyPoints} />
      <ListField label="Objetivos de aprendizaje" name="learningObjectives" items={base.learningObjectives} />
      <ListField label="Prerrequisitos" name="prerequisites" items={base.prerequisites} />
      <ListField label="Limitaciones y advertencias" name="limitations" items={base.limitations} />
      <Field label="Resumen del cambio (obligatorio)" name="changeSummary">
        <Input id="changeSummary" name="changeSummary" required minLength={5} maxLength={1000} />
      </Field>
      {state.error && (
        <Alert variant="destructive">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="intent" value="submit" disabled={pending}>
          {pending ? "Guardando…" : "Guardar y enviar a revisión"}
        </Button>
        <Button type="submit" name="intent" value="draft" variant="outline" disabled={pending}>
          Guardar como borrador
        </Button>
      </div>
    </form>
  );
}

function Field({ label, name, children }: { label: string; name: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>{label}</Label>
      {children}
    </div>
  );
}

function ListField({ label, name, items }: { label: string; name: string; items: string[] }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>
        {label} <span className="text-muted-foreground font-normal">(uno por línea)</span>
      </Label>
      <Textarea id={name} name={name} defaultValue={items.join("\n")} rows={Math.max(3, items.length + 1)} />
    </div>
  );
}
