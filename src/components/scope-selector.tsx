"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { AlertTriangle, Check, ChevronsUpDown, Loader2, Package, Plus, Search } from "lucide-react";
import { cn } from "@/lib/utils";

export type ScopeOption = {
  productId: string;
  productName: string;
  marketId: string;
  marketCode: string;
  marketName: string;
};

/**
 * «Producto · mercado» block of the sidebar, as a selector of the valid combinations of the user
 * (each product × market separately). Choosing one stores it on the server (validated) and reloads
 * the current section for it; meanwhile the page is covered so content of the previous product is
 * never shown as if it were the new one. Managers get «Agregar producto» (Asistente task).
 */
export function ScopeSelector({
  options,
  current,
  stale,
  addProductHref,
  action,
  heading = "Producto · mercado",
}: {
  options: ScopeOption[];
  current: ScopeOption | null;
  /** The previous selection is no longer authorized (the current one is a fallback). */
  stale: boolean;
  addProductHref: string | null;
  action: (fd: FormData) => Promise<void>;
  /** Header of the block (representatives with several countries: «Mercado de la visita»). */
  heading?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [choosing, setChoosing] = useState<ScopeOption | null>(null);
  const [pending, start] = useTransition();
  const root = useRef<HTMLDivElement>(null);
  const path = usePathname();
  const key = (o: ScopeOption) => `${o.productId}:${o.marketId}`;
  const interactive = options.length > 1 || !!addProductHref;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => root.current && !root.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Grouped by product (catalog order), each market a separate option.
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = q ? options.filter((o) => `${o.productName} ${o.marketName} ${o.marketCode}`.toLowerCase().includes(q)) : options;
    const map = new Map<string, { productName: string; items: ScopeOption[] }>();
    for (const o of shown) {
      const g = map.get(o.productId) ?? { productName: o.productName, items: [] };
      g.items.push(o);
      map.set(o.productId, g);
    }
    return [...map.values()];
  }, [options, query]);

  const choose = (o: ScopeOption) => {
    setOpen(false);
    if (current && key(o) === key(current) && !stale) return;
    setChoosing(o);
    const fd = new FormData();
    fd.set("scope", key(o));
    fd.set("to", `${path}${window.location.search}`);
    start(() => action(fd));
  };

  const label = (
    <>
      <span className="text-sidebar-foreground/60 block text-[10px] font-semibold tracking-wider uppercase">{heading}</span>
      {current ? (
        <>
          <span className="text-sidebar-accent-foreground mt-0.5 block truncate text-sm font-semibold" data-scope-product>
            {current.productName}
          </span>
          <span className="text-sidebar-foreground block truncate text-xs" data-scope-market>
            {current.marketName}
          </span>
        </>
      ) : (
        <span className="text-sidebar-accent-foreground mt-0.5 block text-sm font-semibold">Sin producto</span>
      )}
    </>
  );

  return (
    <div ref={root} className="relative" data-scope-selector={current ? key(current) : ""}>
      {interactive ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="bg-sidebar-accent hover:bg-sidebar-border/60 flex w-full cursor-pointer items-center gap-2 rounded-xl p-3 text-left transition"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={current ? `Producto y mercado: ${current.productName} · ${current.marketName}. Cambiar` : "Elegir producto y mercado"}
        >
          <span className="min-w-0 flex-1">{label}</span>
          {pending ? <Loader2 className="text-sidebar-foreground size-4 shrink-0 animate-spin" /> : <ChevronsUpDown className="text-sidebar-foreground size-4 shrink-0" aria-hidden />}
        </button>
      ) : (
        <div className="bg-sidebar-accent rounded-xl p-3">{label}</div>
      )}

      {stale && (
        <p className="bg-warning-soft text-foreground mt-2 flex gap-1.5 rounded-lg p-2 text-[11px] leading-snug" role="status" data-scope-stale>
          <AlertTriangle className="text-warning mt-px size-3.5 shrink-0" aria-hidden />
          <span>
            Tu selección anterior ya no está disponible para tu usuario: estás viendo {current?.productName} · {current?.marketName}.{" "}
            {interactive && (
              <button type="button" onClick={() => setOpen(true)} className="font-semibold underline">
                Ver opciones vigentes
              </button>
            )}
          </span>
        </p>
      )}

      {open && (
        <div
          className="bg-popover text-popover-foreground ring-foreground/10 absolute top-full right-0 left-0 z-40 mt-1 overflow-hidden rounded-xl text-sm shadow-lg ring-1"
          data-scope-menu
        >
          {options.length > 7 && (
            <div className="border-b p-2">
              <label className="flex items-center gap-2 rounded-md border px-2">
                <Search className="text-muted-foreground size-3.5" aria-hidden />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar producto o mercado"
                  className="h-8 min-w-0 flex-1 bg-transparent text-xs outline-none"
                  aria-label="Buscar producto o mercado"
                />
              </label>
            </div>
          )}
          <div role="listbox" aria-label="Productos y mercados" className="max-h-[min(60vh,22rem)] overflow-y-auto py-1">
            {options.length === 0 ? (
              <p className="text-muted-foreground px-3 py-2 text-xs">Todavía no tenés productos disponibles.</p>
            ) : groups.length === 0 ? (
              <p className="text-muted-foreground px-3 py-2 text-xs">Sin coincidencias.</p>
            ) : (
              groups.map((g) => (
                <div key={g.productName} className="py-0.5">
                  <p className="text-muted-foreground flex items-center gap-1.5 px-3 pt-1.5 pb-0.5 text-[11px] font-semibold">
                    <Package className="size-3" aria-hidden /> {g.productName}
                  </p>
                  {g.items.map((o) => {
                    const selected = !!current && key(o) === key(current);
                    return (
                      <button
                        key={key(o)}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => choose(o)}
                        className={cn("hover:bg-muted flex w-full items-center gap-2 py-1.5 pr-3 pl-7 text-left", selected && "bg-muted/60 font-medium")}
                        data-scope-option={key(o)}
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {o.marketName} <span className="text-muted-foreground text-xs">({o.marketCode})</span>
                        </span>
                        {selected && <Check className="size-3.5 shrink-0" aria-label="Seleccionado" />}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
          {addProductHref && (
            // Full navigation: the task route validates the context and opens the Asistente.
            <a href={addProductHref} className="hover:bg-muted flex items-center gap-2 border-t px-3 py-2.5 font-medium" data-add-product>
              <Plus className="size-4" aria-hidden /> Agregar producto
            </a>
          )}
        </div>
      )}

      {pending &&
        choosing &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="bg-background/85 fixed inset-0 z-[60] grid place-items-center backdrop-blur-sm lg:left-64" role="status" aria-live="polite" data-scope-switching>
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Cargando {choosing.productName} · {choosing.marketName}…
            </p>
          </div>,
          document.body,
        )}
    </div>
  );
}
