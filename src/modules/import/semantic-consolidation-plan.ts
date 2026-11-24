/**
 * Second (semantic) consolidation pass — PURE planner, no I/O, no AI.
 *
 *  1. Candidate generation by vector similarity (existing embeddings when every
 *     card has one; otherwise local TF-IDF vectors with generic synonyms).
 *  2. Structured, deterministic, industry-agnostic compatibility checks per pair
 *     (level subgroups, numbered cases, named sources, figures per measure,
 *     hypothesis vs conclusion, content type, foreign commercial material).
 *     Segment / context-of-use compatibility is checked by the AI step.
 *  3. Agglomerative grouping WITHOUT chaining: two groups merge only if every
 *     cross pair is compatible.
 *
 * Similarity alone never merges cards. The AI step (separate module) validates
 * each candidate and the manager decides in the UI.
 */
import { LATAM_COUNTRIES } from "@/lib/latam";

export type UsageSuggestion =
  | "scientific_educational"
  | "internal_operational"
  | "commercial_pending_authorization"
  | "pending_classification";

export const USAGE_SUGGESTION_LABEL: Record<UsageSuggestion, string> = {
  scientific_educational: "Capacitación",
  internal_operational: "Interno operativo",
  commercial_pending_authorization: "Comercial pendiente de autorización",
  pending_classification: "Pendiente de clasificación",
};

export type SemanticCardInput = {
  cardId: string;
  versionId: string;
  marketId: string;
  title: string;
  mainConcept: string;
  introExplanation: string;
  keyPoints: string[];
  limitations: string[];
  contentType: string | null;
  documentType: string | null;
  documentTitle: string | null;
  hasOpenConflict: boolean;
  inOpenProposal: boolean;
};

export type ConsolidatedTargetInput = {
  cardId: string;
  versionId: string;
  marketId: string;
  title: string;
  mainConcept: string;
  introExplanation: string;
  keyPoints: string[];
  contentType: string | null;
  /** Source originals already folded into it (for compatibility checks). */
  sources: SemanticCardInput[];
};

export type Relation = "equivalent" | "complementary" | "related_distinct" | "contradictory";

export type PairAssessment = {
  relation: Relation;
  similarity: number;
  reasons: string[];
  warnings: string[];
};

/**
 * Industry-agnostic structured features. Domain checks that need expert knowledge (segments,
 * contexts of use) are left to the AI validation step, which every candidate goes through.
 */
export type CardFeatures = {
  /** Level subgroups («riesgo alto», «nivel bajo», «pcr-high»): different levels of one axis are different groups. */
  subgroups: Set<string>;
  /** Numbered educational cases ("caso 3"): different cases are never merged. */
  cases: Set<string>;
  isEducationalCase: boolean;
  /** Named sources: studies, trials, cohorts, plans, standards, versions («ensayo APT», «plan Gold»). */
  trials: Set<string>;
  /** Measures that carry a percentage in the card (the word before the figure: «descuento», «rfi»). */
  outcomes: Set<string>;
  claimStrength: "hypothesis" | "demonstrated" | "neutral";
  /** Percentages per measure. */
  figures: Map<string, number[]>;
  /** Countries mentioned; the batch's own market is removed by {@link foreignFor}. */
  foreignCountries: Set<string>;
  commercial: boolean;
};

// ─── Text normalisation ───────────────────────────────────────────────────

export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

/** Generic synonyms (Spanish/English) that should count as the same token. */
const SYNONYMS: [RegExp, string][] = [
  [/\b(puntuacion|puntaje|puntajes|puntuaciones|scores?)\b/g, " score "],
  [/\b(risk|riesgos?)\b/g, " riesgo "],
];

const STOPWORDS = new Set(
  (
    "a al algo algun alguna algunas alguno algunos ante antes como con contra cual cuales cuando de del desde donde " +
    "durante e el ella ellas ellos en entre era es esa esas ese eso esos esta estas este esto estos fue fueron ha han " +
    "hasta hay la las le les lo los mas me mi mientras muy ni no nos o otra otras otro otros para pero poco por porque " +
    "que se segun ser si sin sobre su sus tambien tanto te tiene tienen todo todos tu un una uno unos y ya the of and " +
    "in to for with on by is are was were be as an at or from that this these those it its can puede pueden debe deben " +
    "documento presentacion estudio estudios informa reporta muestra indica describe presenta seccion fuente fuentes"
  ).split(" "),
);

