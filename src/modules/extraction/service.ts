import { generateStructured } from "@/modules/ai/registry";
import { locatorFor } from "@/modules/documents/chunking";
import { normalizeForMatch } from "@/modules/documents/text";
import { literalIn, quoteAppearsIn } from "./evidence";
import { buildExtractionUserMessage, EXTRACTION_SYSTEM_PROMPT, type PromptChunk } from "./prompt";
import { extractionOutputSchema, type ExtractedCard, type ExtractedReference } from "./schema";
import { promptFor } from "@/modules/branding/company";
import { cleanTopicName } from "@/lib/topics";

export interface SourceChunk {
  id: string;
  chunkIndex: number;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  sectionTitle: string | null;
}

export interface ExtractionInput {
  organizationId: string;
  processingJobId: string;
  productName: string;
  marketName: string;
  documentTitle: string;
  documentType: string;
  /** Names of the product's existing topics, offered to the AI as suggestions. */
  topics: string[];
  chunks: SourceChunk[];
  /** Called between windows (e.g. to extend a job lease). */
  onProgress?: (done: number, total: number) => Promise<void>;
}

export interface VerifiedEvidence {
  chunkId: string;
  quote: string;
  locator: string;
}

export interface ProposedCard {
  title: string;
  /** Topic proposed by the AI (resolved to an existing or new topic on save). */
  topic: string | null;
  mainConcept: string;
  introExplanation: string;
  advancedExplanation: string;
  keyPoints: string[];
  learningObjectives: string[];
  prerequisites: string[];
  limitations: string[];
  difficulty: "basic" | "intermediate" | "advanced";
  contentType: ExtractedCard["content_type"];
  evidence: VerifiedEvidence[];
}

export interface ProposedReference {
  chunkId: string;
  citationText: string;
  authors: string | null;
  title: string | null;
  journal: string | null;
  year: number | null;
  doi: string | null;
}

export interface ExtractionStats {
  windows: number;
  cardsProposed: number;
  cardsKept: number;
  cardsDiscardedNoEvidence: number;
  cardsDiscardedIncomplete: number;
  cardsDiscardedDuplicate: number;
  evidenceProposed: number;
  evidenceRejected: number;
  referencesProposed: number;
  referencesKept: number;
  embeddedInstructionsDetected: boolean;
  notes: string[];
  /** Provider usage, summed over all calls (when reported). */
  aiCalls: number;
  inputTokens: number;
  outputTokens: number;
  aiLatencyMs: number;
  model: string | null;
}

export interface ExtractionResult {
  cards: ProposedCard[];
  references: ProposedReference[];
  stats: ExtractionStats;
}

export const WINDOW_MAX_CHARS = 40_000;
const MAX_FIELD = 4000;
const MAX_LIST_ITEMS = 12;

/** Split chunks into prompt windows of bounded size, preserving order. */
export function buildWindows<T extends { content: string }>(chunks: T[], maxChars = WINDOW_MAX_CHARS): T[][] {
  const windows: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const c of chunks) {
    if (current.length > 0 && size + c.content.length > maxChars) {
      windows.push(current);
      current = [];
      size = 0;
    }
    current.push(c);
    size += c.content.length;
  }
  if (current.length > 0) windows.push(current);
  return windows;
}

const clean = (s: string | null | undefined, max = MAX_FIELD) => (s ?? "").trim().slice(0, max);
const cleanList = (items: string[]) =>
  items
    .map((i) => clean(i, 1000))
    .filter((i) => i.length > 0)
    .slice(0, MAX_LIST_ITEMS);

/**
 * Run AI extraction over all chunks and keep only what can be traced back to
 * the source: evidence quotes must literally exist in the cited fragment and
 * every kept card must have at least one verified quote.
 */
