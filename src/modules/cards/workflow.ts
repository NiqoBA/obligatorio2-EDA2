import { DomainError } from "@/lib/errors";
import { type Actor, can } from "@/modules/auth/permissions";

/**
 * Pure business rules of the card review workflow (no I/O), so they can be
 * unit-tested exhaustively.
 *
 *   draft ──submit──▶ pending_review ──approve (scientific)──▶ approved (published, in force until expiresAt)
 *                          │                                   │  ├─ authorize commercial (separate permission)
 *                          └──reject──▶ rejected               │  ├─ revalidate (extends validity)
 *                                                              │  └─ invalidate (critical change)
 *                                                              ▼ new approved version
 *                                                          superseded
 *
 * Separation of duties: nobody approves, commercially authorizes or revalidates
 * a version they authored. A single non-author with both permissions may
 * complete both approvals. Editing always creates a new version.
 */

export type CardStatus = "draft" | "pending_review" | "approved" | "rejected" | "archived" | "superseded";
export type UsageClassification =
  | "scientific_educational"
  | "internal_operational"
  | "commercial_authorized"
  | "pending_review";

/** Classifications a scientific approval may assign. Commercial use is a separate step. */
export const APPROVABLE_USAGE = ["scientific_educational", "internal_operational"] as const;

export interface VersionState {
  status: CardStatus;
  authorId: string | null;
}

function assertNotAuthor(actor: Actor, v: VersionState, what: string): void {
  if (v.authorId && v.authorId === actor.userId) {
    throw new DomainError("FORBIDDEN", `No puedes ${what} una versión que tú mismo redactaste (separación de funciones)`);
  }
}

export function assertCanSubmit(v: VersionState): void {
  if (v.status !== "draft") {
    throw new DomainError("INVALID_STATE", "Solo un borrador puede enviarse a revisión");
  }
}

export interface ApprovalDecision {
  usageClassification: string;
}

/**
 * Scientific approval:
 *  - only `pending_review` versions;
 *  - usage must be scientific_educational or internal_operational;
 *  - the author cannot approve their own version.
 */
export function assertCanApprove(
  actor: Actor,
  v: VersionState,
  decision: ApprovalDecision,
  opts: { allowSelfApproval?: boolean } = {},
): void {
  if (!can(actor, "cards:review")) throw new DomainError("FORBIDDEN", "No tienes permiso para revisar fichas");
  if (v.status !== "pending_review") {
    throw new DomainError("INVALID_STATE", "Solo una versión pendiente de revisión puede aprobarse");
  }
  if (!(APPROVABLE_USAGE as readonly string[]).includes(decision.usageClassification)) {
    throw new DomainError(
      "VALIDATION",
      "La aprobación de contenido asigna «Capacitación» o «Interno operativo». El uso en mensajes para clientes se autoriza por separado.",
    );
  }
  // Separation of duties. Only the explicit bulk-approval policy may waive it (audited).
  if (!opts.allowSelfApproval) assertNotAuthor(actor, v, "aprobar");
}

export interface PublishedState extends VersionState {
  inForce: boolean;
  isPublished: boolean;
  usageClassification: UsageClassification;
}

/** Commercial authorization: separate permission, on a published in-force version, not by its author. */
export function assertCanAuthorizeCommercial(actor: Actor, v: PublishedState): void {
  if (!can(actor, "commercial_approve")) {
    throw new DomainError("FORBIDDEN", "La autorización comercial requiere el permiso «commercial_approve»");
  }
  if (!v.isPublished || v.status !== "approved" || !v.inForce) {
    throw new DomainError("INVALID_STATE", "Solo una versión aprobada, publicada y vigente puede autorizarse para mensajes a clientes");
  }
  if (v.usageClassification === "commercial_authorized") {
    throw new DomainError("INVALID_STATE", "Esta versión ya tiene autorización comercial");
  }
  assertNotAuthor(actor, v, "autorizar comercialmente");
}

export function assertCanRevalidate(actor: Actor, v: PublishedState & { invalidated: boolean }): void {
  if (!can(actor, "cards:review")) throw new DomainError("FORBIDDEN", "No tienes permiso para revalidar fichas");
  if (!v.isPublished || v.status !== "approved") {
    throw new DomainError("INVALID_STATE", "Solo la versión publicada puede revalidarse");
  }
  if (v.invalidated) {
    throw new DomainError("INVALID_STATE", "Una versión invalidada no puede revalidarse: crea una nueva versión");
  }
  if (v.usageClassification === "commercial_authorized" && !can(actor, "commercial_approve")) {
    throw new DomainError("FORBIDDEN", "Revalidar contenido comercial requiere también el permiso «commercial_approve»");
  }
  assertNotAuthor(actor, v, "revalidar");
}

export const MIN_REASON = 10;

export function assertCanInvalidate(actor: Actor, v: PublishedState & { invalidated: boolean }, reason: string): void {
  if (!can(actor, "cards:review")) throw new DomainError("FORBIDDEN", "No tienes permiso para invalidar fichas");
  if (!v.isPublished || v.status !== "approved") {
    throw new DomainError("INVALID_STATE", "Solo la versión publicada puede invalidarse");
  }
  if (v.invalidated) throw new DomainError("INVALID_STATE", "La versión ya está invalidada");
  if (reason.trim().length < MIN_REASON) {
    throw new DomainError("VALIDATION", `Indica el cambio crítico que motiva la invalidación (mínimo ${MIN_REASON} caracteres)`);
  }
}

export const MIN_REJECTION_NOTES = MIN_REASON;

export function assertCanReject(actor: Actor, v: VersionState, notes: string): void {
  if (!can(actor, "cards:review")) throw new DomainError("FORBIDDEN", "No tienes permiso para revisar fichas");
  if (v.status !== "pending_review") {
    throw new DomainError("INVALID_STATE", "Solo una versión pendiente de revisión puede rechazarse");
  }
  if (notes.trim().length < MIN_REJECTION_NOTES) {
    throw new DomainError("VALIDATION", `Indica el motivo del rechazo (mínimo ${MIN_REJECTION_NOTES} caracteres)`);
  }
}

/** Status the previous *current* version takes when a new version is created. */
export function statusAfterNewVersion(previous: CardStatus): CardStatus {
  // Approved stays approved (still published until the new one is approved);
  // rejected/archived/superseded keep their status for history.
  return previous === "draft" || previous === "pending_review" ? "superseded" : previous;
}