function stem(token: string): string {
  if (token.length > 5 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("s")) return token.slice(0, -1);
  return token;
}

export function tokenize(text: string): string[] {
  let t = fold(text);
  for (const [re, rep] of SYNONYMS) t = t.replace(re, rep);
  return t
    .split(/[^a-z0-9_+]+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w))
    .map(stem);
}

function cardText(c: { title: string; mainConcept: string; introExplanation: string; keyPoints: string[] }): string {
  // Title and concept weigh double: they carry the claim.
  return [c.title, c.title, c.mainConcept, c.mainConcept, ...c.keyPoints, c.introExplanation].join(" . ");
}

function claimText(c: { title: string; mainConcept: string; keyPoints: string[] }): string {
  return [c.title, c.mainConcept, ...c.keyPoints].join(" . ");
}

// ─── Vectors ──────────────────────────────────────────────────────────────

export type SparseVector = Map<string, number>;

/** TF-IDF (sublinear tf, unigrams + bigrams), L2-normalised. */
export function buildTfidfVectors(texts: string[]): SparseVector[] {
  const docs = texts.map((t) => {
    const toks = tokenize(t);
    const grams = [...toks];
    for (let i = 0; i + 1 < toks.length; i++) grams.push(`${toks[i]}_${toks[i + 1]}`);
    const tf = new Map<string, number>();
    for (const g of grams) tf.set(g, (tf.get(g) ?? 0) + 1);
    return tf;
  });
  const df = new Map<string, number>();
  for (const d of docs) for (const k of d.keys()) df.set(k, (df.get(k) ?? 0) + 1);
  const n = docs.length;
  return docs.map((d) => {
    const v: SparseVector = new Map();
    let norm = 0;
    for (const [k, tf] of d) {
      const w = (1 + Math.log(tf)) * Math.log((1 + n) / (1 + df.get(k)!));
      if (w <= 0) continue;
      v.set(k, w);
      norm += w * w;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [k, w] of v) v.set(k, w / norm);
    return v;
  });
}

export function cosineSparse(a: SparseVector, b: SparseVector): number {
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  let s = 0;
  for (const [k, w] of small) {
    const o = big.get(k);
    if (o) s += w * o;
  }
  return s;
}

export function projectEmbeddingSimilarity(cos: number): number {
  const lexical = THRESHOLDS.lexical_tfidf;
  const k = (lexical.equivalent - lexical.candidate) / (EMBEDDING_CALIBRATION.equivalent - EMBEDDING_CALIBRATION.candidate);
  return Math.max(0, Math.min(1, lexical.candidate + (cos - EMBEDDING_CALIBRATION.candidate) * k));
}

export function cosineDense(a: number[], b: number[]): number {
  let s = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    s += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? s / Math.sqrt(na * nb) : 0;
}

/**
 * - lexical_tfidf: no embeddings available.
 * - hybrid_embeddings: per pair, max(lexical, projected embedding similarity) when both cards
 *   have an embedding; lexical otherwise. Deterministic checks are identical in both modes.
 */
export type VectorSource = "hybrid_embeddings" | "lexical_tfidf";

/**
 * Embedding cosine (text-embedding-3-small) projected onto the calibrated lexical scale:
 * EMBEDDING_CALIBRATION.candidate → lexical candidate, .equivalent → lexical equivalent.
 *
 * Default calibrated on the first pilot library (2026-11-09, 237 cards, 28,203 pairs): a very
 * homogeneous domain (median pair cosine 0.648, p99 0.831, p99.9 0.929). Lexical candidate pairs have
 * embedding p10 = 0.891; lexical equivalents min 0.928 / median 0.943. Manual review of
 * embedding-only pairs: ≥0.89 mostly genuine redundancy; 0.85–0.89 mixed (distinct concepts such
 * as intra- vs inter-laboratory precision). 0.80 (previous provisional value) was far too low.
 */
export const EMBEDDING_CALIBRATION = { candidate: 0.89, equivalent: 0.94, provisional: false };

export const THRESHOLDS: Record<VectorSource, { candidate: number; equivalent: number }> = {
  hybrid_embeddings: { candidate: 0.26, equivalent: 0.55 },
  // Default from the first pilot library (2026-11-09): 0.26 keeps precision; below ~0.22 false positives appear.
  lexical_tfidf: { candidate: 0.26, equivalent: 0.55 },
};

// ─── Structured features ──────────────────────────────────────────────────

