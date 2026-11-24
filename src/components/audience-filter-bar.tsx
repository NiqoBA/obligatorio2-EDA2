import Link from "next/link";
import { AUDIENCE_FILTER_LABEL, AUDIENCE_FILTERS, type AudienceFilter } from "@/lib/audience";
import { cn } from "@/lib/utils";

/**
 * Manager filter of multi-market content: Todos (any of their countries) / Base / País (specific to
 * the selected country). Rendered only when the product is in more than one country of the actor
 * or there is base content to tell apart (single-country organizations keep the screen as it was).
 */
export function AudienceFilterBar({
  current,
  hrefFor,
  marketLabel,
}: {
  current: AudienceFilter;
  hrefFor: (f: AudienceFilter) => string;
  /** Name of the selected country, shown on the «País» option. */
  marketLabel: string;
}) {
  return (
    <nav className="flex flex-wrap items-center gap-1.5" aria-label="Filtrar por alcance" data-audience-filter>
      <span className="text-muted-foreground mr-1 text-xs">Alcance:</span>
      {AUDIENCE_FILTERS.map((f) => (
        <Link
          key={f}
          href={hrefFor(f)}
          scroll={false}
          aria-current={current === f ? "true" : undefined}
          className={cn(
            "rounded-full border px-3 py-1 text-xs font-medium transition",
            current === f ? "bg-primary text-primary-foreground border-primary" : "bg-card hover:bg-muted",
          )}
        >
          {f === "pais" ? `${AUDIENCE_FILTER_LABEL[f]} · ${marketLabel}` : AUDIENCE_FILTER_LABEL[f]}
        </Link>
      ))}
    </nav>
  );
}
