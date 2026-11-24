/**
 * Dynamic tracking of the simulated physician's objections (pure, unit-testable).
 *
 * The model PROPOSES status changes by objection id; the backend validates them:
 *  - pending → partially_addressed → resolved, with reopened when a closed/addressed concern
 *    comes back (contradiction, new doubt).
 *  - A SCIENTIFIC objection is never resolved by a promise ("le envío la evidencia"): without
 *    substantive scientific content in the representative's turn it stays partially addressed
 *    and flagged as needing documentation.
 *  - Unknown ids are ignored; every accepted change is kept in the objection's history.
 * Objection texts are hidden scenario config: only counts/statuses reach the representative.
 */

import { PROMISE } from "./followup";
import { extractVisitStatements } from "./statements";
import type { FactDetector } from "./statements-generic";

export const OBJECTION_STATUSES = ["pending", "partially_addressed", "resolved", "reopened"] as const;
export type ObjectionStatus = (typeof OBJECTION_STATUSES)[number];

export type ObjectionKind = "scientific" | "communication" | "operational" | "economic" | "other";

export type ObjectionTrack = {
  id: string;
  /** Hidden concern text (never sent to the representative UI). */
  text: string;
  /** Needs scientific substance (evidence, populations, limits) to be resolved. */
  scientific: boolean;
  /** Contextual classification of the whole concern (absent on tracks created before it existed). */
  kind?: ObjectionKind;
  status: ObjectionStatus;
  /** The physician still expects documentation before considering it closed. */
  needsEvidence: boolean;
  history: { turn: number; from: ObjectionStatus; to: ObjectionStatus; reason: string }[];
};

export type ObjectionUpdate = {
  id: string;
  status: ObjectionStatus;
  needsEvidence: boolean;
  reason: string;
};

export type ObjectionChange = { id: string; turn: number; from: ObjectionStatus; to: ObjectionStatus; needsEvidence: boolean };

/**
 * Contextual classification of a concern from its whole wording (not an isolated word).
 * A worry about how the TEAM reads or explains a REPORT is a communication concern — it may need
 * an approved example, but it is not resolved with product data. Order matters: the
 * communication / operational / economic readings win when the sentence is about those subjects.
 */
export function classifyObjection(text: string): ObjectionKind {
  const t = text.toLowerCase();
  const aboutReport = /(informe|reporte|resultado de la prueba|propuesta|presupuesto|contrato)/.test(t);
  const aboutPeople = /(equipo|colegas|residentes|(clientes?|pacientes?|usuarios?) entiend|explicar|comunica)/.test(t);
  if (/(mal)?interpret|entend|leer|comprend|confund/.test(t) && (aboutReport || aboutPeople)) return "communication";
  if (/precio|costo|reembols|cobertura|aseguradora|pago/.test(t)) return "economic";
  if (/log[ií]stic|muestra|env[ií]o|entrega|plazo|tiempo de (respuesta|resultado|entrega)|proceso de (solicitud|compra|contrataci)|tr[aá]mite|disponibilidad|stock/.test(t)) {
    return "operational";
  }
  if (
    /evidencia|estudi|publicaci|datos?\b|fuente|respald|aport(a|e|ar) m[aá]s|validaci|beneficio|candidat|a qui[eé]n (aplica|sirve)|alcance|resultado|exactitud|precisi[oó]n|garant/.test(
      t,
    )
  ) {
    return "scientific";
  }
  return "other";
}


export function initObjections(texts: string[]): ObjectionTrack[] {
  return texts.map((text, i) => ({
    id: `o${i + 1}`,
    text,
    kind: classifyObjection(text),
    scientific: classifyObjection(text) === "scientific",
    status: "pending" as const,
    needsEvidence: false,
    history: [],
  }));
}

/** Sessions created before tracking existed: rebuild from the legacy active/resolved lists. */
export function ensureObjections(state: {
  objections?: ObjectionTrack[];
  activeObjections: string[];
  resolvedObjections: string[];
}): ObjectionTrack[] {
  if (state.objections?.length) return state.objections;
  const tracks = initObjections([...state.activeObjections, ...state.resolvedObjections]);
  for (const t of tracks) if (state.resolvedObjections.includes(t.text)) t.status = "resolved";
  return tracks;
}

