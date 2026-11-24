/**
 * Pure UI state for the roleplay conversation (no React, no I/O) — unit-testable.
 *
 *  send:   the representative's message is shown immediately (optimistic) and a "physician is
 *          replying" indicator stays until the server transcript includes the new turns. Only one
 *          message can be in flight: duplicate sends are ignored. On error the text is returned
 *          for the composer and nothing is shown as sent.
 *  finish: the end-of-visit evaluation reports REAL stages (from the server stream); completed
 *          stages are those already passed. No progress percentages.
 */

export const FINISH_STAGES = [
  { key: "preparing_evidence", label: "Preparando el material de verificación" },
  { key: "evaluating", label: "Evaluando competencias" },
  { key: "generating_report", label: "Generando informe" },
] as const;
export type FinishStageKey = (typeof FINISH_STAGES)[number]["key"];

export type RoleplayUiState = {
  /** Optimistic representative message (not yet in the server transcript). */
  pending: { text: string; baseCount: number; status: "sending" | "awaiting_transcript" } | null;
  sendError: { message: string; text: string } | null;
  finish: {
    status: "idle" | "running" | "done" | "error";
    stage: FinishStageKey | null;
    fragments: number | null;
    error: string | null;
  };
};

export type RoleplayUiAction =
  | { type: "send"; text: string; messageCount: number }
  | { type: "send_ok" }
  | { type: "send_failed"; error: string }
  | { type: "transcript"; messageCount: number }
  | { type: "finish_start" }
  | { type: "finish_stage"; stage: FinishStageKey; fragments?: number }
  | { type: "finish_done" }
  | { type: "finish_failed"; error: string };

export const initialRoleplayUi: RoleplayUiState = {
  pending: null,
  sendError: null,
  finish: { status: "idle", stage: null, fragments: null, error: null },
};

export function isBusy(s: RoleplayUiState): boolean {
  return s.pending != null || s.finish.status === "running";
}

export function roleplayUiReducer(s: RoleplayUiState, a: RoleplayUiAction): RoleplayUiState {
  switch (a.type) {
    case "send": {
      const text = a.text.trim();
      if (!text || isBusy(s)) return s; // no duplicate or concurrent sends
      return { ...s, sendError: null, pending: { text, baseCount: a.messageCount, status: "sending" } };
    }
    case "send_ok":
      return s.pending ? { ...s, pending: { ...s.pending, status: "awaiting_transcript" } } : s;
    case "send_failed":
      return s.pending ? { ...s, pending: null, sendError: { message: a.error, text: s.pending.text } } : s;
    case "transcript":
      // The server transcript now contains the representative turn and the physician reply.
      return s.pending && a.messageCount >= s.pending.baseCount + 2 ? { ...s, pending: null } : s;
    case "finish_start":
      if (isBusy(s)) return s;
      return { ...s, sendError: null, finish: { status: "running", stage: null, fragments: null, error: null } };
    case "finish_stage":
      if (s.finish.status !== "running") return s;
      return {
        ...s,
        finish: { ...s.finish, stage: a.stage, fragments: a.fragments ?? s.finish.fragments },
      };
    case "finish_done":
      return { ...s, finish: { ...s.finish, status: "done" } };
    case "finish_failed":
      return { ...s, finish: { ...s.finish, status: "error", error: a.error } };
  }
}

/** Stage display: done (already passed), current (in progress) or upcoming. */
export function stageStatus(s: RoleplayUiState, key: FinishStageKey): "done" | "current" | "upcoming" {
  if (s.finish.status === "done") return "done";
  const order = FINISH_STAGES.findIndex((x) => x.key === key);
  const current = s.finish.stage ? FINISH_STAGES.findIndex((x) => x.key === s.finish.stage) : -1;
  if (current < 0) return order === 0 && s.finish.status === "running" ? "current" : "upcoming";
  if (order < current) return "done";
  if (order === current) return s.finish.status === "error" ? "upcoming" : "current";
  return "upcoming";
}
