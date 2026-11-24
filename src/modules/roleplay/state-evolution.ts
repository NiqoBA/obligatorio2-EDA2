/**
 * One physician-state transition, shared by chat and voice turns (pure).
 * The model only PROPOSES deltas and objection changes; deltas are clamped and objection changes
 * pass the same validation (ids, substance for scientific concerns) in both modalities.
 */

import type { FactDetector } from "./statements-generic";
import type { PhysicianStateSnapshot } from "@/db/schema/roleplay";
import { addObjection, applyObjectionUpdates, ensureObjections, legacyLists, type ObjectionUpdate } from "./objections";
import { applyPhysicianDelta, type StateDelta } from "./physician-state";

export type ProposedTurnState = {
  stateDelta: StateDelta;
  objectionUpdates: ObjectionUpdate[];
  learnedFromRepresentative: string | null;
};

export function evolvePhysicianState(
  prev: PhysicianStateSnapshot,
  proposed: ProposedTurnState,
  ctx: { turn: number; repText: string; detector?: FactDetector },
) {
  const learned = prev.learnedFromRep ?? [];
  const learnedNow = proposed.learnedFromRepresentative?.trim();
  let tracked = applyObjectionUpdates(ensureObjections(prev), proposed.objectionUpdates ?? [], ctx);
  if (proposed.stateDelta.activateObjection) {
    tracked = { ...tracked, tracks: addObjection(tracked.tracks, proposed.stateDelta.activateObjection) };
  }
  const delta = { ...proposed.stateDelta, resolveObjection: null, activateObjection: null };
  const resolvedNow = tracked.changes.filter((c) => c.to === "resolved").length;
  const base = applyPhysicianDelta(prev, delta, { allowAttitudeChange: true });
  const state: PhysicianStateSnapshot = {
    ...base,
    // Same small trust bonus the legacy path gave when a concern was resolved.
    trust: Math.min(1, base.trust + 0.05 * resolvedNow),
    objections: tracked.tracks,
    ...legacyLists(tracked.tracks),
    learnedFromRep: learnedNow ? [...learned.filter((l) => l !== learnedNow), learnedNow].slice(-12) : learned,
  };
  return { state, changes: tracked.changes };
}