/** Words that introduce a named source: «el estudio APT», «cohortes como DAPHNe y X», «el plan Gold». */
const SOURCE_CUE = /^(estudios?|ensayos?|trials?|cohortes?|programas?|planes|plan|normas?|versi[oó]n|versiones|modelos?|campa[nñ]as?|series?|protocolos?|registros?)$/i;
const CONNECTOR = /^(como|del|de|la|el|los|las|y|e|en|o|,)$/i;
/** A name: has a capital letter beyond the first position, is all caps, or mixes letters and digits. */
const NAMED = /^(?=.*[A-Za-z])(?:[A-Z0-9][A-Za-z0-9-]*[A-Z0-9][A-Za-z0-9-]*|[A-Z][a-z]+-?\d+|[A-Z][a-z]+)$/;

function namedSources(raw: string): Set<string> {
  const out = new Set<string>();
  const tokens = raw.match(/[\p{L}\p{N}-]+|,/gu) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    if (!SOURCE_CUE.test(tokens[i]!)) continue;
    for (let j = i + 1, taken = 0; j < tokens.length && j <= i + 8 && taken < 4; j++) {
      const tk = tokens[j]!;
      if (CONNECTOR.test(tk)) continue;
      if (!NAMED.test(tk)) break;
      out.add(tk.toUpperCase().replace(/[-\s]/g, ""));
      taken++;
    }
  }
  return out;
}

const LEVEL_WORD = "alto|alta|high|medio|media|intermedio|intermedia|med|bajo|baja|low";
const NOT_AXIS = /^(muy|mas|menos|tan|nivel de|grado)$/;
function levelOf(w: string): "high" | "low" | "med" {
  return /alt|high/.test(w) ? "high" : /baj|low/.test(w) ? "low" : "med";
}

/** Measure a percentage refers to: the last meaningful word before it (time units and numbers skipped). */
const SKIP_BEFORE_FIGURE = /^(\d+([.,]\d+)?|anos?|meses|mes|dias?|semanas?|horas?|fue|fueron|es|son|del|de|el|la|los|las|un|una|en|a|al|con|y|por|para|se|que|hasta|cerca|aproximadamente|casi|anual|anuales|mensual|mensuales|semanal|diari[oa]|total|promedio|medi[oa]|global|general|final|inicial|net[oa]|brut[oa]|maxim[oa]|minim[oa])$/;

/** Countries/regions detected in a card (folded). Which ones are «foreign» depends on the batch's market. */
const COUNTRIES = [
  ...new Set([
    "mexic", "argentin", "espana", "estados unidos", "europa",
    ...LATAM_COUNTRIES.map((c) => fold(c.name)),
  ]),
];

const HYPOTHESIS = /\bpodria|\bpodrian|sugier|hipotesis|explorator|se explor|\bpropone|\bplantea|\bposible|requiere validacion|no permite establecer|\bpotencial/;
const DEMONSTRATED = /demostr|se asocio|se asocia de manera independiente|validad[oa]|confirm|significativ/;

export function extractFeatures(c: SemanticCardInput | ConsolidatedTargetInput): CardFeatures {
  const raw = claimText(c);
  const t = fold(raw);
  const subgroups = new Set<string>();
  for (const m of t.matchAll(new RegExp(`\\b([a-z0-9]{3,})[\\s-]*(?:score\\s*)?(${LEVEL_WORD})\\b`, "g"))) {
    if (!NOT_AXIS.test(m[1]!) && !/^(score|nivel)$/.test(m[1]!)) subgroups.add(`${m[1]}_${levelOf(m[2]!)}`);
  }
  for (const m of t.matchAll(/\b(alto|alta|bajo|baja) ([a-z]{4,})\b/g)) subgroups.add(`${m[2]}_${levelOf(m[1]!)}`);
  const cases = new Set([...t.matchAll(/\bcaso (?:[a-z]+ )?(?:n[°o.]?\s*)?(\d+)\b/g)].map((m) => m[1]!));
  const trials = namedSources(raw);
  const hyp = HYPOTHESIS.test(t);
  const dem = DEMONSTRATED.test(t);

  // Figures per measure: percentages with the word they refer to.
  const figures = new Map<string, number[]>();
  for (const sentence of t.split(/(?<=[.;:])\s+/)) {
    for (const m of sentence.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)) {
      const before = sentence.slice(0, m.index).split(/[^a-z0-9_]+/).filter(Boolean).reverse();
      const measure = before.find((w) => !SKIP_BEFORE_FIGURE.test(w) && w.length >= 2);
      if (!measure) continue;
      figures.set(measure, [...(figures.get(measure) ?? []), Number(m[1]!.replace(",", "."))]);
    }
  }
  const outcomes = new Set(figures.keys());

  const src = "documentTitle" in c ? fold(`${c.documentTitle ?? ""} ${raw}`) : t;
  const foreignCountries = new Set(COUNTRIES.filter((f) => src.includes(f)));
  const commercial =
    ("documentType" in c && (c.documentType === "commercial_guide" || c.documentType === "partner_material")) ||
    c.contentType === "commercial_message" ||
    c.contentType === "pricing";

  return {
    subgroups,
    cases,
    isEducationalCase: /\bcaso (educativo|clinico|practico|de ejemplo)\b|\bcaso \d+\b/.test(t),
    trials,
    outcomes,
    claimStrength: hyp && !dem ? "hypothesis" : dem && !hyp ? "demonstrated" : "neutral",
    figures,
    foreignCountries,
    commercial,
  };
}

