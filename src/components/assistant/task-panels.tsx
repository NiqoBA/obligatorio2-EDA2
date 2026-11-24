"use client";

import { AudiencePicker } from "@/components/audience-picker";
import { LATAM_CODES, LATAM_COUNTRIES } from "@/lib/latam";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { CheckCircle2, ExternalLink, FileUp, GraduationCap, Package, SlidersHorizontal, UploadCloud, X } from "lucide-react";
import {
  createImportTaskAction,
  createProductTaskAction,
  type TaskActionResult,
  openPlanTaskAction,
} from "@/app/(app)/gerente/asistente/actions";
import { Button, buttonVariants } from "@/components/ui/button";
import { isSameProduct } from "@/lib/product-slug";
import { cn } from "@/lib/utils";
import { ACCEPTED_IMPORT_EXT, type AssistantTask, type ProductArtifactView, type AudienceChoice } from "@/modules/assistant/contracts";
import { formatBytes, newLocalId, registerFile } from "./file-registry";

type Done = (r: Extract<TaskActionResult, { ok: true }>) => void;
type Attachment = { localId: string; name: string; size: number; type: string };

const CONF = [
  { value: "confidential", label: "Confidencial", hint: "No se envía a OpenAI sin autorización explícita del lote." },
  { value: "internal", label: "Interna", hint: "Uso interno de la organización." },
  { value: "public", label: "Pública", hint: "Material publicado o de acceso abierto." },
] as const;

const field = "border-input bg-background mt-1 w-full rounded-xl border px-3 py-2 text-sm";

