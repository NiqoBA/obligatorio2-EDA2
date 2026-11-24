/**
 * Presentation helpers for consolidated proposals.
 * Pure/display-only: never invents citations or rewrites scientific claims in storage.
 */

export type SourceDocumentTier = "primary_publication" | "secondary_presentation" | "other";

export type EvidenceRole =
  | "direct_quote"
  | "linked_bibliographic"
  | "external_source";

export type BibliographyRole =
  | "linked_to_evidence"
  | "mentioned_only"
  | "verified_original";

const RESULT_SIGNAL =
  /\b(\d+(\.\d+)?\s*%|reporta(?:do|n)?|asocia(?:do|ción)?|demuestra|indica|estimad[oa]|resultado|IC\s*95)/i;

export function looksLikeScientificClaim(text: string | null | undefined): boolean {
  const t = (text ?? "").trim();
  if (!t) return false;
  if (/\d+(\.\d+)?\s*%/.test(t)) return true;
  if (t.length > 90 && /[.!?…]/.test(t)) return true;
  const words = t.split(/\s+/).length;
  if (RESULT_SIGNAL.test(t) && words >= 6) return true;
  if (/[.!?…]/.test(t) && words >= 12) return true;
  return false;
}

/** Names in a title (acronyms, mixed case, letters with digits): «APT», «NeoSphere», «Plan-2». */
function namesIn(title: string): string[] {
  const out: string[] = [];
  for (const tk of title.match(/[\p{L}\p{N}-]+/gu) ?? []) {
    const caps = (tk.match(/\p{Lu}/gu) ?? []).length;
    const named = (caps >= 2 && tk.length >= 2) || (/\d/.test(tk) && /\p{L}/u.test(tk));
    if (named && !out.some((o) => o.toUpperCase() === tk.toUpperCase())) out.push(tk);
  }
  return out;
}

/** Short thematic label from title; never a result sentence. */
export function suggestThemeFromTitle(title: string | null | undefined): string {
  let t = (title ?? "").trim();
  t = t.replace(/^propuesta educativa:\s*/i, "").trim();
  t = t.split(/\s+[—–-]\s+/)[0] ?? t;

  const names = namesIn(t);
  if (names.length > 0) return names.slice(0, 3).join(" · ").slice(0, 120);

  if (looksLikeScientificClaim(t)) {
    const head = t.split(/[:.]/)[0]?.trim() ?? t;
    return head.slice(0, 80);
  }
  return t.slice(0, 120);
}

export function resolveThemeFields(input: {
  themeLabel?: string | null;
  subthemeLabel?: string | null;
  title: string;
  mainConcept: string;
  groupTitle?: string | null;
}): {
  theme: string;
  subtheme: string | null;
  scientificClaim: string;
  themeIsClaimLike: boolean;
  themeSuggested: boolean;
} {
  const scientificClaim = input.mainConcept.trim();
  const explicitTheme = input.themeLabel?.trim() || "";
  const themeSuggested = !explicitTheme;
  const theme = explicitTheme || suggestThemeFromTitle(input.title) || input.groupTitle?.trim() || "Sin temática clasificada";
  const subtheme = input.subthemeLabel?.trim() || input.groupTitle?.trim() || null;
  return {
    theme,
    subtheme: subtheme && subtheme !== theme ? subtheme : input.subthemeLabel?.trim() || null,
    scientificClaim,
    themeIsClaimLike: looksLikeScientificClaim(theme),
    themeSuggested,
  };
}

function normalizeKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&")
    .replace(/[“”«»]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function significantTokens(text: string): Set<string> {
  const tokens = normalizeKey(text)
    .split(/[^a-z0-9áéíóúñü.%]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 || /^\d+(\.\d+)?%?$/.test(t));
  return new Set(tokens);
}

function overlapScore(a: string, b: string): number {
  const ta = significantTokens(a);
  const tb = significantTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let hit = 0;
  for (const t of ta) if (tb.has(t)) hit += 1;
  return hit / Math.min(ta.size, tb.size);
}

export type RawEvidenceRow = {
  id: string;
  cardVersionId: string;
  kind: string;
  quote: string | null;
  locator: string | null;
  chunkId: string | null;
  referenceId: string | null;
  sourceId?: string | null;
  pageStart?: number | null;
  pageEnd?: number | null;
  sectionTitle?: string | null;
  note?: string | null;
};

export type DedupedEvidence = {
  key: string;
  quote: string;
  locator: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  sectionTitle: string | null;
  role: EvidenceRole;
  evidenceIds: string[];
  cardVersionIds: string[];
  chunkIds: string[];
  referenceIds: string[];
  occurrenceCount: number;
};

export function dedupeEvidence(rows: RawEvidenceRow[]): DedupedEvidence[] {
  const map = new Map<string, DedupedEvidence>();
  for (const row of rows) {
    const quote = (row.quote ?? "").trim();
    if (!quote) continue;
    const key = `${normalizeKey(quote)}|${normalizeKey(row.locator ?? "")}|${row.referenceId ?? ""}|${row.kind}`;
    const role: EvidenceRole =
      row.kind === "bibliographic_reference"
        ? "linked_bibliographic"
        : row.kind === "external_source"
          ? "external_source"
          : "direct_quote";
    const existing = map.get(key);
    if (existing) {
      existing.evidenceIds.push(row.id);
      if (!existing.cardVersionIds.includes(row.cardVersionId)) existing.cardVersionIds.push(row.cardVersionId);
      if (row.chunkId && !existing.chunkIds.includes(row.chunkId)) existing.chunkIds.push(row.chunkId);
      if (row.referenceId && !existing.referenceIds.includes(row.referenceId)) {
        existing.referenceIds.push(row.referenceId);
      }
      existing.occurrenceCount += 1;
      continue;
    }
    map.set(key, {
      key,
      quote,
      locator: row.locator,
      pageStart: row.pageStart ?? null,
      pageEnd: row.pageEnd ?? null,
      sectionTitle: row.sectionTitle ?? null,
      role,
      evidenceIds: [row.id],
      cardVersionIds: [row.cardVersionId],
      chunkIds: row.chunkId ? [row.chunkId] : [],
      referenceIds: row.referenceId ? [row.referenceId] : [],
      occurrenceCount: 1,
    });
  }
  return [...map.values()];
}

export type RawReferenceRow = {
  id: string;
  citationText: string;
  doi: string | null;
  year: number | null;
  documentVersionId: string | null;
  isVerified: boolean;
};

export type DedupedReference = {
  key: string;
  citationText: string;
  doi: string | null;
  year: number | null;
  isVerified: boolean;
  referenceIds: string[];
  documentVersionIds: string[];
  role: BibliographyRole;
  occurrenceCount: number;
};

export function classifyDocumentTier(documentType: string | null | undefined): SourceDocumentTier {
  if (documentType === "publication") return "primary_publication";
  if (documentType === "scientific_presentation" || documentType === "partner_material") {
    return "secondary_presentation";
  }
  return "other";
}

export function dedupeAndClassifyReferences(input: {
  references: RawReferenceRow[];
  linkedReferenceIds: Set<string>;
  verifiedOriginalReferenceId?: string | null;
}): DedupedReference[] {
  const map = new Map<string, DedupedReference>();
  for (const ref of input.references) {
    const key = ref.doi?.trim().toLowerCase() || normalizeKey(ref.citationText);
    if (!key) continue;
    const linked =
      input.linkedReferenceIds.has(ref.id) ||
      (input.verifiedOriginalReferenceId != null && input.verifiedOriginalReferenceId === ref.id);
    const role: BibliographyRole =
      input.verifiedOriginalReferenceId === ref.id
        ? "verified_original"
        : linked
          ? "linked_to_evidence"
          : "mentioned_only";
    const existing = map.get(key);
    if (existing) {
      existing.referenceIds.push(ref.id);
      if (ref.documentVersionId && !existing.documentVersionIds.includes(ref.documentVersionId)) {
        existing.documentVersionIds.push(ref.documentVersionId);
      }
      existing.occurrenceCount += 1;
      existing.isVerified = existing.isVerified || ref.isVerified;
      if (role === "verified_original") existing.role = "verified_original";
      else if (role === "linked_to_evidence" && existing.role === "mentioned_only") {
        existing.role = "linked_to_evidence";
      }
      continue;
    }
    map.set(key, {
      key,
      citationText: ref.citationText,
      doi: ref.doi,
      year: ref.year,
      isVerified: ref.isVerified,
      referenceIds: [ref.id],
      documentVersionIds: ref.documentVersionId ? [ref.documentVersionId] : [],
      role,
      occurrenceCount: 1,
    });
  }
  return [...map.values()];
}

export type ClaimSupport = {
  claim: string;
  kind: "scientific_claim" | "key_point";
  supportingEvidenceKeys: string[];
  supportStatus: "supported" | "partial" | "unlinked";
};

export function mapClaimsToEvidence(
  claims: { text: string; kind: "scientific_claim" | "key_point" }[],
  evidence: DedupedEvidence[],
): ClaimSupport[] {
  return claims
    .filter((c) => c.text.trim())
    .map((c) => {
      const scored = evidence
        .map((e) => ({ key: e.key, score: overlapScore(c.text, e.quote) }))
        .filter((s) => s.score >= 0.34)
        .sort((a, b) => b.score - a.score);
      const supportingEvidenceKeys = scored.slice(0, 4).map((s) => s.key);
      const best = scored[0]?.score ?? 0;
      return {
        claim: c.text,
        kind: c.kind,
        supportingEvidenceKeys,
        supportStatus: best >= 0.55 ? ("supported" as const) : best >= 0.34 ? ("partial" as const) : ("unlinked" as const),
      };
    });
}

export function originalReferencePending(input: {
  documentTiers: SourceDocumentTier[];
  linkedBibliographicCount: number;
  verifiedOriginalReferenceId?: string | null;
}): boolean {
  if (input.verifiedOriginalReferenceId) return false;
  if (input.linkedBibliographicCount > 0) return false;
  return input.documentTiers.length > 0 && input.documentTiers.every((t) => t === "secondary_presentation");
}

export const ORIGINAL_REF_PENDING_LABEL = "Referencia original pendiente de verificación";