const intersects = <T>(a: Set<T>, b: Set<T>) => [...a].some((x) => b.has(x));

/** Countries of a card that are NOT the batch's market (the market's own name is home, never foreign). */
export function foreignFor(f: CardFeatures, homeMarketName: string): string[] {
  const home = fold(homeMarketName);
  return [...f.foreignCountries].filter((c) => !home.includes(c) && !c.includes(home));
}

/** Cards that must never be merged into the batch market's consolidated content. */
export function outOfScopeReason(c: SemanticCardInput, f: CardFeatures, homeMarketName: string): string | null {
  const foreign = foreignFor(f, homeMarketName);
  if (f.commercial && foreign.length > 0) {
    return `Material comercial de otro país (${foreign.join(", ")}): no se mezcla con claims para ${homeMarketName}`;
  }
  return null;
}

export function usageSuggestionFor(c: SemanticCardInput): UsageSuggestion {
  if (c.contentType === "commercial_message") return "commercial_pending_authorization";
  if (c.documentType === "commercial_guide" || c.documentType === "partner_material") {
    return "commercial_pending_authorization";
  }
  if (c.contentType === "sop" || c.contentType === "pricing") return "internal_operational";
  if (
    (c.contentType === "scientific_evidence" || c.contentType === "product_information") &&
    (c.documentType === "publication" || c.documentType === "scientific_presentation")
  ) {
    return "scientific_educational";
  }
  return "pending_classification";
}

/**
 * Deterministic compatibility of two cards. Only `equivalent`/`complementary`
 * pairs may ever be consolidated; `related_distinct` can be grouped by theme
 * without merging claims; `contradictory` is surfaced, never resolved.
 */
export function assessPair(
  a: { features: CardFeatures; contentType: string | null },
  b: { features: CardFeatures; contentType: string | null },
  similarity: number,
  source: VectorSource,
): PairAssessment {
  const fa = a.features;
  const fb = b.features;
  const reasons: string[] = [];
  const warnings: string[] = [];

  if ((a.contentType ?? "unknown") !== (b.contentType ?? "unknown")) {
    reasons.push(`Tipo de contenido distinto (${a.contentType ?? "—"} vs ${b.contentType ?? "—"})`);
  }
  if (fa.commercial !== fb.commercial) reasons.push("Material comercial mezclado con material de producto");
  const axes = new Set([...fa.subgroups, ...fb.subgroups].map((g) => g.slice(0, g.lastIndexOf("_"))));
  for (const axis of axes) {
    const la = [...fa.subgroups].filter((g) => g.startsWith(`${axis}_`));
    const lb = [...fb.subgroups].filter((g) => g.startsWith(`${axis}_`));
    if (la.length > 0 && lb.length > 0 && !la.some((g) => lb.includes(g))) {
      reasons.push(`Subgrupos distintos (${la.join("/")} vs ${lb.join("/")})`);
    }
  }
  if (fa.cases.size > 0 && fb.cases.size > 0 && !intersects(fa.cases, fb.cases)) {
    reasons.push(`Casos distintos (caso ${[...fa.cases].join("/")} vs caso ${[...fb.cases].join("/")})`);
  }
  if (fa.isEducationalCase && fb.isEducationalCase && !(fa.cases.size > 0 && intersects(fa.cases, fb.cases))) {
    warnings.push("Casos educativos sin identificador común: verificar que se trate del mismo caso antes de unir");
  }
  if (
    (fa.claimStrength === "hypothesis" && fb.claimStrength === "demonstrated") ||
    (fa.claimStrength === "demonstrated" && fb.claimStrength === "hypothesis")
  ) {
    reasons.push("Hipótesis/exploratorio vs conclusión demostrada");
  }

  // Figures for the same outcome.
  const sharedTrial = intersects(fa.trials, fb.trials);
  for (const [outcome, va] of fa.figures) {
    const vb = fb.figures.get(outcome);
    if (!vb) continue;
    const overlap = va.some((x) => vb.some((y) => Math.abs(x - y) <= 0.5));
    if (overlap) continue;
    if (sharedTrial) {
      return {
        relation: "contradictory",
        similarity,
        reasons: [`Cifras distintas de ${outcome} para la misma fuente (${va.join(", ")}% vs ${vb.join(", ")}%)`],
        warnings,
      };
    }
    warnings.push(`Cifras de ${outcome} de fuentes o contextos distintos: no combinar en un único resultado`);
  }
  if (fa.trials.size > 0 && fb.trials.size > 0 && !sharedTrial) {
    warnings.push(`Fuentes distintas (${[...fa.trials].join("/")} vs ${[...fb.trials].join("/")}): reportar por separado`);
  }

  if (reasons.length > 0) return { relation: "related_distinct", similarity, reasons, warnings };
  const t = THRESHOLDS[source];
  const sameTrials = [...fa.trials].sort().join() === [...fb.trials].sort().join();
  const relation: Relation = similarity >= t.equivalent && sameTrials && warnings.length === 0 ? "equivalent" : "complementary";
  return { relation, similarity, reasons, warnings };
}