function TaskShell({ icon, title, scope, children }: { icon: React.ReactNode; title: string; scope?: string; children: React.ReactNode }) {
  return (
    <section className="mx-auto w-full max-w-xl space-y-4 py-2" aria-label={title} data-assistant-task>
      <header className="flex items-start gap-3">
        <span className="bg-teal-soft text-teal grid size-10 shrink-0 place-items-center rounded-2xl">{icon}</span>
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{title}</h2>
          {scope && <p className="text-muted-foreground text-sm">{scope}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}

function Forbidden({ what }: { what: string }) {
  return <p className="text-muted-foreground rounded-xl border p-3 text-sm">No tenés permiso para {what}.</p>;
}

/** «Crear escenario»: the scenario is drafted by conversation; the composer below is ready. */
export function ScenarioTaskIntro({ task, onExample }: { task: Extract<AssistantTask, { kind: "escenario" }>; onExample: (text: string) => void }) {
  if (!task.allowed) {
    return (
      <TaskShell icon={<SlidersHorizontal className="size-5" aria-hidden />} title="Crear escenario">
        <Forbidden what="crear escenarios" />
      </TaskShell>
    );
  }
  const examples = [
    "Primera reunión con un cliente escéptico que no conoce el producto",
    "Seguimiento con un cliente que pide datos concretos antes de decidir",
  ];
  return (
    <TaskShell icon={<SlidersHorizontal className="size-5" aria-hidden />} title="Crear escenario" scope={task.scopeLabel}>
      <p className="text-muted-foreground text-sm">
        Describí la visita abajo: perfil del cliente, su actitud y el objetivo. El Asistente arma la propuesta en una tarjeta;
        nada se guarda hasta que toques «Guardar borrador».
      </p>
      <div className="flex flex-wrap gap-2">
        {examples.map((e) => (
          <button key={e} type="button" onClick={() => onExample(`Creá un escenario: ${e}.`)} className="bg-muted hover:bg-muted/70 rounded-full px-3 py-1 text-xs">
            {e}
          </button>
        ))}
      </div>
    </TaskShell>
  );
}

/** «Agregar producto»: fields + preview; the product exists only after «Agregar producto». */
export function ProductTaskForm({
  task,
  conversationId,
  onDone,
}: {
  task: Extract<AssistantTask, { kind: "producto" }>;
  conversationId: () => string;
  onDone: Done;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState("");
  // Countries (Latin America): the working market's country first by default.
  const defaultCode = task.markets.find((m) => m.id === task.defaultMarketId)?.code ?? task.markets[0]?.code;
  const [codes, setCodes] = useState<string[]>(defaultCode && LATAM_CODES.includes(defaultCode as never) ? [defaultCode] : []);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const clientId = useRef<string | null>(null);
  if (!task.allowed) {
    return (
      <TaskShell icon={<Package className="size-5" aria-hidden />} title="Agregar producto">
        <Forbidden what="agregar productos al catálogo" />
      </TaskShell>
    );
  }
  const clean = name.replace(/\s+/g, " ").trim();
  // Same rule as the server: an existing product is associated with the countries, never duplicated.
  const existing = clean.length >= 2 ? task.catalog.find((p) => isSameProduct(p, { name: clean })) : undefined;
  const chosenIds = codes.map((c) => task.markets.find((m) => m.code === c)?.id).filter(Boolean) as string[];
  const alreadyEverywhere = !!existing && codes.length > 0 && chosenIds.length === codes.length && chosenIds.every((id) => existing.marketIds.includes(id));
  const blocked = !!existing && (!existing.isActive || alreadyEverywhere);
  const ready = clean.length >= 2 && codes.length > 0 && !blocked;
  const toggleCode = (code: string) => setCodes((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  const submit = () =>
    start(async () => {
      setError(null);
      clientId.current ??= crypto.randomUUID();
      const r = await createProductTaskAction(conversationId(), {
        clientMessageId: clientId.current,
        name: clean,
        internalDescription: description,
        categoryId: categoryId || null,
        countryCodes: codes,
      });
      if (r.ok) onDone(r);
      else {
        setError(r.error);
        // A rejected request (e.g. name taken) can be corrected and sent again as a new task.
        if (r.code === "CONFLICT" || r.code === "VALIDATION") clientId.current = null;
      }
    });
  return (
    <TaskShell icon={<Package className="size-5" aria-hidden />} title="Agregar producto">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !pending) submit();
        }}
      >
        <label className="block text-sm">
          <span className="text-muted-foreground text-xs">Nombre del producto (nuevo o uno del catálogo)</span>
          <input
            className={field}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            placeholder="Ej.: nombre comercial del producto"
            list="catalog-products"
            autoFocus
            required
          />
          <datalist id="catalog-products">
            {task.catalog.map((p) => (
              <option key={p.slug} value={p.name} />
            ))}
          </datalist>
        </label>
        <fieldset className="block text-sm" data-product-countries>
          <legend className="text-muted-foreground mb-1 text-xs">Países donde va a estar disponible (podés elegir varios)</legend>
          <div className="flex flex-wrap gap-1.5">
            {LATAM_COUNTRIES.map((c) => {
              const on = codes.includes(c.code);
              return (
                <button
                  key={c.code}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  onClick={() => toggleCode(c.code)}
                  title={c.name}
                  className={cn(
                    "cursor-pointer rounded-full border px-2.5 py-1 text-xs font-medium transition",
                    on ? "bg-primary text-primary-foreground border-primary" : "bg-card hover:bg-muted",
                  )}
                >
                  {c.name}
                </button>
              );
            })}
          </div>
          <span className="text-muted-foreground mt-1 block text-xs">
            Un país que la organización todavía no tiene se crea y quedás asignado. Para un país existente que no tenés asignado, pedí acceso a un administrador.
          </span>
        </fieldset>
        {task.categories.length > 0 && (
          <label className="block text-sm">
            <span className="text-muted-foreground text-xs">Categoría (opcional)</span>
            <select className={field} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">Sin categoría</option>
              {task.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="block text-sm">
          <span className="text-muted-foreground text-xs">Descripción interna (opcional, neutra: sin precios ni mensajes comerciales)</span>
          <textarea className={cn(field, "min-h-20")} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
        </label>
        <div className="bg-muted/50 rounded-xl border p-3 text-sm" data-task-preview>
          <p className="font-medium">{existing && !blocked ? "Se va a asociar" : blocked ? "No se puede agregar" : "Se va a crear"}</p>
          <p className="text-muted-foreground mt-1">
            {existing && !existing.isActive ? (
              <>«{existing.name}» existe en el catálogo pero está inactivo. Pedí a un administrador que lo reactive.</>
            ) : alreadyEverywhere ? (
              <>
                «{existing!.name}» ya está disponible en esos países. Elegilo en el selector Producto · mercado del menú.
              </>
            ) : ready && existing ? (
              <>
                <strong className="text-foreground">«{existing.name}»</strong> ya existe en el catálogo: no se crea otro producto, se habilita también en{" "}
                <strong className="text-foreground">{codes.map((c) => LATAM_COUNTRIES.find((x) => x.code === c)?.name ?? c).join(", ")}</strong>. El contenido base del producto se ve en todos sus países; el de otros países no se
                copia.
              </>
            ) : ready ? (
              <>
                El producto <strong className="text-foreground">«{clean}»</strong>, disponible en <strong className="text-foreground">{codes.map((c) => LATAM_COUNTRIES.find((x) => x.code === c)?.name ?? c).join(", ")}</strong>. Queda sin
                material ni fichas: los representantes de esos países lo ven en el selector, sin contenido hasta que se aprueben fichas.
              </>
            ) : (
              "Completá el nombre y elegí al menos un país."
            )}
          </p>
        </div>
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={!ready || pending}>
          {pending ? "Agregando…" : existing && !blocked ? "Habilitar en los países elegidos" : "Agregar producto"}
        </Button>
      </form>
    </TaskShell>
  );
}

/**
 * «Cargar material» / «Generar fichas»: lote fields + files + preview. Confirming creates the lote
 * (or uses the lote of origin while it accepts files) and transfers the files; processing (which
 * generates the card proposals) is started from the card with its own confirmation.
 */
export function ImportTaskForm({
  task,
  conversationId,
  onDone,
  maxFileMb,
}: {
  task: Extract<AssistantTask, { kind: "material" | "fichas" }>;
  conversationId: () => string;
  onDone: Done;
  maxFileMb: number;
}) {
  const source = task.sourceBatch;
  const intoSource = !!source?.acceptsFiles;
  const [title, setTitle] = useState(task.suggestedTitle);
  const [confidentiality, setConfidentiality] = useState<string>("confidential");
  const [audience, setAudience] = useState<AudienceChoice | null>(null);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const picker = useRef<HTMLInputElement>(null);
  const clientId = useRef<string | null>(null);
  const label = task.kind === "fichas" ? "Generar fichas" : "Cargar material";
  if (!task.allowed) {
    return (
      <TaskShell icon={<FileUp className="size-5" aria-hidden />} title={label}>
        <Forbidden what="cargar documentos" />
      </TaskShell>
    );
  }

  const add = (list: FileList | File[] | null) => {
    const picked = Array.from(list ?? []);
    if (!picked.length) return;
    const ok = picked.filter((f) => ACCEPTED_IMPORT_EXT.some((e) => f.name.toLowerCase().endsWith(e)));
    setNotice(ok.length < picked.length ? "Algunos archivos no tienen un formato admitido (PDF, DOCX, TXT, MD, PPTX, PNG, JPG o ZIP)." : null);
    setFiles((prev) => [
      ...prev,
      ...ok.map((f) => {
        const localId = newLocalId();
        registerFile(localId, f);
        return { localId, name: f.name, size: f.size, type: f.type || "application/octet-stream" };
      }),
    ]);
  };
  const cleanTitle = title.replace(/\s+/g, " ").trim();
  const ready = files.length > 0 && (intoSource || cleanTitle.length >= 3);
  const conf = CONF.find((c) => c.value === confidentiality)!;
  const submit = () =>
    start(async () => {
      setError(null);
      clientId.current ??= crypto.randomUUID();
      const r = await createImportTaskAction(conversationId(), {
        clientMessageId: clientId.current,
        title: cleanTitle,
        confidentiality,
        files,
        sourceBatchId: source?.id ?? null,
        audience: intoSource ? null : audience,
      });
      if (r.ok) onDone(r);
      else {
        setError(r.error);
        if (r.code === "VALIDATION" || r.code === "FORBIDDEN") clientId.current = null;
      }
    });

  return (
    <TaskShell icon={<FileUp className="size-5" aria-hidden />} title={label} scope={task.scopeLabel}>
      {task.kind === "fichas" && (
        <p className="text-muted-foreground text-sm">
          Las fichas se generan a partir del material que cargues: el procesamiento propone fichas pendientes de revisión; nada se publica sin aprobación.
        </p>
      )}
      {source && (
        <p className="bg-muted/50 rounded-xl border px-3 py-2 text-sm" data-task-source>
          Lote de origen: <strong>{source.title}</strong> · {source.statusLabel}.{" "}
          {intoSource ? "Los archivos se suman a ese lote." : "Ya no acepta archivos: los nuevos van a un lote nuevo."}{" "}
          <Link href={source.href} className="text-teal font-medium underline">
            Ver procesamiento
          </Link>
        </p>
      )}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !pending) submit();
        }}
      >
        {!intoSource && (
          <>
            <label className="block text-sm">
              <span className="text-muted-foreground text-xs">Nombre del lote</span>
              <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required />
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground text-xs">Confidencialidad</span>
              <select className={field} value={confidentiality} onChange={(e) => setConfidentiality(e.target.value)}>
                {CONF.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
              <span className="text-muted-foreground mt-1 block text-xs">{conf.hint}</span>
            </label>
            <AudiencePicker value={audience} onChange={setAudience} disabled={pending} />
          </>
        )}
        <div
          className="hover:border-teal flex flex-col items-center gap-2 rounded-2xl border border-dashed p-5 text-center text-sm"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            add(e.dataTransfer.files);
          }}
        >
          <UploadCloud className="text-teal size-6" aria-hidden />
          <p>Arrastrá los archivos o un ZIP acá</p>
          <Button type="button" size="sm" variant="outline" onClick={() => picker.current?.click()}>
            Elegir archivos
          </Button>
          <p className="text-muted-foreground text-xs">PDF, DOCX, TXT, MD, PPTX, PNG, JPG o ZIP · hasta {maxFileMb} MB por archivo</p>
          <input
            ref={picker}
            type="file"
            multiple
            className="sr-only"
            accept={ACCEPTED_IMPORT_EXT.join(",")}
            onChange={(e) => {
              add(e.target.files);
              e.target.value = "";
            }}
            data-task-files
          />
        </div>
        {notice && <p className="text-warning text-xs">{notice}</p>}
        {files.length > 0 && (
          <ul className="space-y-1 text-sm" aria-label="Archivos elegidos">
            {files.map((f) => (
              <li key={f.localId} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5">
                <span className="min-w-0 truncate">{f.name}</span>
                <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs">
                  {formatBytes(f.size)}
                  <button type="button" onClick={() => setFiles((p) => p.filter((x) => x.localId !== f.localId))} aria-label={`Quitar ${f.name}`}>
                    <X className="size-3.5" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="bg-muted/50 rounded-xl border p-3 text-sm" data-task-preview>
          <p className="font-medium">Se va a {intoSource ? "agregar" : "crear"}</p>
          <p className="text-muted-foreground mt-1">
            {files.length === 0
              ? "Elegí al menos un archivo."
              : intoSource
                ? `${files.length === 1 ? "1 archivo" : `${files.length} archivos`} en el lote «${source!.title}» (${task.scopeLabel}).`
                : cleanTitle.length < 3
                  ? "Indicá el nombre del lote."
                  : `El lote «${cleanTitle}» en ${task.scopeLabel}, confidencialidad ${conf.label.toLowerCase()}, con ${files.length === 1 ? "1 archivo" : `${files.length} archivos`}.`}{" "}
            Después vas a confirmar «Iniciar procesamiento» en la tarjeta para generar las propuestas de fichas.
          </p>
        </div>
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={!ready || pending}>
          {pending ? "Creando el lote…" : intoSource ? "Agregar y transferir archivos" : "Crear lote y transferir archivos"}
        </Button>
      </form>
    </TaskShell>
  );
}

export function ProductCard({ view }: { view: ProductArtifactView }) {
  return (
    <article className="bg-card shadow-card w-full space-y-3 rounded-2xl border p-4" data-artifact={view.id} aria-label="Producto agregado">
      <header className="flex items-start gap-2">
        <CheckCircle2 className="text-success mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="min-w-0">
          <p className="font-semibold">{view.product.name}</p>
          <p className="text-muted-foreground text-sm">
            {view.associated ? "Producto existente habilitado" : "Producto agregado"} · disponible en{" "}
            {(view.markets ?? [view.market]).map((m) => m.name || m.code).join(", ")}
          </p>
          {view.product.description && <p className="text-muted-foreground mt-1 text-xs">{view.product.description}</p>}
          {!!view.otherLanguageMarkets?.length && (
            <p className="bg-warning-soft mt-2 rounded-lg px-2 py-1 text-xs">
              {view.otherLanguageMarkets.join(", ")} usa otro idioma que el idioma base del producto. Por ahora no hay traducciones.
            </p>
          )}
        </div>
      </header>
      <footer className="flex flex-wrap gap-2 border-t pt-3">
        <a href={view.links.select} className={buttonVariants({ size: "sm" })} data-select-product>
          Seleccionar {view.product.name} · {view.market.name || view.market.code}
        </a>
        <a href={view.links.material} className={buttonVariants({ size: "sm", variant: "outline" })}>
          Cargar material
        </a>
        <a href={view.links.knowledge} className={buttonVariants({ size: "sm", variant: "outline" })}>
          <ExternalLink className="size-3.5" aria-hidden /> Abrir en Conocimiento
        </a>
      </footer>
    </article>
  );
}


/** «Plan de capacitación» (plan-mode products): opens the plan card in the conversation. */
export function PlanTaskIntro({ task, conversationId, onDone }: { task: Extract<AssistantTask, { kind: "plan" }>; conversationId: () => string; onDone: Done }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const clientId = useRef<string | null>(null);
  const icon = <GraduationCap className="size-5" aria-hidden />;
  if (!task.allowed) {
    return (
      <TaskShell icon={icon} title="Plan de capacitación">
        <Forbidden what="gestionar el plan de capacitación" />
      </TaskShell>
    );
  }
  if (!task.planMode) {
    return (
      <TaskShell icon={icon} title="Plan de capacitación" scope={task.scopeLabel}>
        <p className="text-muted-foreground rounded-xl border p-3 text-sm">Este producto se gestiona aprobando fichas. El plan se revisa en Programa.</p>
      </TaskShell>
    );
  }
  const open = () =>
    start(async () => {
      setError(null);
      clientId.current ??= crypto.randomUUID();
      const r = await openPlanTaskAction(conversationId(), clientId.current);
      if (r.ok) onDone(r);
      else setError(r.error);
    });
  return (
    <TaskShell icon={icon} title="Plan de capacitación" scope={task.scopeLabel}>
      <p className="text-muted-foreground text-sm">
        {task.hasPlan
          ? "El plan se armó a partir de toda la documentación integrada. Revisalo y pedime cambios: una fase, un tema, una diapositiva o un dato. Las fichas no se revisan una por una: publicar el plan aprueba el conocimiento que usa."
          : "Todavía no hay un plan: se arma solo cuando termina de integrarse la documentación que subas."}
      </p>
      {task.hasPlan && (
        <Button onClick={open} disabled={pending}>
          {pending ? "Abriendo…" : "Abrir el plan"}
        </Button>
      )}
      {error && (
        <p role="alert" className="bg-destructive-soft text-destructive rounded-xl p-2.5 text-xs">
          {error}
        </p>
      )}
    </TaskShell>
  );
}
