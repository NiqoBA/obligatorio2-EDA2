/**
 * Pure planner: decides which cards leave the main review queue after
 * consolidation proposals are accepted. No I/O — the DB layer loads inputs and
 * applies the plan (see `consolidation-queue.ts`).
 *
 * Rules (Hotfix Sprint 3.5):
 *  - An ORIGINAL card leaves the queue only when it is fully covered by an
 *    accepted consolidation whose consolidated card is still active, the
 *    covered version is still the card's working version, it is still pending
 *    (draft/pending_review, never approved/published/archived), it has no open
 *    conflict, it is not part of a still-open proposal, and a human did not
 *    explicitly restore it to the queue.
 *  - A CONSOLIDATED card that duplicates another accepted consolidation (same
 *    exact set of source cards) leaves the queue in favour of a canonical one.
 *  - Nothing is deleted; content, versions and evidence are never touched.
 */

export type QueueCardStatus = "draft" | "pending_review" | "approved" | "rejected" | "archived" | "superseded";

export type QueueOriginalInput = {
  cardId: string;
  title: string;
  currentVersionId: string | null;
  status: QueueCardStatus | null;
  publishedVersionId: string | null;
  archivedAt: Date | null;
  supersededByCardId: string | null;
  hasOpenConflict: boolean;
  manuallyRestored: boolean;
};

export type QueueProposalInput = {
  id: string;
  status: string;
  sourceCardIds: string[];
  sourceVersionIds: string[];
  resultingCardId: string | null;
  createdAt: Date;
};

export type QueueConsolidatedInput = {
  cardId: string;
  title: string;
  status: QueueCardStatus | null;
  publishedVersionId: string | null;
  archivedAt: Date | null;
  supersededByCardId: string | null;
  manuallyRestored: boolean;
};

export type OriginalDecision =
  | "retire"
  | "already_retired"
  | "independent"
  | "keep_conflict"
  | "keep_open_proposal"
  | "keep_changed_after_consolidation"
  | "keep_consolidated_inactive"
  | "keep_manually_restored"
  | "keep_reviewed";

export type PlannedOriginal = {
  cardId: string;
  title: string;
  decision: OriginalDecision;
  /** Canonical consolidated card that covers it (when covered). */
  targetCardId: string | null;
  proposalId: string | null;
};

export type DuplicateDecision = "retire" | "already_retired" | "keep_reviewed" | "keep_manually_restored";

export type PlannedDuplicate = {
  cardId: string;
  title: string;
  canonicalCardId: string;
  proposalId: string;
  decision: DuplicateDecision;
};

export type ConsolidationQueueSummary = {
  originalsTotal: number;
  consolidatedCards: number;
  consolidatedPending: number;
  duplicateConsolidated: number;
  originalsIncorporated: number;
  originalsToRetire: number;
  independentPending: number;
  keptByConflict: number;
  keptByOpenProposal: number;
  keptChanged: number;
  keptConsolidatedInactive: number;
  keptManuallyRestored: number;
  reviewedUntouched: number;
  queueBefore: number;
  queueAfter: number;
};

export type ConsolidationQueuePlan = {
  originals: PlannedOriginal[];
  duplicates: PlannedDuplicate[];
  summary: ConsolidationQueueSummary;
};

const PENDING: ReadonlySet<string> = new Set(["draft", "pending_review"]);

function isPendingCard(c: { status: QueueCardStatus | null; publishedVersionId: string | null; archivedAt: Date | null }) {
  return !!c.status && PENDING.has(c.status) && !c.publishedVersionId && !c.archivedAt;
}

function isActiveConsolidated(c: QueueConsolidatedInput | undefined): boolean {
  if (!c || c.archivedAt) return false;
  return c.status === "draft" || c.status === "pending_review" || c.status === "approved";
}

/** Order-independent identity of a proposal's source set. */
export function sourceSetKey(ids: readonly string[]): string {
  return [...new Set(ids)].sort().join(",");
}

