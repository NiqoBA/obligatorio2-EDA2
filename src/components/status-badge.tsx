import { Pill, type Tone } from "@/components/kit";
import {
  CARD_STATUS_LABEL,
  CONFIDENTIALITY_LABEL,
  JOB_STATUS_LABEL,
  USAGE_LABEL,
  VALIDITY_LABEL,
  VERSION_STATUS_LABEL,
} from "@/lib/labels";

/* Real domain states rendered with the mockup's Pill styles. */

const STATUS_TONE: Record<string, Tone> = {
  approved: "success",
  processed: "success",
  succeeded: "success",
  pending_review: "warning",
  text_only: "warning",
  empty: "warning",
  draft: "navy",
  uploaded: "info",
  processing: "info",
  queued: "info",
  running: "info",
  rejected: "danger",
  failed: "danger",
  archived: "muted",
  superseded: "muted",
  cancelled: "muted",
};

export function StatusBadge({ kind, value }: { kind: "card" | "version" | "job"; value: string }) {
  const label = (kind === "card" ? CARD_STATUS_LABEL : kind === "version" ? VERSION_STATUS_LABEL : JOB_STATUS_LABEL)[value] ?? value;
  return <Pill tone={STATUS_TONE[value] ?? "muted"}>{label}</Pill>;
}

const VALIDITY_TONE: Record<string, Tone> = {
  in_force: "success",
  expiring_soon: "warning",
  expired: "danger",
  invalidated: "danger",
};

export function ValidityBadge({ value }: { value: string }) {
  if (value === "not_approved") return null;
  return <Pill tone={VALIDITY_TONE[value] ?? "muted"}>{VALIDITY_LABEL[value] ?? value}</Pill>;
}

/** Usage classification (mockup "categoría": educativo / interno / comercial). */
export const USAGE_TONE: Record<string, Tone> = {
  scientific_educational: "teal",
  internal_operational: "navy",
  commercial_authorized: "info",
  pending_review: "muted",
};

export function UsageBadge({ value }: { value: string }) {
  return <Pill tone={USAGE_TONE[value] ?? "muted"}>{USAGE_LABEL[value] ?? value}</Pill>;
}

export function ConfidentialityBadge({ value }: { value: string }) {
  return <Pill tone={value === "confidential" ? "danger" : value === "internal" ? "navy" : "muted"}>{CONFIDENTIALITY_LABEL[value] ?? value}</Pill>;
}
