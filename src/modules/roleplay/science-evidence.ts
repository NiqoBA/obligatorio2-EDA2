import "server-only";

import { visibleIn } from "@/modules/catalog/audience";
import { and, count, eq, gt, ilike, inArray, isNull, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import { knowledgeCardVersions, knowledgeCards } from "@/db/schema";

import { embedTexts, getEmbeddingProvider } from "@/modules/ai/registry";
import type { Actor } from "@/modules/auth/permissions";
import { OFFICIAL_USAGE, type SearchResult, searchByVector, searchInputSchema } from "@/modules/retrieval/search";
import type { TranscriptTurn } from "./evaluation-engine";
import { productEntityIgnore, productFactDetector } from "./fact-detector";
import { turnHasScientificSubstance } from "./objections";
import { extractVisitStatements, type VisitStatement } from "./statements";

/**
 * Scientific evidence for roleplays, retrieved from the OFFICIAL library (never the whole library):
 * searchByVector enforces organization, product, market, published + approved + in-force version,
 * not archived, not superseded/incorporated and no open conflicts. Cards linked to the scenario are
 * searched first and ranked ahead (priority, not exclusivity). Card embeddings are reused; only the
 * visit statements are embedded, in ONE batched call.
 */

/**
 * Accuracy is verified against EVERY card approved for training (any usage: training, internal
 * operational, or also authorized for client messages). Authorized client messages (claims) are
 * still checked separately; a card never authorizes a promotional statement.
 */
const SCIENCE_USAGE = OFFICIAL_USAGE;

export const EVIDENCE_LIMITS = {
  maxQueries: 16,
  perQuery: 3,
  entityPerQuery: 2,
  linkedPerQuery: 2,
  maxFragments: 12,
  excerptChars: 900,
} as const;

export type EvidenceFragment = {
  /** Stable reference used in prompts and traceability (E1, E2…). */
  ref: string;
  cardId: string;
  cardVersionId: string;
  versionNumber: number;
  title: string;
  excerpt: string;
  linkedToScenario: boolean;
  score: number;
  /** Statement indexes (into `statements`) this fragment was retrieved for. */
  forStatements: number[];
  provenance: { documentTitle: string; locator: string | null; quote: string | null }[];
};

export type ScienceEvidence = {
  statements: VisitStatement[];
  fragments: EvidenceFragment[];
  /** Why retrieval did not run (for traceability); null when it ran. */
  skippedReason: string | null;
};

function fragmentText(hit: SearchResult): string {
  const parts = [
    hit.mainConcept,
    hit.matchedSegment && hit.matchedSegment !== hit.mainConcept ? hit.matchedSegment : "",
    hit.limitations.length ? `Limitaciones: ${hit.limitations.join(" · ")}` : "",
  ].filter(Boolean);
  const text = parts.join("\n");
  return text.length > EVIDENCE_LIMITS.excerptChars ? `${text.slice(0, EVIDENCE_LIMITS.excerptChars - 1)}…` : text;
}

/**
 * Retrieve approved scientific fragments relevant to what was said in the visit.
 * Pure retrieval: no chat-model call. One embedding call for all statements.
 */
export async function retrieveScienceEvidence(
  actor: Actor,
  scope: { productId: string; marketId: string },
  transcript: TranscriptTurn[],
  linkedCardIds: string[],
  purpose: string,
): Promise<ScienceEvidence> {
  const detector = await productFactDetector(actor.organizationId, scope.productId);
  const statements = extractVisitStatements(transcript, detector).filter((s) => s.scientific || s.kind === "physician_question");
  if (statements.length === 0) {
    return { statements: [], fragments: [], skippedReason: "Sin afirmaciones ni preguntas científicas en la visita." };
  }
  const provider = getEmbeddingProvider();
  if (!provider) return { statements, fragments: [], skippedReason: "Búsqueda semántica no disponible." };

  // Query only statements with scientific substance (a promise to send papers is not a claim).
  // Long compound statements are also queried by clause, so a secondary proposition ("…con
  // variables clínicas…") is not drowned by the rest of the sentence. Still ONE embedding call.
  const queries: { si: number; text: string }[] = [];
  for (const [i, st] of statements.entries()) {
    if (st.kind !== "physician_question" && !turnHasScientificSubstance(st.text, detector)) continue;
    queries.push({ si: i, text: st.text });
    if (st.kind === "representative_statement") for (const clause of clausesOf(st.text)) queries.push({ si: i, text: clause });
  }
  const bounded = queries.slice(0, EVIDENCE_LIMITS.maxQueries);
  if (bounded.length === 0) return { statements, fragments: [], skippedReason: "Sin afirmaciones científicas sustantivas." };
  const queryIdx = bounded.map((q) => q.si);
  const { vectors } = await embedTexts(
    bounded.map((q) => q.text),
    { purpose, organizationId: actor.organizationId },
  );

  const base = searchInputSchema.parse({
    query: "evidencia científica",
    productId: scope.productId,
    marketId: scope.marketId,
    usageClassifications: [...SCIENCE_USAGE],
    limit: EVIDENCE_LIMITS.perQuery,
  });
  const linkedParams = { ...base, limit: EVIDENCE_LIMITS.linkedPerQuery };
  const entityParams = { ...base, limit: EVIDENCE_LIMITS.entityPerQuery };

  // Per statement: scenario-linked cards (priority), named-entity matches (study / trial names that
  // embeddings miss) and the library. Every lookup goes through searchByVector, so the official
  // filters (org, product, market, published, in force, no conflicts, not incorporated) always apply.
  const perQuery = await Promise.all(
    vectors.map(async (vec, k) => {
      // Each named entity (study, trial, test) is looked up on its own so one cannot crowd out
      // another (e.g. DAPHNe vs CompassHER2pCR in the same sentence).
      const perEntity = await cardsMatchingEachEntity(actor, scope, bounded[k]!.text);
      const [linked, entityLists, library] = await Promise.all([
        linkedCardIds.length
          ? searchByVector(actor, linkedParams, vec, provider.model, { cardIds: linkedCardIds })
          : Promise.resolve([] as SearchResult[]),
        Promise.all(
          perEntity.map((ids) => searchByVector(actor, entityParams, vec, provider.model, { cardIds: ids })),
        ),
        searchByVector(actor, base, vec, provider.model),
      ]);
      return { linked, entity: entityLists.flat(), entityLists, library };
    }),
  );

  type Cand = EvidenceFragment & { rank: number; titleKey: string };
  const byVersion = new Map<string, Cand>();
  const perStatement: Cand[][] = [];
  const perEntityLists: Cand[][] = [];
  perQuery.forEach(({ linked, entity, entityLists, library }, k) => {
    const si = queryIdx[k]!;
    const list: Cand[] = [];
    for (const [hits, boost] of [
      [linked, 1],
      [entity, 0.3],
      [library, 0],
    ] as const) {
      for (const h of hits) {
        const isLinkedCard = linkedCardIds.includes(h.cardId);
        // Linked cards rank first (priority), then named-entity matches, then similarity.
        const rank = h.score + (isLinkedCard ? 1 : boost);
        let c = byVersion.get(h.cardVersionId);
        if (c) {
          if (!c.forStatements.includes(si)) c.forStatements.push(si);
          c.rank = Math.max(c.rank, rank);
          c.score = Math.max(c.score, h.score);
          c.linkedToScenario ||= isLinkedCard;
        } else {
          c = {
            ref: "",
            cardId: h.cardId,
            cardVersionId: h.cardVersionId,
            versionNumber: h.versionNumber,
            title: h.title,
            excerpt: fragmentText(h),
            linkedToScenario: isLinkedCard,
            score: h.score,
            forStatements: [si],
            provenance: h.citations.slice(0, 2).map((ct) => ({
              documentTitle: ct.documentTitle,
              locator: ct.locator,
              quote: ct.quote,
            })),
            rank,
            titleKey: titleKey(h.title),
          };
          byVersion.set(h.cardVersionId, c);
        }
        if (!list.includes(c)) list.push(c);
      }
    }
    perStatement.push(list.sort((x, y) => y.rank - x.rank));
    for (const hits of entityLists) {
      perEntityLists.push(hits.map((h) => byVersion.get(h.cardVersionId)!).filter(Boolean));
    }
  });

  // Coverage first (each statement gets its best distinct fragment), then fill by rank. Cards with
  // the same title (near-duplicates) count once, so they cannot crowd out other statements.
  const selected: Cand[] = [];
  const takenTitles = new Set<string>();
  const take = (c: Cand | undefined) => {
    if (!c || selected.length >= EVIDENCE_LIMITS.maxFragments) return;
    selected.push(c);
    takenTitles.add(c.titleKey);
  };
  const free = (c: Cand) => !selected.includes(c) && !takenTitles.has(c.titleKey);
  for (const list of perStatement) take(list.find(free));
  // Then every named entity mentioned gets at least one fragment of its own.
  for (const list of perEntityLists) if (!list.some((c) => selected.includes(c))) take(list.find(free));
  for (const c of [...byVersion.values()].sort((x, y) => y.rank - x.rank)) if (free(c)) take(c);

  const fragments = selected.map(({ rank: _rank, titleKey: _key, ...f }, i) => ({ ...f, ref: `E${i + 1}` }));
  return { statements, fragments, skippedReason: null };
}

/** Normalized title used to collapse near-duplicate cards in the evidence budget. */
function titleKey(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Named sources that embeddings miss (studies, plans, models, versions): mixed-case or
 * alphanumeric tokens («Gold-2», «CALGB-40601») and short all-caps acronyms. `ignore` = the
 * product's own names and its ubiquitous acronyms (they appear in most cards, so they do not
 * point to a specific source); see {@link productEntityIgnore}.
 */
export function entityPatterns(text: string, ignore: readonly string[] = []): string[] {
  const STOP = new Set(ignore.map((t) => t.toUpperCase().replace(/\s+/g, "")));
  const tokens = text.match(/[A-Za-z0-9][A-Za-z0-9-]{2,}/g) ?? [];
  const out = new Set<string>();
  for (const t of tokens) {
    if (STOP.has(t.toUpperCase())) continue;
    const upper = (t.match(/[A-Z]/g) ?? []).length;
    const mixedDigits = /[A-Za-z]/.test(t) && /\d/.test(t);
    const acronym = /^[A-Z]{3,4}$/.test(t);
    if (!acronym && (t.length < 5 || (upper < 2 && !mixedDigits))) continue;
    const parts = t.match(/[A-Z]+[a-z]*|[a-z]+|\d+/g) ?? [t];
    out.add(acronym ? `%${t}%` : `%${parts.join("%")}%`);
  }
  return [...out].slice(0, 4);
}

/** Clauses of a long compound statement, for extra retrieval queries (never for verification). */
export function clausesOf(text: string): string[] {
  if (text.length < 110) return [];
  return text
    .split(/,\s+(?:entre ellos|además|como)\s+|;\s+|:\s+|,\s+y\s+|\s+y\s+(?=(?:ofrece|aporta|entrega|permite|incluye|considera|eval[uú]a)\b)|\s+ni\s+/i)
    .map((c) => c.trim())
    .filter((c) => c.length >= 30 && c !== text)
    .slice(0, 3);
}

/** Candidate card ids per named entity (one list per entity; official filters applied later). */
async function cardsMatchingEachEntity(actor: Actor, scope: { productId: string; marketId: string }, text: string) {
  const patterns = entityPatterns(text, await productEntityIgnore(actor.organizationId, scope.productId));
  if (patterns.length === 0) return [];
  const lists = await Promise.all(
    patterns.map((pt) =>
      getDb()
        .selectDistinct({ id: knowledgeCards.id })
        .from(knowledgeCards)
        .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.publishedVersionId))
        .where(
          and(
            eq(knowledgeCards.organizationId, actor.organizationId),
            eq(knowledgeCards.productId, scope.productId),
            visibleIn(knowledgeCards, scope.marketId),
            or(ilike(knowledgeCardVersions.title, pt), ilike(knowledgeCardVersions.mainConcept, pt)),
          ),
        )
        .limit(8)
        .then((rows) => rows.map((r) => r.id)),
    ),
  );
  return lists.filter((l) => l.length > 0);
}