export function planConsolidationQueue(input: {
  originals: QueueOriginalInput[];
  proposals: QueueProposalInput[];
  consolidated: QueueConsolidatedInput[];
}): ConsolidationQueuePlan {
  const consolidatedById = new Map(input.consolidated.map((c) => [c.cardId, c]));

  // Accepted proposals that produced a card, oldest first (stable canonical choice).
  const accepted = input.proposals
    .filter((p) => (p.status === "accepted" || p.status === "merged") && p.resultingCardId)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));

  // ── Duplicate consolidated cards (same exact source set) ──
  const bySet = new Map<string, QueueProposalInput[]>();
  for (const p of accepted) {
    const key = sourceSetKey(p.sourceCardIds);
    if (!key) continue;
    bySet.set(key, [...(bySet.get(key) ?? []), p]);
  }
  /** consolidated cardId → canonical consolidated cardId */
  const canonicalOf = new Map<string, string>();
  const duplicates: PlannedDuplicate[] = [];
  for (const group of bySet.values()) {
    const cards = [...new Map(group.map((p) => [p.resultingCardId!, p])).entries()];
    if (cards.length < 2) continue;
    const active = cards.filter(([cid]) => isActiveConsolidated(consolidatedById.get(cid)));
    if (active.length === 0) continue;
    // Prefer an already approved/published consolidated card, else the oldest proposal.
    const reviewed = active.find(([cid]) => {
      const c = consolidatedById.get(cid)!;
      return c.status === "approved" || !!c.publishedVersionId;
    });
    const canonical = (reviewed ?? active[0]!)[0];
    for (const [cid, p] of cards) {
      if (cid === canonical) continue;
      const c = consolidatedById.get(cid);
      if (!c || !isActiveConsolidated(c)) continue;
      canonicalOf.set(cid, canonical);
      const decision: DuplicateDecision =
        c.supersededByCardId != null
          ? "already_retired"
          : c.manuallyRestored
            ? "keep_manually_restored"
            : isPendingCard(c)
              ? "retire"
              : "keep_reviewed";
      duplicates.push({ cardId: cid, title: c.title, canonicalCardId: canonical, proposalId: p.id, decision });
    }
  }
  const canonical = (cid: string) => canonicalOf.get(cid) ?? cid;

  // ── Original cards ──
  // An open proposal identical to an accepted one is redundant (accepting it merges) → doesn't block.
  const acceptedSets = new Set(accepted.map((p) => sourceSetKey(p.sourceCardIds)));
  const openProposalCards = new Set(
    input.proposals
      .filter((p) => (p.status === "proposed" || p.status === "edited") && !acceptedSets.has(sourceSetKey(p.sourceCardIds)))
      .flatMap((p) => p.sourceCardIds),
  );

  const originals: PlannedOriginal[] = input.originals.map((o) => {
    const base = { cardId: o.cardId, title: o.title, targetCardId: null, proposalId: null };
    const covering = accepted.filter((p) => p.sourceCardIds.includes(o.cardId));
    const activeCovering = covering.filter((p) => isActiveConsolidated(consolidatedById.get(p.resultingCardId!)));
    const match =
      activeCovering.find((p) => !!o.currentVersionId && p.sourceVersionIds.includes(o.currentVersionId)) ?? null;
    const target = match ? canonical(match.resultingCardId!) : null;
    const withTarget = (decision: OriginalDecision): PlannedOriginal => ({
      ...base,
      decision,
      targetCardId: target ?? (activeCovering[0] ? canonical(activeCovering[0].resultingCardId!) : null),
      proposalId: match?.id ?? activeCovering[0]?.id ?? null,
    });

    if (o.supersededByCardId) return { ...withTarget("already_retired"), targetCardId: o.supersededByCardId };
    if (!isPendingCard(o)) return { ...base, decision: "keep_reviewed" };
    if (openProposalCards.has(o.cardId)) return withTarget("keep_open_proposal");
    if (activeCovering.length === 0) {
      return { ...base, decision: covering.length > 0 ? "keep_consolidated_inactive" : "independent" };
    }
    if (o.hasOpenConflict) return withTarget("keep_conflict");
    if (!match) return withTarget("keep_changed_after_consolidation");
    if (o.manuallyRestored) return withTarget("keep_manually_restored");
    return withTarget("retire");
  });

  // ── Summary ──
  const count = (d: OriginalDecision) => originals.filter((o) => o.decision === d).length;
  const inQueueOriginal = (o: PlannedOriginal) =>
    !["retire", "already_retired", "keep_reviewed"].includes(o.decision);
  const activeConsolidated = input.consolidated.filter((c) => isActiveConsolidated(c));
  const duplicateIds = new Set(
    duplicates.filter((d) => d.decision === "retire" || d.decision === "already_retired").map((d) => d.cardId),
  );
  const consolidatedPending = activeConsolidated.filter(
    (c) => isPendingCard(c) && !duplicateIds.has(c.cardId) && !c.supersededByCardId,
  ).length;

  const queueBefore =
    input.originals.filter((o) => isPendingCard(o) && !o.supersededByCardId).length +
    input.consolidated.filter((c) => isPendingCard(c) && !c.supersededByCardId).length;
  const independentPending = originals.filter(inQueueOriginal).length;

  return {
    originals,
    duplicates,
    summary: {
      originalsTotal: input.originals.length,
      consolidatedCards: activeConsolidated.length - duplicateIds.size,
      consolidatedPending,
      duplicateConsolidated: duplicateIds.size,
      originalsIncorporated: count("retire") + count("already_retired"),
      originalsToRetire: count("retire"),
      independentPending,
      keptByConflict: count("keep_conflict"),
      keptByOpenProposal: count("keep_open_proposal"),
      keptChanged: count("keep_changed_after_consolidation"),
      keptConsolidatedInactive: count("keep_consolidated_inactive"),
      keptManuallyRestored: count("keep_manually_restored"),
      reviewedUntouched: count("keep_reviewed"),
      queueBefore,
      queueAfter: independentPending + consolidatedPending,
    },
  };
}

/** Manager-facing one-liner with real counts. */
export function describeConsolidationEffect(s: ConsolidationQueueSummary): string {
  const parts = [
    `${s.consolidatedCards} fichas consolidadas creadas`,
    `${s.originalsIncorporated} fichas originales incorporadas`,
    `${s.independentPending} fichas originales pendientes de revisión individual`,
  ];
  if (s.duplicateConsolidated > 0) parts.push(`${s.duplicateConsolidated} consolidadas duplicadas retiradas`);
  return `${parts.join(". ")}.`;
}
