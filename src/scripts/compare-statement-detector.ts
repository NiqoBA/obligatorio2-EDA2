/**
 * Compares the current (HER2DX word list) statement detector with the generic candidate over the
 * roleplay transcripts ALREADY STORED for an organization. Read-only connection, no AI calls.
 *
 *   pnpm detector:compare --org=southgenetics --out=/path/report.json
 *
 * Per sentence of 25+ chars: representative assertions (factual or promotional) and client
 * questions (factual). Prints a summary and writes the full list (with texts) to --out.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();

{
  const url = new URL(process.env.DATABASE_URL!);
  const prev = url.searchParams.get("options");
  url.searchParams.set("options", `${prev ? `${prev} ` : ""}-c default_transaction_read_only=on`);
  process.env.DATABASE_URL = url.toString();
  process.env.DB_POOL_MAX = "2";
}

import { writeFileSync } from "node:fs";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { knowledgeCardVersions, knowledgeCards, organizations, products, roleplayMessages, roleplaySessions } from "@/db/schema";
import { isPromotional } from "@/modules/roleplay/statements";
import { createFactDetector, productGlossary } from "@/modules/roleplay/statements-generic";

/** The PREVIOUS detector (HER2DX word list), kept here only to compare against it. */
const LEGACY_SCIENCE =
  /her2dx|prueba|puntaje|score|riesgo|reca[ií]da|pcr|respuesta patol[oó]gica|pron[oó]stic|predic|estudi|ensayo|cohorte|evidencia|publicaci|pacientes?|poblaci|limitaci|sensibilidad|especificidad|\d+\s?%|genes?|gen[oó]mic|biomarcador|ihc|ish|tratamiento|terapia|quimio|desescal|escalamiento terap|supervivencia|valida/i;
const legacyIsScientific = (s: string) => LEGACY_SCIENCE.test(s);

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");

function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

type Row = {
  session: string;
  turn: number;
  speaker: string;
  text: string;
  promotional: boolean;
  old: boolean;
  generic: boolean;
  genericReasons: string[];
  promise: boolean;
};

async function main() {
  const slug = arg("org") ?? "southgenetics";
  const out = arg("out");
  const db = getDb();
  const [org] = await db.select().from(organizations).where(eq(organizations.slug, slug));
  if (!org) throw new Error(`No existe la organización ${slug}`);

  const sessions = await db
    .select({ id: roleplaySessions.id, productId: roleplaySessions.productId })
    .from(roleplaySessions)
    .where(eq(roleplaySessions.organizationId, org.id))
    .orderBy(asc(roleplaySessions.startedAt), asc(roleplaySessions.id));
  const productIds = [...new Set(sessions.map((s) => s.productId))];

  // Glossary per product: its approved, published cards (titles, concepts, key points).
  const detectors = new Map<string, ReturnType<typeof createFactDetector>>();
  for (const pid of productIds) {
    const [p] = await db.select({ name: products.name, slug: products.slug }).from(products).where(eq(products.id, pid));
    const cards = await db
      .select({ title: knowledgeCardVersions.title, concept: knowledgeCardVersions.mainConcept, keyPoints: knowledgeCardVersions.keyPoints })
      .from(knowledgeCards)
      .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.publishedVersionId))
      .where(and(eq(knowledgeCards.productId, pid), isNull(knowledgeCards.archivedAt), eq(knowledgeCardVersions.status, "approved")));
    const glossary = productGlossary(cards.flatMap((c) => [c.title, c.concept, ...(c.keyPoints ?? [])]));
    detectors.set(pid, createFactDetector({ productNames: [p?.name ?? "", p?.slug ?? ""], glossary }));
    console.log(`· Producto ${p?.name}: ${cards.length} fichas aprobadas → ${glossary.size} términos de vocabulario.`);
  }

  const msgs = sessions.length
    ? await db
        .select()
        .from(roleplayMessages)
        .where(inArray(roleplayMessages.sessionId, sessions.map((s) => s.id)))
        .orderBy(asc(roleplayMessages.sessionId), asc(roleplayMessages.turnIndex))
    : [];
  const productOf = new Map(sessions.map((s) => [s.id, s.productId]));

  const rows: Row[] = [];
  for (const m of msgs) {
    if (m.assisted || !["representative", "physician"].includes(m.speaker)) continue;
    const det = detectors.get(productOf.get(m.sessionId)!)!;
    for (const s of sentences(m.content)) {
      if (s.length < 25) continue;
      const question = /\?$/.test(s);
      // Same candidates as extractVisitStatements: rep assertions, client questions.
      if (m.speaker === "representative" && question) continue;
      if (m.speaker === "physician" && !question) continue;
      const promotional = m.speaker === "representative" && isPromotional(s);
      const reasons = det.reasons(s);
      rows.push({
        session: m.sessionId.slice(0, 8),
        turn: m.turnIndex,
        speaker: m.speaker === "representative" ? "rep" : "cliente",
        text: s,
        promotional,
        old: legacyIsScientific(s),
        generic: reasons.length > 0,
        genericReasons: reasons,
        promise: det.isPromise(s),
      });
    }
  }

  const count = (f: (r: Row) => boolean) => rows.filter(f).length;
  for (const who of ["rep", "cliente"] as const) {
    const r = (f: (x: Row) => boolean) => count((x) => x.speaker === who && f(x));
    console.log(
      `\n${who === "rep" ? "Afirmaciones del representante" : "Preguntas del cliente"}: ${r(() => true)} frases · viejo ${r((x) => x.old)} · nuevo ${r((x) => x.generic)} · ambos ${r((x) => x.old && x.generic)} · solo viejo ${r((x) => x.old && !x.generic)} · solo nuevo ${r((x) => !x.old && x.generic)} · ninguno ${r((x) => !x.old && !x.generic)}`,
    );
    if (who === "rep") console.log(`  (promocionales, iguales en ambos: ${r((x) => x.promotional)})`);
  }
  const show = (title: string, f: (r: Row) => boolean) => {
    const list = rows.filter(f);
    console.log(`\n${title} (${list.length}):`);
    for (const x of list)
      console.log(`  [${x.speaker} ${x.session}#${x.turn}] ${x.text}${x.generic ? `  ← ${x.genericReasons.join(" + ")}` : x.promise ? "  ← (promesa de seguimiento)" : ""}`);
  };
  show("SOLO EL VIEJO", (x) => x.old && !x.generic);
  show("SOLO EL NUEVO", (x) => !x.old && x.generic);
  show("NINGUNO (frases descartadas por ambos)", (x) => !x.old && !x.generic);
  show("AMBOS", (x) => x.old && x.generic);

  if (out) {
    writeFileSync(out, JSON.stringify({ org: slug, sessions: sessions.length, rows }, null, 2));
    console.log(`\n· Detalle completo en ${out}`);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
