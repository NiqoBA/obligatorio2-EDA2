import { DomainError } from "@/lib/errors";

/**
 * Content validity rules (pure, no I/O). An approved version is OFFICIAL only
 * while it is in force: not invalidated and `now < expiresAt`. Expiry never
 * deletes anything: versions, evidence and history remain for traceability.
 */

export type ContentType = "scientific_evidence" | "product_information" | "commercial_message" | "sop" | "pricing";

export interface ValidityPolicy {
  contentType: ContentType;
  validityMonths: number | null;
  requiresExplicitExpiry: boolean;
}

/** Initial policies approved by the PM. Stored per organization and editable. */
export const DEFAULT_VALIDITY_POLICIES: ValidityPolicy[] = [
  { contentType: "scientific_evidence", validityMonths: 12, requiresExplicitExpiry: false },
  { contentType: "product_information", validityMonths: 6, requiresExplicitExpiry: false },
  { contentType: "commercial_message", validityMonths: 6, requiresExplicitExpiry: false },
  { contentType: "sop", validityMonths: 12, requiresExplicitExpiry: false },
  { contentType: "pricing", validityMonths: null, requiresExplicitExpiry: true },
];

export function addMonths(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

/**
 * Expiry for an approval/revalidation made at `from`:
 *  - policies requiring an explicit expiry (pricing) need `explicit`;
 *  - otherwise `explicit` may shorten, never extend, the policy period;
 *  - the expiry must be in the future.
 */
export function computeExpiry(policy: ValidityPolicy, from: Date, explicit?: Date | null): Date {
  if (explicit && Number.isNaN(explicit.getTime())) throw new DomainError("VALIDATION", "Fecha de vencimiento inválida");
  if (explicit && explicit.getTime() <= from.getTime()) {
    throw new DomainError("VALIDATION", "La fecha de vencimiento debe ser futura");
  }
  if (policy.requiresExplicitExpiry) {
    if (!explicit) {
      throw new DomainError("VALIDATION", "Este tipo de contenido requiere una fecha de vencimiento explícita");
    }
    return explicit;
  }
  if (policy.validityMonths == null) throw new DomainError("VALIDATION", "Política de vigencia mal configurada");
  const max = addMonths(from, policy.validityMonths);
  if (explicit) {
    if (explicit.getTime() > max.getTime()) {
      throw new DomainError(
        "VALIDATION",
        `El vencimiento no puede superar ${policy.validityMonths} meses para este tipo de contenido`,
      );
    }
    return explicit;
  }
  return max;
}

export interface ValidityState {
  status: string;
  expiresAt: Date | null;
  invalidatedAt: Date | null;
}

export function isInForce(v: ValidityState, now = new Date()): boolean {
  return v.status === "approved" && !v.invalidatedAt && !!v.expiresAt && v.expiresAt.getTime() > now.getTime();
}

export type ValidityLabel = "in_force" | "expiring_soon" | "expired" | "invalidated" | "not_approved";

export const EXPIRING_SOON_DAYS = 30;

export function validityLabel(v: ValidityState, now = new Date()): ValidityLabel {
  if (v.status !== "approved") return "not_approved";
  if (v.invalidatedAt) return "invalidated";
  if (!v.expiresAt || v.expiresAt.getTime() <= now.getTime()) return "expired";
  if (v.expiresAt.getTime() - now.getTime() < EXPIRING_SOON_DAYS * 86_400_000) return "expiring_soon";
  return "in_force";
}