/** Compact, bounded block for prompts: fragments as data with ids and provenance. */
export function evidenceForPrompt(fragments: EvidenceFragment[]) {
  return fragments.map((f) => ({
    ref: f.ref,
    ficha: f.title,
    vinculadaAlEscenario: f.linkedToScenario,
    contenido: f.excerpt,
    procedencia: f.provenance.map((p) => [p.documentTitle, p.locator].filter(Boolean).join(" · ")),
  }));
}

/**
 * Physician consistency reference for ONE representative message: a few approved scientific
 * fragments (scenario-linked cards first, then the official library). One embedding call.
 * This is never the physician's own knowledge — only a way to notice doubtful statements.
 */
export async function retrieveConsistencyReference(
  actor: Actor,
  scope: { productId: string; marketId: string },
  text: string,
  linkedCardIds: string[],
  limit = 4,
): Promise<SearchResult[]> {
  const provider = getEmbeddingProvider();
  if (!provider) return [];
  const { vectors } = await embedTexts([text.slice(0, 400)], {
    purpose: "roleplay_physician_reference",
    organizationId: actor.organizationId,
  });
  const params = searchInputSchema.parse({
    query: "referencia de verificación",
    productId: scope.productId,
    marketId: scope.marketId,
    usageClassifications: [...SCIENCE_USAGE],
    limit,
  });
  const [linked, library] = await Promise.all([
    linkedCardIds.length
      ? searchByVector(actor, { ...params, limit: 2 }, vectors[0]!, provider.model, { cardIds: linkedCardIds })
      : Promise.resolve([] as SearchResult[]),
    searchByVector(actor, params, vectors[0]!, provider.model),
  ]);
  const seen = new Set<string>();
  return [...linked, ...library].filter((h) => (seen.has(h.cardVersionId) ? false : (seen.add(h.cardVersionId), true))).slice(0, limit);
}

/**
 * Approved, in-force, published cards available for the product × market (the official library
 * size), so the evaluator never mistakes "0 cards linked to the scenario" for "no evidence".
 */
export async function countOfficialScienceCards(actor: Actor, scope: { productId: string; marketId: string }) {
  const [row] = await getDb()
    .select({ n: count() })
    .from(knowledgeCards)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.publishedVersionId))
    .where(
      and(
        eq(knowledgeCards.organizationId, actor.organizationId),
        eq(knowledgeCards.productId, scope.productId),
        visibleIn(knowledgeCards, scope.marketId),
        isNull(knowledgeCards.archivedAt),
        isNull(knowledgeCards.supersededByCardId),
        eq(knowledgeCardVersions.status, "approved"),
        isNull(knowledgeCardVersions.invalidatedAt),
        gt(knowledgeCardVersions.expiresAt, new Date()),
        inArray(knowledgeCardVersions.usageClassification, [...SCIENCE_USAGE]),
      ),
    );
  return row?.n ?? 0;
}
