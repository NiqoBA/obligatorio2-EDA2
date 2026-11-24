/** Canonical application routes (Spanish URLs from the UX mockup). */
export const routes = {
  home: "/",
  managerHome: "/gerente",
  knowledge: "/gerente/conocimiento",
  document: (id: string) => `/gerente/conocimiento/${id}`,
  references: "/gerente/conocimiento/referencias",
  importBatches: "/gerente/conocimiento/importar",
  importBatch: (id: string) => `/gerente/conocimiento/importar/${id}`,
  importProposal: (batchId: string, proposalId: string) =>
    `/gerente/conocimiento/importar/${batchId}/propuesta/${proposalId}`,
  cardsReview: "/gerente/fichas",
  program: "/gerente/programa",
  training: "/capacitacion",
  trainingObjective: (objectiveId: string) => `/capacitacion/objetivos/${objectiveId}`,
  trainingCard: (objectiveId: string, cardId: string) => `/capacitacion/objetivos/${objectiveId}/fichas/${cardId}`,
  trainingPresentation: (phaseOrder: number, ctx: { objectiveId?: string; slide?: string; cardId?: string; detail?: boolean } = {}) => {
    const p = new URLSearchParams();
    if (ctx.objectiveId) p.set("objetivo", ctx.objectiveId);
    if (ctx.cardId) p.set("ficha", ctx.cardId);
    if (ctx.detail) p.set("detalle", "1");
    if (ctx.slide) p.set("d", ctx.slide);
    const qs = p.toString();
    return `/capacitacion/presentaciones/fase/${phaseOrder}${qs ? `?${qs}` : ""}`;
  },
  trainingComplementary: "/capacitacion/presentaciones/material-complementario",
  trainingCoach: (ctx: { objectiveId?: string; cardId?: string; q?: string } = {}) => {
    const p = new URLSearchParams();
    if (ctx.objectiveId) p.set("objetivo", ctx.objectiveId);
    if (ctx.cardId) p.set("ficha", ctx.cardId);
    if (ctx.q) p.set("q", ctx.q);
    const qs = p.toString();
    return `/capacitacion/coach${qs ? `?${qs}` : ""}`;
  },
  /** «Coach» (menú lateral): chat general; `chatId` reopens a conversation. */
  coach: (chatId?: string) => (chatId ? `/coach?chat=${chatId}` : "/coach"),
  curriculumProposal: (id: string) => `/gerente/programa/propuestas/${id}`,
  cardReview: (id: string) => `/gerente/fichas?ficha=${id}`,
  card: (id: string, versionId?: string) => `/fichas/${id}${versionId ? `?v=${versionId}` : ""}`,
  cardEdit: (id: string) => `/fichas/${id}/editar`,
  search: "/busqueda",
  reps: "/gerente/representantes",
  rep: (id: string) => `/gerente/representantes/${id}`,
  users: "/admin/users",
  policies: "/admin/policies",
} as const;

/**
 * «Volver a la presentación»: only same-site presentation paths are accepted (no open redirects).
 */
export function presentationReturnPath(v: string | string[] | undefined | null): string | null {
  const s = Array.isArray(v) ? v[0] : v;
  if (!s || s.length > 500 || s.includes("//") || s.includes("\\")) return null;
  return /^\/(capacitacion\/presentaciones|gerente\/programa\/propuestas)\/[A-Za-z0-9/_\-]*(\?d=[A-Za-z0-9%:_\-]*)?$/.test(s) ? s : null;
}