export async function extractProposals(input: ExtractionInput): Promise<ExtractionResult> {
  const stats: ExtractionStats = {
    windows: 0,
    cardsProposed: 0,
    cardsKept: 0,
    cardsDiscardedNoEvidence: 0,
    cardsDiscardedIncomplete: 0,
    cardsDiscardedDuplicate: 0,
    evidenceProposed: 0,
    evidenceRejected: 0,
    referencesProposed: 0,
    referencesKept: 0,
    embeddedInstructionsDetected: false,
    notes: [],
    aiCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    aiLatencyMs: 0,
    model: null,
  };
  const windows = buildWindows(input.chunks);
  stats.windows = windows.length;

  const cards: ProposedCard[] = [];
  const references: ProposedReference[] = [];
  const seenTitles = new Set<string>();
  const seenCitations = new Set<string>();

  for (const [wi, window] of windows.entries()) {
    const byFragment = new Map<string, SourceChunk>();
    const promptChunks: PromptChunk[] = window.map((c) => {
      const fragmentId = `F${c.chunkIndex}`;
      byFragment.set(fragmentId, c);
      return { fragmentId, content: c.content, pageStart: c.pageStart, pageEnd: c.pageEnd, sectionTitle: c.sectionTitle };
    });

    const t0 = Date.now();
    const { data, usage, model } = await generateStructured(
      {
        system: await promptFor(EXTRACTION_SYSTEM_PROMPT, input.organizationId),
        user: buildExtractionUserMessage(
          {
            productName: input.productName,
            marketName: input.marketName,
            documentTitle: input.documentTitle,
            documentType: input.documentType,
            topics: input.topics,
            windowIndex: wi,
            windowCount: windows.length,
          },
          promptChunks,
        ),
        schema: extractionOutputSchema,
        maxTokens: 32000,
      },
      { purpose: "knowledge_card_extraction", organizationId: input.organizationId, processingJobId: input.processingJobId },
    );

    stats.aiCalls++;
    stats.aiLatencyMs += Date.now() - t0;
    stats.inputTokens += usage.inputTokens ?? 0;
    stats.outputTokens += usage.outputTokens ?? 0;
    stats.model = model;
    if (data.embedded_instructions_detected) stats.embeddedInstructionsDetected = true;
    if (data.notes.trim()) stats.notes.push(clean(data.notes, 1000));

    for (const raw of data.cards) {
      stats.cardsProposed++;
      const card = validateCard(raw, byFragment, stats);
      if (!card) continue;
      const key = normalizeForMatch(card.title);
      if (seenTitles.has(key)) {
        stats.cardsDiscardedDuplicate++;
        continue;
      }
      seenTitles.add(key);
      cards.push(card);
      stats.cardsKept++;
    }

    for (const raw of data.references) {
      stats.referencesProposed++;
      const ref = validateReference(raw, byFragment);
      if (!ref) continue;
      const key = normalizeForMatch(ref.citationText);
      if (seenCitations.has(key)) continue;
      seenCitations.add(key);
      references.push(ref);
      stats.referencesKept++;
    }

    await input.onProgress?.(wi + 1, windows.length);
  }

  return { cards, references, stats };
}

export function validateCard(
  raw: ExtractedCard,
  byFragment: Map<string, SourceChunk>,
  stats: Pick<ExtractionStats, "evidenceProposed" | "evidenceRejected" | "cardsDiscardedNoEvidence" | "cardsDiscardedIncomplete">,
): ProposedCard | null {
  const evidence: VerifiedEvidence[] = [];
  const seen = new Set<string>();
  for (const ev of raw.evidence) {
    stats.evidenceProposed++;
    const chunk = byFragment.get(ev.fragment_id.trim());
    const quote = ev.quote.trim();
    if (!chunk || !quoteAppearsIn(quote, chunk.content)) {
      stats.evidenceRejected++;
      continue;
    }
    const key = `${chunk.id}:${normalizeForMatch(quote)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    evidence.push({ chunkId: chunk.id, quote, locator: locatorFor(chunk) });
  }

  const title = clean(raw.title, 200);
  const mainConcept = clean(raw.main_concept);
  const intro = clean(raw.intro_explanation);
  const advanced = clean(raw.advanced_explanation);
  if (!title || !mainConcept || !intro || !advanced) {
    stats.cardsDiscardedIncomplete++;
    return null;
  }
  if (evidence.length === 0) {
    stats.cardsDiscardedNoEvidence++;
    return null;
  }

  return {
    title,
    topic: cleanTopicName(raw.topic),
    mainConcept,
    introExplanation: intro,
    advancedExplanation: advanced,
    keyPoints: cleanList(raw.key_points),
    learningObjectives: cleanList(raw.learning_objectives),
    prerequisites: cleanList(raw.prerequisites),
    limitations: cleanList(raw.limitations),
    difficulty: raw.difficulty,
    contentType: raw.content_type,
    evidence,
  };
}

export function validateReference(raw: ExtractedReference, byFragment: Map<string, SourceChunk>): ProposedReference | null {
  const chunk = byFragment.get(raw.fragment_id.trim());
  const citationText = clean(raw.citation_text, 1500);
  if (!chunk || !citationText || !quoteAppearsIn(citationText, chunk.content)) return null;
  // Structured fields are kept only if literally written in the citation's fragment.
  const keep = (v: string | null) => (v && literalIn(v, chunk.content) ? clean(v, 500) : null);
  const year = raw.year && literalIn(String(raw.year), chunk.content) ? raw.year : null;
  return {
    chunkId: chunk.id,
    citationText,
    authors: keep(raw.authors),
    title: keep(raw.title),
    journal: keep(raw.journal),
    year,
    doi: keep(raw.doi),
  };
}
