"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { AudienceChoice } from "@/modules/assistant/contracts";
import { cn } from "@/lib/utils";

/** Audience options of the working product, computed on the server from the actor's real access. */
export interface AudienceUiOptions {
  markets: { id: string; code: string; name: string }[];
  /** «Base» allowed: administrators, or managers with every market of the product. */
  canBase: boolean;
  /** Working market: the default audience (as before the multi-market model). */
  currentMarketId: string;
}

const Ctx = createContext<AudienceUiOptions | null>(null);

export function AudienceOptionsProvider({ value, children }: { value: AudienceUiOptions | null; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAudienceOptions() {
  return useContext(Ctx);
}

/**
 * «¿Para qué países?»: Base (every country of the product) or a set of countries. Hidden when there
 * is nothing to choose (one country and no base allowed): the content stays in the working market.
 */
export function AudiencePicker({
  value,
  onChange,
  disabled,
}: {
  value: AudienceChoice | null | undefined;
  onChange: (v: AudienceChoice) => void;
  disabled?: boolean;
}) {
  const o = useAudienceOptions();
  if (!o || (o.markets.length <= 1 && !o.canBase)) return null;
  const current: AudienceChoice = value ?? { scope: "markets", marketIds: [o.currentMarketId] };
  const toggle = (id: string) => {
    const set = new Set(current.scope === "markets" ? current.marketIds : []);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    onChange({ scope: "markets", marketIds: [...set] });
  };
  const chip = (active: boolean) =>
    cn(
      "cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50",
      active ? "bg-primary text-primary-foreground border-primary" : "bg-card hover:bg-muted",
    );
  return (
    <fieldset className="space-y-1.5" data-audience-picker>
      <legend className="text-muted-foreground mb-1 block text-[11px] font-medium">¿Para qué países?</legend>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          role="radio"
          aria-checked={current.scope === "base"}
          disabled={disabled || !o.canBase}
          title={o.canBase ? undefined : "Solo un administrador o un gerente con todos los países del producto puede crear contenido base."}
          onClick={() => onChange({ scope: "base", marketIds: [] })}
          className={chip(current.scope === "base")}
        >
          Base · todos los países
        </button>
        {o.markets.map((m) => (
          <button
            key={m.id}
            type="button"
            role="checkbox"
            aria-checked={current.scope === "markets" && current.marketIds.includes(m.id)}
            disabled={disabled}
            onClick={() => toggle(m.id)}
            className={chip(current.scope === "markets" && current.marketIds.includes(m.id))}
            title={m.name}
          >
            {m.code}
          </button>
        ))}
      </div>
      {!o.canBase && <p className="text-muted-foreground text-[11px]">«Base» requiere un administrador o un gerente con todos los países del producto.</p>}
      {current.scope === "markets" && current.marketIds.length === 0 && <p className="text-destructive text-[11px]">Elegí al menos un país o «Base».</p>}
    </fieldset>
  );
}