/**
 * A follow-up / coordination commitment ("le envío…", "coordinemos…") with no scientific substance.
 * Short scientific sentences ("No son intercambiables.") are NOT commitments.
 */
export function isCommitmentOnly(text: string, detector?: FactDetector): boolean {
  return PROMISE.test(text) && !turnHasScientificSubstance(text, detector);
}

/** Does the representative's turn contain substantive factual content about the product (not just a promise)? */
export function turnHasScientificSubstance(repText: string, detector?: FactDetector): boolean {
  return extractVisitStatements([{ turnIndex: 0, speaker: "representative", content: repText }], detector).some(
    (s) => s.scientific && !PROMISE.test(s.text),
  );
}

export function applyObjectionUpdates(
  tracks: ObjectionTrack[],
  updates: ObjectionUpdate[],
  ctx: { turn: number; repText: string; detector?: FactDetector },
): { tracks: ObjectionTrack[]; changes: ObjectionChange[] } {
  const next = tracks.map((t) => ({ ...t, history: [...t.history] }));
  const changes: ObjectionChange[] = [];
  const substance = turnHasScientificSubstance(ctx.repText, ctx.detector);
  // Last proposal per id wins.
  const byId = new Map(updates.map((u) => [u.id.trim(), u]));
  for (const [id, u] of byId) {
    const t = next.find((x) => x.id === id);
    if (!t || !OBJECTION_STATUSES.includes(u.status)) continue;
    let to: ObjectionStatus = u.status;
    let needsEvidence = !!u.needsEvidence;
    let reason = (u.reason ?? "").trim().slice(0, 200);

    // Reopening only makes sense for something that was addressed or closed.
    if (to === "reopened" && (t.status === "pending" || t.status === "reopened")) to = t.status;
    // Going back from resolved means it came back.
    if (t.status === "resolved" && (to === "pending" || to === "partially_addressed")) to = "reopened";
    // An addressed concern does not silently become "never addressed".
    if (to === "pending" && (t.status === "partially_addressed" || t.status === "reopened")) to = t.status;
    // Pending documentation (any kind) is not resolved by a promise; scientific concerns also need
    // substantive scientific content in this turn.
    if (to === "resolved" && (needsEvidence || (t.scientific && !substance))) {
      to = "partially_addressed";
      needsEvidence = true;
      reason = `${reason} (Pendiente de evidencia: una promesa de envío no la resuelve.)`.trim();
    }
    if (to === "resolved") needsEvidence = false;

    if (to === t.status && needsEvidence === t.needsEvidence) continue;
    t.history.push({ turn: ctx.turn, from: t.status, to, reason });
    changes.push({ id: t.id, turn: ctx.turn, from: t.status, to, needsEvidence });
    t.status = to;
    t.needsEvidence = needsEvidence;
  }
  return { tracks: next, changes };
}

/** Add a concern the physician raised during the visit (from the legacy activateObjection). */
export function addObjection(tracks: ObjectionTrack[], text: string): ObjectionTrack[] {
  const clean = text.trim().slice(0, 200);
  if (!clean || tracks.some((t) => t.text === clean)) return tracks;
  return [
    ...tracks,
    {
      id: `o${tracks.length + 1}`,
      text: clean,
      kind: classifyObjection(clean),
      scientific: classifyObjection(clean) === "scientific",
      status: "pending",
      needsEvidence: false,
      history: [],
    },
  ];
}

export function objectionCounts(tracks: ObjectionTrack[]) {
  return {
    pending: tracks.filter((t) => t.status === "pending").length,
    partiallyAddressed: tracks.filter((t) => t.status === "partially_addressed").length,
    resolved: tracks.filter((t) => t.status === "resolved").length,
    reopened: tracks.filter((t) => t.status === "reopened").length,
    needsEvidence: tracks.filter((t) => t.needsEvidence && t.status !== "resolved").length,
  };
}

/** Legacy lists kept in sync (commercial-outcome heuristics and older readers use them). */
export function legacyLists(tracks: ObjectionTrack[]) {
  return {
    activeObjections: tracks.filter((t) => t.status !== "resolved").map((t) => t.text),
    resolvedObjections: tracks.filter((t) => t.status === "resolved").map((t) => t.text),
  };
}
