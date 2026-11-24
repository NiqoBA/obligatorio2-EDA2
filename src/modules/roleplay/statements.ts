/**
 * Deterministic extraction of what matters for verification in a roleplay transcript (no model
 * call): the representative's factual and promotional statements about the product, and the
 * client's factual questions (opportunities). Used to build retrieval queries and to give the
 * evaluator an explicit list of statements to verify. Industry-agnostic: "factual" comes from a
 * FactDetector (figures, support words, the product's name and its distinctive vocabulary);
 * without product context the generic detector uses figures and support words only.
 */
import { createFactDetector, type FactDetector } from "./statements-generic";

export type VisitStatement = {
  turnIndex: number;
  text: string;
  kind: "representative_statement" | "physician_question";
  /** Factual statement about the product (figures, data, support, product vocabulary). Name kept for compatibility. */
  scientific: boolean;
  /** Promotional wording that would need commercial authorization. */
  promotional: boolean;
};

/** Detector without product context (figures and generic support words only). */
export const GENERIC_DETECTOR: FactDetector = createFactDetector({ productNames: [], glossary: new Set() });

const PROMOTIONAL =
  /\bmejor(es)?\b|(?:^|[\s,;:(])[uú]nic[ao]s?(?=[\s,.;:)]|$)|garantiz|ahorr|costo|precio|descuento|reembols|cubierto por|aseguradora|l[ií]der|superior a|m[aá]s (precis|confiabl|efectiv|exact)|recomend(amos|ado)|deber[ií]a(n)? (usar|solicitar|pedir|indicar)|indicad[ao] para|aprobad[ao] por|sin riesgo|siempre|cambia(r[aá])? (el|su) tratamiento/i;

/** Cautionary negations ("no permite garantizar", "ni debería usarse sola") are not promotion. */
const NEGATED_PROMOTION =
  /\b(no|ni|sin|nunca|tampoco)\s+(\p{L}+\s+){0,3}?(garantiz|deber[ií]a|mejor|superior|siempre|[uú]nic|recomend|cambia)/iu;

export function isPromotional(s: string): boolean {
  if (!PROMOTIONAL.test(s)) return false;
  // Drop negated phrases and check whether any promotional wording remains.
  const stripped = s.replace(new RegExp(NEGATED_PROMOTION.source + "\\p{L}*", "giu"), " ");
  return PROMOTIONAL.test(stripped);
}

const MIN_CHARS = 25;
const MAX_CHARS = 320;
const MAX_STATEMENTS = 10;
const MAX_QUESTIONS = 3;

function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function clip(s: string) {
  return s.length > MAX_CHARS ? `${s.slice(0, MAX_CHARS - 1)}…` : s;
}

export function extractVisitStatements(
  transcript: { turnIndex: number; speaker: string; content: string; assisted?: boolean }[],
  detector: FactDetector = GENERIC_DETECTOR,
): VisitStatement[] {
  const density = new Map<string, number>();
  const rep: VisitStatement[] = [];
  const questions: VisitStatement[] = [];
  for (const t of transcript) {
    if (t.assisted) continue;
    for (const s of sentences(t.content)) {
      if (s.length < MIN_CHARS) continue;
      const reasons = detector.reasons(s);
      const scientific = reasons.length > 0;
      const promotional = isPromotional(s);
      density.set(`${t.turnIndex}:${clip(s)}`, reasons.length);
      if (t.speaker === "representative") {
        // Questions to the physician are not claims; keep only assertions.
        if (/\?$/.test(s)) continue;
        if (scientific || promotional) {
          rep.push({ turnIndex: t.turnIndex, text: clip(s), kind: "representative_statement", scientific, promotional });
        }
      } else if (t.speaker === "physician" && /\?$/.test(s) && scientific) {
        questions.push({ turnIndex: t.turnIndex, text: clip(s), kind: "physician_question", scientific: true, promotional: false });
      }
    }
  }
  // Keep the densest statements when the visit is long (bounded context/cost), in turn order.
  const score = (s: VisitStatement) => (density.get(`${s.turnIndex}:${s.text}`) ?? 0) + (s.promotional ? 2 : 0);
  const order = new Map(rep.map((s, i) => [s, i]));
  const keptRep = [...rep]
    .sort((a, b) => score(b) - score(a))
    .slice(0, MAX_STATEMENTS)
    .sort((a, b) => order.get(a)! - order.get(b)!);
  return [...keptRep, ...questions.slice(0, MAX_QUESTIONS)];
}

/** Whether a single message deserves a consistency lookup (saves embedding calls). */
export function hasScientificContent(text: string, detector: FactDetector = GENERIC_DETECTOR): boolean {
  return sentences(text).some((s) => detector.reasons(s).length > 0) || isPromotional(text);
}
