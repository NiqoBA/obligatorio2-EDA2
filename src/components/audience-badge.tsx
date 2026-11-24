import { audienceLabel } from "@/lib/audience";
import { cn } from "@/lib/utils";

/** «Base» or the country codes of a piece of content (multi-market scope). */
export function AudienceBadge({
  scope,
  audienceMarketIds,
  codeOf,
  className,
}: {
  scope: "base" | "markets";
  audienceMarketIds: string[];
  codeOf: (marketId: string) => string | undefined;
  className?: string;
}) {
  return (
    <span
      data-audience={scope}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase",
        scope === "base" ? "border-teal/40 text-teal bg-teal/5" : "text-muted-foreground",
        className,
      )}
    >
      {audienceLabel({ scope, audienceMarketIds }, codeOf)}
    </span>
  );
}