// ─── Planning ─────────────────────────────────────────────────────────────

export type SemanticCandidate = {
  key: string;
  mode: "new" | "extend";
  extendsCardId: string | null;
  extendsTitle: string | null;
  cardIds: string[];
  versionIds: string[];
  titles: string[];
  relation: "equivalent" | "complementary";
  minSimilarity: number;
  avgSimilarity: number;
  warnings: string[];
  usageSuggestion: UsageSuggestion;
  inputTokenEstimate: number;
  outputTokenEstimate: number;
  /** Filled by the server against the batch budget (processing order = array order). */
  estimatedCostUsd?: number;
  fitsBudget?: boolean;
};

export type ThematicGroup = { cardIds: string[]; titles: string[]; reasons: string[] };
export type ContradictionPair = { cardIds: [string, string]; versionIds: [string, string]; titles: [string, string]; reason: string };
export type ExcludedCard = { cardId: string; title: string; reason: string };

export type SemanticPlanSummary = {
  vectorSource: VectorSource;
  embeddingCoverage: { withEmbeddings: number; total: number };
  independentAnalyzed: number;
  consolidatedAnalyzed: number;
  candidatesNew: number;
  candidatesExtend: number;
  cardsInCandidates: number;
  thematicGroups: number;
  cardsInThematicGroups: number;
  contradictions: number;
  excluded: number;
  remainIndependent: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  queueNow: number;
  /** Best case if the AI confirms and the manager accepts every candidate. */
  queueAfterIfAllAccepted: number;
  usageSuggestions: Record<UsageSuggestion, number>;
};

export type SemanticPlan = {
  candidates: SemanticCandidate[];
  thematicGroups: ThematicGroup[];
  contradictions: ContradictionPair[];
  excluded: ExcludedCard[];
  summary: SemanticPlanSummary;
};

export type SemanticPlanOptions = {
  maxCardsPerGroup?: number;
  /** Source sets (sorted, comma-joined) already proposed in any status: never re-proposed. */
  existingProposalKeys?: Set<string>;
  /**
   * Card sets the AI already judged NOT consolidable (thematic only / keep separate / contradictory).
   * A new candidate holding ≥2 cards of one of these sets is never proposed again (no paying twice
   * for the same decision); those cards stay independent.
   */
  rejectedSets?: string[][];
  /** Pre-computed dense vectors by cardId (existing embeddings). Used only if every card has one. */
  embeddings?: Map<string, number[]>;
  queueNow?: number;
  overheadInputTokens?: number;
  estOutputTokensPerCard?: number;
  maxOutputTokensPerCall?: number;
};

export function semanticKey(cardIds: string[], extendsCardId: string | null = null): string {
  return `${extendsCardId ? `${extendsCardId}+` : ""}${[...new Set(cardIds)].sort().join(",")}`;
}

