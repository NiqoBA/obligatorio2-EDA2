/** Spanish UI labels for domain enums. */

export const ROLE_LABEL = { admin: "Administrador", manager: "Gerente / Capacitador", representative: "Representante" } as const;

export const DOCUMENT_TYPE_LABEL: Record<string, string> = {
  scientific_presentation: "Presentación del producto",
  publication: "Publicación o informe",
  product_manual: "Manual del producto",
  commercial_guide: "Guía comercial",
  sop: "SOP",
  faq: "Preguntas frecuentes",
  partner_material: "Material de socio o proveedor",
  other: "Otro",
};

export const VERSION_STATUS_LABEL: Record<string, string> = {
  uploaded: "En cola",
  processing: "Procesando",
  processed: "Procesado",
  text_only: "Solo texto (sin IA)",
  empty: "Sin texto extraíble",
  failed: "Error",
};

export const JOB_STATUS_LABEL: Record<string, string> = {
  queued: "En cola",
  running: "En curso",
  succeeded: "Completado",
  failed: "Fallido",
  cancelled: "Cancelado",
};

export const CARD_STATUS_LABEL: Record<string, string> = {
  draft: "Borrador",
  pending_review: "Pendiente de revisión",
  approved: "Aprobada",
  rejected: "Rechazada",
  archived: "Archivada",
  superseded: "Reemplazada",
};

export const USAGE_LABEL: Record<string, string> = {
  scientific_educational: "Capacitación",
  internal_operational: "Interno operativo",
  commercial_authorized: "Mensaje autorizado para clientes",
  pending_review: "Pendiente de clasificación",
};

export const DIFFICULTY_LABEL: Record<string, string> = {
  basic: "Básico",
  intermediate: "Intermedio",
  advanced: "Avanzado",
};

export const ORIGIN_LABEL: Record<string, string> = {
  ai_extraction: "Extraída por IA",
  manual: "Edición manual",
  research: "Investigación",
};

export const APPROVAL_ACTION_LABEL: Record<string, string> = {
  submitted: "Enviada a revisión",
  approved: "Aprobada",
  rejected: "Rechazada",
  commercially_authorized: "Autorizada para clientes",
  archived: "Archivada",
  revalidated: "Revalidada",
  invalidated: "Invalidada",
};

export const CONTENT_TYPE_LABEL: Record<string, string> = {
  scientific_evidence: "Datos y respaldo",
  product_information: "Información de producto",
  commercial_message: "Mensaje comercial",
  sop: "SOP / proceso operativo",
  pricing: "Precios",
};

export const VALIDITY_LABEL: Record<string, string> = {
  in_force: "Vigente",
  expiring_soon: "Vence pronto",
  expired: "Vencida",
  invalidated: "Invalidada",
  not_approved: "No publicada",
};

export const CONFIDENTIALITY_LABEL: Record<string, string> = {
  public: "Pública",
  internal: "Interna (no confidencial)",
  confidential: "Confidencial",
};

export const PERMISSION_LABEL: Record<string, string> = {
  commercial_approve: "Autorizar mensajes para clientes (commercial_approve)",
};

export function formatDay(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return new Intl.DateTimeFormat("es-MX", { dateStyle: "medium" }).format(new Date(d));
}

export function formatDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short" }).format(new Date(d));
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const ACTIVITY_LABEL: Record<string, string> = {
  "document.uploaded": "cargó un documento",
  "document.version_uploaded": "cargó una nueva versión de documento",
  "document.ai_extraction_completed": "Extracción con IA completada",
  "card.version_created": "editó una ficha",
  "card.approved": "aprobó el contenido de una ficha",
  "card.rejected": "rechazó una ficha",
  "card.commercially_authorized": "autorizó una ficha para mensajes a clientes",
  "card.revalidated": "revalidó una ficha",
  "card.invalidated": "invalidó una ficha",
  "card.archived": "archivó una ficha",
};
