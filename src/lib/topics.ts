/**
 * Free topics of knowledge cards (any industry): the AI proposes a short topic per card and the
 * ingestion reuses an existing one when it is "the same" topic. Two topics are the same when their
 * keys match: case, accents, punctuation and Spanish singular/plural are ignored.
 */

const MAX_TOPIC_CHARS = 80;
const MAX_SLUG_CHARS = 60;

function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "");
}

/** Singular/plural-insensitive stem of one word: «clases»/«clase», «condiciones»/«condición», «países»/«país». */
function stem(word: string): string {
  let w = word;
  for (const suffix of ["s", "e", "s"]) {
    if (w.length > 3 && w.endsWith(suffix)) w = w.slice(0, -1);
  }
  return w;
}

/** Comparison key of a topic name or slug. Empty when nothing meaningful is left. */
export function topicKey(topic: string): string {
  return stripAccents(topic)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(stem)
    .join(" ");
}

/** Display name of a new topic: trimmed, single spaces, first letter uppercase. Null when empty. */
export function cleanTopicName(topic: string | null | undefined): string | null {
  const t = (topic ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TOPIC_CHARS).trim();
  if (!t || !topicKey(t)) return null;
  return t.charAt(0).toLocaleUpperCase("es") + t.slice(1);
}

/** URL-safe slug of a topic («Políticas de cambio» → «politicas-de-cambio»). */
export function topicSlug(topic: string): string {
  const s = stripAccents(topic)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_CHARS)
    .replace(/-+$/g, "");
  return s || "tema";
}

/** The existing topic that is the same as `topic` (by name or slug), if any. */
export function findSameTopic<T extends { name: string; slug: string }>(topic: string, existing: readonly T[]): T | undefined {
  const key = topicKey(topic);
  if (!key) return undefined;
  return existing.find((c) => topicKey(c.name) === key || topicKey(c.slug) === key);
}