export function planSemanticConsolidation(input: {
  independents: SemanticCardInput[];
  consolidated: ConsolidatedTargetInput[];
  marketId: string;
  /** Catalog name of the batch's market (e.g. «México»): its own country is never «foreign». */
  marketName: string;
  options?: SemanticPlanOptions;
}): SemanticPlan {
  const opts = input.options ?? {};
  const maxGroup = opts.maxCardsPerGroup ?? 8;
  const existing = opts.existingProposalKeys ?? new Set<string>();
  const rejected = (opts.rejectedSets ?? []).map((ids) => new Set(ids));

  // Market isolation + exclusions.
  const excluded: ExcludedCard[] = [];
  const pool: { card: SemanticCardInput; features: CardFeatures }[] = [];
  for (const card of input.independents) {
    if (card.marketId !== input.marketId) continue;
    const features = extractFeatures(card);
    const out = outOfScopeReason(card, features, input.marketName);
    if (out) excluded.push({ cardId: card.cardId, title: card.title, reason: out });
    else if (card.hasOpenConflict) excluded.push({ cardId: card.cardId, title: card.title, reason: "Conflicto de contenido abierto: se resuelve antes de agrupar" });
    else if (card.inOpenProposal) excluded.push({ cardId: card.cardId, title: card.title, reason: "Ya forma parte de una propuesta abierta" });
    else pool.push({ card, features });
  }
  const targets = input.consolidated
    .filter((t) => t.marketId === input.marketId)
    .map((t) => ({ target: t, features: extractFeatures(t), sourceFeatures: t.sources.map((s) => extractFeatures(s)) }));

  // Vectors: lexical always; real embeddings (reused, never computed here) where both cards have one.
  const allIds = [...pool.map((p) => p.card.cardId), ...targets.map((t) => t.target.cardId)];
  const dense = allIds.map((id) => opts.embeddings?.get(id) ?? null);
  const withEmbeddings = dense.filter(Boolean).length;
  const source: VectorSource = withEmbeddings > 0 ? "hybrid_embeddings" : "lexical_tfidf";
  const th = THRESHOLDS[source];
  const lex = buildTfidfVectors([...pool.map((p) => cardText(p.card)), ...targets.map((t) => cardText(t.target))]);
  const simCache = new Map<string, number>();
  const sim = (i: number, j: number) => {
    const key = i < j ? `${i}:${j}` : `${j}:${i}`;
    let v = simCache.get(key);
    if (v === undefined) {
      v = cosineSparse(lex[i]!, lex[j]!);
      const a = dense[i];
      const b = dense[j];
      if (a && b) v = Math.max(v, projectEmbeddingSimilarity(cosineDense(a, b)));
      simCache.set(key, v);
    }
    return v;
  };
  const n = pool.length;
  const tIdx = (k: number) => n + k;

  // Pairwise assessments among the pool (cached).
  const pairs = new Map<string, PairAssessment>();
  const pk = (i: number, j: number) => (i < j ? `${i}:${j}` : `${j}:${i}`);
  const assess = (i: number, j: number) => {
    const key = pk(i, j);
    let a = pairs.get(key);
    if (!a) {
      a = assessPair(
        { features: pool[i]!.features, contentType: pool[i]!.card.contentType },
        { features: pool[j]!.features, contentType: pool[j]!.card.contentType },
        sim(i, j),
        source,
      );
      pairs.set(key, a);
    }
    return a;
  };

  const edges: { i: number; j: number; s: number }[] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const s = sim(i, j);
    if (s >= th.candidate) edges.push({ i, j, s });
  }
  edges.sort((a, b) => b.s - a.s);

  const contradictions: ContradictionPair[] = [];
  const thematicEdges: { i: number; j: number; reasons: string[] }[] = [];
  for (const e of edges) {
    const a = assess(e.i, e.j);
    if (a.relation === "contradictory") {
      contradictions.push({
        cardIds: [pool[e.i]!.card.cardId, pool[e.j]!.card.cardId],
        versionIds: [pool[e.i]!.card.versionId, pool[e.j]!.card.versionId],
        titles: [pool[e.i]!.card.title, pool[e.j]!.card.title],
        reason: a.reasons[0]!,
      });
    } else if (a.relation === "related_distinct") {
      thematicEdges.push({ i: e.i, j: e.j, reasons: a.reasons });
    }
  }

  // Complete-linkage agglomeration over compatible edges (no chaining).
  const clusterOf = pool.map((_, i) => i);
  const members = new Map<number, number[]>(pool.map((_, i) => [i, [i]]));
  const compatible = (x: number, y: number) => {
    const r = assess(x, y).relation;
    return (r === "equivalent" || r === "complementary") && sim(x, y) >= th.candidate * 0.75;
  };
  for (const e of edges) {
    const ca = clusterOf[e.i]!;
    const cb = clusterOf[e.j]!;
    if (ca === cb) continue;
    const A = members.get(ca)!;
    const B = members.get(cb)!;
    if (A.length + B.length > maxGroup) continue;
    if (!A.every((x) => B.every((y) => compatible(x, y)))) continue;
    for (const y of B) clusterOf[y] = ca;
    members.set(ca, [...A, ...B]);
    members.delete(cb);
  }

  // Extension of existing consolidated cards: a cluster (or single card) close to a target and
  // compatible with every original already folded into it.
  const compatibleWithTarget = (i: number, k: number) => {
    const t = targets[k]!;
    if ((t.target.contentType ?? "unknown") !== (pool[i]!.card.contentType ?? "unknown")) return false;
    const checks = [t.features, ...t.sourceFeatures];
    return checks.every((f) => {
      const r = assessPair(
        { features: pool[i]!.features, contentType: pool[i]!.card.contentType },
        { features: f, contentType: t.target.contentType },
        1,
        source,
      ).relation;
      return r === "equivalent" || r === "complementary";
    });
  };
  const bestTarget = (idxs: number[]) => {
    let best: { k: number; s: number } | null = null;
    for (let k = 0; k < targets.length; k++) {
      const sims = idxs.map((i) => sim(i, tIdx(k)));
      const avg = sims.reduce((x, y) => x + y, 0) / sims.length;
      if (Math.min(...sims) < th.candidate) continue;
      if (!idxs.every((i) => compatibleWithTarget(i, k))) continue;
      if (!best || avg > best.s) best = { k, s: avg };
    }
    return best;
  };

  const overhead = opts.overheadInputTokens ?? 1_200;
  const perCardOut = opts.estOutputTokensPerCard ?? 280;
  const maxOut = opts.maxOutputTokensPerCall ?? 3_500;
  const estimate = (idxs: number[], targetK: number | null) => {
    const chars =
      idxs.reduce((acc, i) => acc + Math.min(1_400, claimText(pool[i]!.card).length + 400), 0) +
      (targetK != null ? 1_500 : 0);
    return {
      input: overhead + 400 + Math.ceil(chars / 4),
      output: Math.min(maxOut, 700 + perCardOut * (idxs.length + (targetK != null ? 1 : 0))),
    };
  };

  const candidates: SemanticCandidate[] = [];
  const used = new Set<number>();
  const extendBuckets = new Map<number, number[]>();
  const buildCandidate = (idxs: number[], targetK: number | null): SemanticCandidate | null => {
    const cardIds = idxs.map((i) => pool[i]!.card.cardId);
    const t = targetK != null ? targets[targetK]!.target : null;
    const key = semanticKey(cardIds, t?.cardId ?? null);
    if (existing.has(key) || existing.has(semanticKey(cardIds))) return null;
    if (rejected.some((set) => cardIds.filter((id) => set.has(id)).length >= 2)) return null;
    const sims: number[] = [];
    const warnings = new Set<string>();
    let allEq = true;
    for (let x = 0; x < idxs.length; x++) for (let y = x + 1; y < idxs.length; y++) {
      const a = assess(idxs[x]!, idxs[y]!);
      sims.push(a.similarity);
      a.warnings.forEach((w) => warnings.add(w));
      if (a.relation !== "equivalent") allEq = false;
    }
    if (targetK != null) idxs.forEach((i) => sims.push(sim(i, tIdx(targetK))));
    const usage = idxs.map((i) => usageSuggestionFor(pool[i]!.card));
    const est = estimate(idxs, targetK);
    return {
      key,
      mode: t ? "extend" : "new",
      extendsCardId: t?.cardId ?? null,
      extendsTitle: t?.title ?? null,
      cardIds,
      versionIds: idxs.map((i) => pool[i]!.card.versionId),
      titles: idxs.map((i) => pool[i]!.card.title),
      relation: allEq && !t ? "equivalent" : "complementary",
      minSimilarity: sims.length ? Math.min(...sims) : 0,
      avgSimilarity: sims.length ? sims.reduce((x, y) => x + y, 0) / sims.length : 0,
      warnings: [...warnings],
      usageSuggestion: usage.every((u) => u === usage[0]) ? usage[0]! : "pending_classification",
      inputTokenEstimate: est.input,
      outputTokenEstimate: est.output,
    };
  };

  for (const idxs of members.values()) {
    if (idxs.length < 2) continue;
    const bt = bestTarget(idxs);
    if (bt) {
      extendBuckets.set(bt.k, [...(extendBuckets.get(bt.k) ?? []), ...idxs]);
      idxs.forEach((i) => used.add(i));
      continue;
    }
    const c = buildCandidate(idxs, null);
    if (c) {
      candidates.push(c);
      idxs.forEach((i) => used.add(i));
    }
  }
  for (let i = 0; i < n; i++) {
    if (used.has(i) || members.get(clusterOf[i]!)!.length > 1) continue;
    const bt = bestTarget([i]);
    if (bt) {
      extendBuckets.set(bt.k, [...(extendBuckets.get(bt.k) ?? []), i]);
      used.add(i);
    }
  }
  for (const [k, idxs] of extendBuckets) {
    for (let s = 0; s < idxs.length; s += maxGroup) {
      const c = buildCandidate(idxs.slice(s, s + maxGroup), k);
      if (c) candidates.push(c);
      else idxs.slice(s, s + maxGroup).forEach((i) => used.delete(i));
    }
  }

  // Priority (also the processing order when the budget is short): equivalents first, then similarity.
  candidates.sort(
    (a, b) =>
      Number(b.relation === "equivalent") - Number(a.relation === "equivalent") || b.avgSimilarity - a.avgSimilarity,
  );

  // Thematic groups (related but distinct): union-find over related_distinct edges, cards not in candidates.
  const parent = pool.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
  const liveThematic = thematicEdges.filter((e) => !used.has(e.i) && !used.has(e.j));
  for (const e of liveThematic) {
    const ra = find(e.i);
    const rb = find(e.j);
    if (ra !== rb) parent[rb] = ra;
  }
  const tReasons = new Map<number, Set<string>>();
  for (const e of liveThematic) {
    const r = find(e.i);
    tReasons.set(r, new Set([...(tReasons.get(r) ?? []), ...e.reasons]));
  }
  const comps = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (used.has(i)) continue;
    const r = find(i);
    comps.set(r, [...(comps.get(r) ?? []), i]);
  }
  const thematicGroups: ThematicGroup[] = [...comps.entries()]
    .filter(([, idxs]) => idxs.length >= 2)
    .map(([r, idxs]) => ({
      cardIds: idxs.map((i) => pool[i]!.card.cardId),
      titles: idxs.map((i) => pool[i]!.card.title),
      reasons: [...(tReasons.get(r) ?? [])].slice(0, 6),
    }));

  const usageSuggestions: Record<UsageSuggestion, number> = {
    scientific_educational: 0,
    internal_operational: 0,
    commercial_pending_authorization: 0,
    pending_classification: 0,
  };
  for (const c of input.independents) if (c.marketId === input.marketId) usageSuggestions[usageSuggestionFor(c)] += 1;

  const cardsInCandidates = candidates.reduce((a, c) => a + c.cardIds.length, 0);
  const queueNow = opts.queueNow ?? input.independents.length + input.consolidated.length;
  const reduction = candidates.reduce((a, c) => a + (c.mode === "new" ? c.cardIds.length - 1 : c.cardIds.length), 0);

  return {
    candidates,
    thematicGroups,
    contradictions,
    excluded,
    summary: {
      vectorSource: source,
      embeddingCoverage: { withEmbeddings, total: allIds.length },
      independentAnalyzed: pool.length,
      consolidatedAnalyzed: targets.length,
      candidatesNew: candidates.filter((c) => c.mode === "new").length,
      candidatesExtend: candidates.filter((c) => c.mode === "extend").length,
      cardsInCandidates,
      thematicGroups: thematicGroups.length,
      cardsInThematicGroups: thematicGroups.reduce((a, g) => a + g.cardIds.length, 0),
      contradictions: contradictions.length,
      excluded: excluded.length,
      remainIndependent: input.independents.filter((c) => c.marketId === input.marketId).length - cardsInCandidates,
      estimatedInputTokens: candidates.reduce((a, c) => a + c.inputTokenEstimate, 0),
      estimatedOutputTokens: candidates.reduce((a, c) => a + c.outputTokenEstimate, 0),
      queueNow,
      queueAfterIfAllAccepted: queueNow - reduction,
      usageSuggestions,
    },
  };
}
