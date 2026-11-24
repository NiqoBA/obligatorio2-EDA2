/**
 * Backend-validated physician state transitions.
 * The LLM may propose deltas; arbitrary jumps are clamped/rejected.
 */

import type { PhysicianStateSnapshot } from "@/db/schema/roleplay";
import { initObjections } from "./objections";

export type StateDelta = {
  interestDelta?: number;
  trustDelta?: number;
  comprehensionDelta?: number;
  nextStepDelta?: number;
  resolveObjection?: string | null;
  activateObjection?: string | null;
  discoverInfo?: string | null;
  resolveBarrier?: string | null;
  attitude?: string | null;
  note?: string | null;
};

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const MAX_STEP = 0.25;

function clampDelta(d: number | undefined): number {
  if (d == null || Number.isNaN(d)) return 0;
  return Math.max(-MAX_STEP, Math.min(MAX_STEP, d));
}

export function initialPhysicianState(args: {
  initialAttitude: string;
  hiddenObjections: string[];
  barriers: string[];
}): PhysicianStateSnapshot {
  const attitude = args.initialAttitude || "neutral";
  const baseInterest =
    attitude === "receptive" ? 0.45 : attitude === "skeptical" ? 0.25 : attitude === "resistant" ? 0.15 : attitude === "hostile" ? 0.05 : 0.3;
  const initial = [...args.hiddenObjections].slice(0, 2);
  return {
    interest: baseInterest,
    trust: 0.3,
    comprehension: 0.1,
    activeObjections: initial,
    objections: initObjections(initial),
    resolvedObjections: [],
    pendingBarriers: [...args.barriers],
    discoveredInfo: [],
    nextStepWillingness: attitude === "receptive" ? 0.35 : 0.15,
    attitude,
    notes: [],
  };
}

/** Apply a structured delta with clamps. Never blindly trusts LLM. */
export function applyPhysicianDelta(
  current: PhysicianStateSnapshot,
  delta: StateDelta,
  opts: { allowAttitudeChange?: boolean } = {},
): PhysicianStateSnapshot {
  const next: PhysicianStateSnapshot = {
    ...current,
    activeObjections: [...current.activeObjections],
    resolvedObjections: [...current.resolvedObjections],
    pendingBarriers: [...current.pendingBarriers],
    discoveredInfo: [...current.discoveredInfo],
    notes: [...current.notes],
  };
  next.interest = clamp01(next.interest + clampDelta(delta.interestDelta));
  next.trust = clamp01(next.trust + clampDelta(delta.trustDelta));
  next.comprehension = clamp01(next.comprehension + clampDelta(delta.comprehensionDelta));
  next.nextStepWillingness = clamp01(next.nextStepWillingness + clampDelta(delta.nextStepDelta));

  if (delta.resolveObjection) {
    const key = delta.resolveObjection.trim();
    if (key && next.activeObjections.includes(key)) {
      next.activeObjections = next.activeObjections.filter((o) => o !== key);
      if (!next.resolvedObjections.includes(key)) next.resolvedObjections.push(key);
      next.trust = clamp01(next.trust + 0.05);
    }
  }
  if (delta.activateObjection) {
    const key = delta.activateObjection.trim();
    if (key && !next.activeObjections.includes(key) && !next.resolvedObjections.includes(key)) {
      next.activeObjections.push(key);
    }
  }
  if (delta.discoverInfo) {
    const info = delta.discoverInfo.trim().slice(0, 200);
    if (info && !next.discoveredInfo.includes(info)) next.discoveredInfo.push(info);
  }
  if (delta.resolveBarrier) {
    const b = delta.resolveBarrier.trim();
    next.pendingBarriers = next.pendingBarriers.filter((x) => x !== b);
  }
  if (opts.allowAttitudeChange && delta.attitude) {
    // Attitude may only move one "step" based on trust/interest — soft validation
    const allowed = ["receptive", "neutral", "skeptical", "resistant", "hostile"];
    if (allowed.includes(delta.attitude)) {
      // Require sustained trust/interest to become receptive — not a single max step
      if (delta.attitude === "receptive" && (next.trust < 0.55 || next.interest < 0.5)) {
        /* keep current */
      } else if (delta.attitude === "hostile" && next.trust > 0.5) {
        /* keep current */
      } else {
        next.attitude = delta.attitude;
      }
    }
  }
  if (delta.note) next.notes.push(delta.note.slice(0, 240));
  if (next.notes.length > 12) next.notes = next.notes.slice(-12);
  return next;
}

/** Reject persuasion-only scoring: success is multi-outcome. */
export function visitSuccessHeuristic(state: PhysicianStateSnapshot): {
  kind: "next_step" | "clarified" | "not_indicated" | "follow_up" | "unresolved";
  label: string;
} {
  if (state.nextStepWillingness >= 0.6 && state.trust >= 0.45) {
    return { kind: "next_step", label: "Disposición a considerar un siguiente paso" };
  }
  if (state.comprehension >= 0.55 && state.activeObjections.length === 0) {
    return { kind: "clarified", label: "Dudas aclaradas; sin compromiso comercial" };
  }
  if (state.discoveredInfo.some((d) => /no corresponde|no indicado|no candidato/i.test(d))) {
    return { kind: "not_indicated", label: "Reconocimiento de que la prueba podría no corresponder" };
  }
  if (state.nextStepWillingness >= 0.35) {
    return { kind: "follow_up", label: "Acuerdo de seguimiento / más información" };
  }
  return { kind: "unresolved", label: "Objeciones o barreras aún pendientes" };
}
