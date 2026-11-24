import { createHash } from "node:crypto";
import {
  estimateTokensFromChars,
  type ConsolidationLimits,
  getConsolidationLimits,
} from "./consolidation-limits";

export type ConsolidationCardInput = {
  cardId: string;
  versionId: string;
  title: string;
  mainConcept: string;
  keyPoints: string[];
  limitations: string[];
  contentType: string | null;
  usageClassification: string;
  /** Optional short evidence quotes (already truncated by caller). */
  evidenceQuotes?: string[];
};

export type PlannedPartition = {
  themeKey: string;
  title: string;
  contentType: string | null;
  usageBucket: string;
  partitionIndex: number;
  partitionCount: number;
  cards: ConsolidationCardInput[];
  inputTokenEstimate: number;
  outputTokenEstimate: number;
};

function normalizeTheme(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9áéíóúñü\s]/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function themeKeyFor(card: ConsolidationCardInput): string {
  const concept = normalizeTheme(card.mainConcept || card.title);
  const type = (card.contentType ?? "unknown").toLowerCase();
  const usage = card.usageClassification || "pending_review";
  // Prefer a short thematic head so related cards cluster (avoid near-unique titles).
  const head = concept.split(" ").filter(Boolean).slice(0, 4).join(" ");
  const raw = `${type}|${usage}|${head || "sin-concepto"}`;
  return createHash("sha1").update(raw).digest("hex").slice(0, 16);
}

function titleFor(cards: ConsolidationCardInput[]): string {
  const concepts = cards.map((c) => c.mainConcept.trim()).filter(Boolean);
  if (concepts.length === 0) return cards[0]?.title ?? "Grupo";
  // Shortest common-ish label
  const shortest = [...concepts].sort((a, b) => a.length - b.length)[0]!;
  return shortest.slice(0, 120);
}

/** Compact serialization used for token estimates and LLM prompts (no full essays). */
export function compactCardForPrompt(card: ConsolidationCardInput): Record<string, unknown> {
  return {
    cardId: card.cardId,
    title: card.title.slice(0, 160),
    mainConcept: card.mainConcept.slice(0, 240),
    keyPoints: card.keyPoints.slice(0, 5).map((k) => k.slice(0, 180)),
    limitations: card.limitations.slice(0, 4).map((l) => l.slice(0, 180)),
    contentType: card.contentType,
    usage: card.usageClassification,
    evidenceQuotes: (card.evidenceQuotes ?? []).slice(0, 2).map((q) => q.slice(0, 220)),
  };
}

export function estimateGroupTokens(
  cards: ConsolidationCardInput[],
  limits: ConsolidationLimits = getConsolidationLimits(),
): { input: number; output: number; chars: number } {
  const payload = JSON.stringify(cards.map(compactCardForPrompt));
  const chars = payload.length;
  const input = limits.overheadInputTokens + estimateTokensFromChars(chars, limits.charsPerToken);
  const output = Math.min(
    limits.maxOutputTokensPerCall,
    limits.overheadInputTokens / 2 + cards.length * limits.estOutputTokensPerCard,
  );
  return { input, output, chars };
}

/**
 * Stage A+B: bucket by content type × usage × normalized concept, then partition
 * by card count and estimated tokens. Pure function — no LLM.
 */
export function planConsolidationPartitions(
  cards: ConsolidationCardInput[],
  limits: ConsolidationLimits = getConsolidationLimits(),
): PlannedPartition[] {
  const buckets = new Map<string, ConsolidationCardInput[]>();
  for (const card of cards) {
    const key = themeKeyFor(card);
    const list = buckets.get(key) ?? [];
    list.push(card);
    buckets.set(key, list);
  }

  const planned: PlannedPartition[] = [];
  for (const [themeKey, bucketCards] of buckets) {
    // Singletons stay as skipped later (need ≥2 sources to consolidate).
    if (bucketCards.length < 2) {
      planned.push({
        themeKey,
        title: titleFor(bucketCards),
        contentType: bucketCards[0]?.contentType ?? null,
        usageBucket: bucketCards[0]?.usageClassification ?? "pending_review",
        partitionIndex: 0,
        partitionCount: 1,
        cards: bucketCards,
        ...(() => {
          const e = estimateGroupTokens(bucketCards, limits);
          return { inputTokenEstimate: e.input, outputTokenEstimate: e.output };
        })(),
      });
      continue;
    }

    const parts = partitionBucket(bucketCards, limits);
    parts.forEach((part, idx) => {
      const est = estimateGroupTokens(part, limits);
      planned.push({
        themeKey,
        title: titleFor(part),
        contentType: part[0]?.contentType ?? null,
        usageBucket: part[0]?.usageClassification ?? "pending_review",
        partitionIndex: idx,
        partitionCount: parts.length,
        cards: part,
        inputTokenEstimate: est.input,
        outputTokenEstimate: est.output,
      });
    });
  }

  return planned.sort((a, b) => b.cards.length - a.cards.length);
}

function partitionBucket(
  cards: ConsolidationCardInput[],
  limits: ConsolidationLimits,
): ConsolidationCardInput[][] {
  const parts: ConsolidationCardInput[][] = [];
  let current: ConsolidationCardInput[] = [];

  const fits = (candidate: ConsolidationCardInput[]) => {
    if (candidate.length > limits.maxCardsPerGroup) return false;
    const est = estimateGroupTokens(candidate, limits);
    return est.input <= limits.maxInputTokensPerCall && est.output <= limits.maxOutputTokensPerCall;
  };

  for (const card of cards) {
    const next = [...current, card];
    if (current.length === 0 || fits(next)) {
      current = next;
      continue;
    }
    parts.push(current);
    current = [card];
  }
  if (current.length) parts.push(current);

  // Safety: if a single card somehow exceeds limits, keep it alone (caller may skip/fail).
  return parts.flatMap((part) => {
    if (fits(part) || part.length <= 1) return [part];
    // Hard split by max cards when token estimate still overflows.
    const hard: ConsolidationCardInput[][] = [];
    for (let i = 0; i < part.length; i += limits.maxCardsPerGroup) {
      hard.push(part.slice(i, i + limits.maxCardsPerGroup));
    }
    return hard;
  });
}

/** Link open conflicts whose source versions intersect a group's versions. */
export function relateConflictsToGroup(
  groupVersionIds: string[],
  conflicts: { id: string; sourceCardVersionIds: string[] }[],
): string[] {
  const set = new Set(groupVersionIds);
  return conflicts.filter((c) => c.sourceCardVersionIds.some((id) => set.has(id))).map((c) => c.id);
}
