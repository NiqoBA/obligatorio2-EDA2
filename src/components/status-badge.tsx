import { Badge } from "@/components/ui/badge";
import { CARD_STATUS_LABEL, JOB_STATUS_LABEL, USAGE_LABEL, VALIDITY_LABEL, VERSION_STATUS_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";

const TONE: Record<string, string> = {
  // positive
  approved: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  processed: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  succeeded: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  // attention
  pending_review: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  text_only: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  empty: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  // in progress
  uploaded: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  processing: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  queued: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  running: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  // negative
  rejected: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  failed: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
};

export function StatusBadge({ kind, value }: { kind: "card" | "version" | "job"; value: string }) {
  const label = (kind === "card" ? CARD_STATUS_LABEL : kind === "version" ? VERSION_STATUS_LABEL : JOB_STATUS_LABEL)[value] ?? value;
  return (
    <Badge variant="secondary" className={cn(TONE[value])}>
      {label}
    </Badge>
  );
}

const VALIDITY_TONE: Record<string, string> = {
  in_force: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  expiring_soon: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  expired: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  invalidated: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
};

export function ValidityBadge({ value }: { value: string }) {
  if (value === "not_approved") return null;
  return (
    <Badge variant="secondary" className={cn(VALIDITY_TONE[value])}>
      {VALIDITY_LABEL[value] ?? value}
    </Badge>
  );
}

export function UsageBadge({ value }: { value: string }) {
  return (
    <Badge variant="outline" className={cn(value === "commercial_authorized" && "border-violet-400 text-violet-800 dark:text-violet-300")}>
      {USAGE_LABEL[value] ?? value}
    </Badge>
  );
}
