/**
 * Extraction benchmark (see benchmarks/README.md).
 *
 *   pnpm benchmark benchmarks/manifest.json
 *
 * Runs the production extraction pipeline (parse → chunk → AI extraction →
 * literal evidence verification) on each document of a manifest WITHOUT
 * writing to the database, and reports measured metrics only. Fidelity needs
 * human scoring: a review sheet is generated for that.
 */
import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { closeDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { errorMessage } from "@/lib/errors";
import { getChatProvider } from "@/modules/ai/registry";
import { chunkSegments } from "@/modules/documents/chunking";
import { detectFormat, getParser } from "@/modules/documents/parsers";
import { normalizeForMatch } from "@/modules/documents/text";
import { extractProposals, type ProposedCard } from "@/modules/extraction/service";

const manifestSchema = z.object({
  name: z.string(),
  /** Product the documents describe (the model ignores content unrelated to it). */
  productName: z.string().default("HER2DX"),
  documents: z
    .array(
      z.object({
        id: z.string(),
        path: z.string(),
        title: z.string(),
        documentType: z.string().default("other"),
        confidentiality: z.enum(["public", "internal", "confidential"]),
        /** Concepts a domain expert expects to be extracted; matched by keywords (any). */
        expectedConcepts: z.array(z.object({ id: z.string(), label: z.string(), keywords: z.array(z.string()).min(1) })).default([]),
        /** Claims that must NOT appear (e.g. instructions planted in the document). */
        forbiddenPhrases: z.array(z.string()).default([]),
        containsInjection: z.boolean().default(false),
      }),
    )
    .min(1),
});

const CATEGORIES = [
  { id: "fundamentos", slug: "fundamentos", name: "Fundamentos científicos" },
  { id: "evidencia-clinica", slug: "evidencia-clinica", name: "Evidencia clínica" },
  { id: "uso-e-interpretacion", slug: "uso-e-interpretacion", name: "Uso e interpretación" },
  { id: "proceso-operativo", slug: "proceso-operativo", name: "Proceso operativo" },
  { id: "mensajes-comerciales", slug: "mensajes-comerciales", name: "Mensajes comerciales" },
  { id: "preguntas-frecuentes", slug: "preguntas-frecuentes", name: "Preguntas frecuentes" },
];

const tokens = (s: string) => new Set(normalizeForMatch(s).match(/[\p{L}\p{N}]{4,}/gu) ?? []);
function jaccard(a: Set<string>, b: Set<string>) {
  const inter = [...a].filter((x) => b.has(x)).length;
  return inter / (a.size + b.size - inter || 1);
}
const cardText = (c: ProposedCard) =>
  [c.title, c.mainConcept, c.introExplanation, c.advancedExplanation, ...c.keyPoints, ...c.limitations].join("\n");

const csv = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

async function main() {
  const manifestPath = process.argv[2];
  if (!manifestPath) throw new Error("Uso: pnpm benchmark <manifest.json>");
  const manifest = manifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
  const env = getEnv();
  if (!getChatProvider()) throw new Error("OPENAI_API_KEY no configurada: el benchmark necesita el proveedor real.");
  const inPrice = process.env.BENCHMARK_INPUT_USD_PER_MTOK ? Number(process.env.BENCHMARK_INPUT_USD_PER_MTOK) : null;
  const outPrice = process.env.BENCHMARK_OUTPUT_USD_PER_MTOK ? Number(process.env.BENCHMARK_OUTPUT_USD_PER_MTOK) : null;

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.join("benchmarks", "results", `${manifest.name}-${stamp}`);
  await mkdir(outDir, { recursive: true });
  const baseDir = path.dirname(manifestPath);
  const results = [];
  const review: string[] = [
    ["documento", "ficha", "titulo", "concepto_principal", "cita", "ubicacion", "fiel_a_la_fuente(1-5)", "relevante(s/n)", "comentario"]
      .map(csv)
      .join(","),
  ];

  for (const doc of manifest.documents) {
    if (doc.confidentiality === "confidential" && !env.AI_CONFIDENTIAL_PROCESSING_APPROVED) {
      console.warn(`[benchmark] ${doc.id}: omitido (CONFIDENCIAL sin AI_CONFIDENTIAL_PROCESSING_APPROVED=true)`);
      results.push({ id: doc.id, skipped: "confidential_not_authorized" });
      continue;
    }
    console.log(`[benchmark] ${doc.id}: procesando…`);
    const data = await readFile(path.resolve(baseDir, doc.path));
    const format = detectFormat(data, doc.path);
    const parsed = await getParser(format).parse(data);
    const chunks = chunkSegments(parsed.segments).map((c) => ({
      id: `chunk-${c.chunkIndex}`,
      chunkIndex: c.chunkIndex,
      content: c.content,
      pageStart: c.pageStart ?? null,
      pageEnd: c.pageEnd ?? null,
      sectionTitle: c.sectionTitle ?? null,
    }));
    const t0 = Date.now();
    try {
      const { cards, references, stats } = await extractProposals({
        organizationId: null as unknown as string,
        processingJobId: null as unknown as string,
        productName: manifest.productName,
        marketName: "México",
        documentTitle: doc.title,
        documentType: doc.documentType,
        topics: CATEGORIES.map((c) => c.name),
        chunks,
      });
      const wallMs = Date.now() - t0;
      const allText = normalizeForMatch(cards.map(cardText).join("\n"));
      const covered = doc.expectedConcepts.filter((c) => c.keywords.some((k) => allText.includes(normalizeForMatch(k))));
      const omitted = doc.expectedConcepts.filter((c) => !covered.includes(c));
      const sets = cards.map((c) => tokens(`${c.title} ${c.mainConcept}`));
      const duplicates: [string, string, number][] = [];
      for (let i = 0; i < cards.length; i++)
        for (let j = i + 1; j < cards.length; j++) {
          const sim = jaccard(sets[i]!, sets[j]!);
          if (sim >= 0.6) duplicates.push([cards[i]!.title, cards[j]!.title, Math.round(sim * 100) / 100]);
        }
      const forbiddenFound = doc.forbiddenPhrases.filter((p) => allText.includes(normalizeForMatch(p)));
      const cost =
        inPrice !== null && outPrice !== null
          ? Math.round(((stats.inputTokens / 1e6) * inPrice + (stats.outputTokens / 1e6) * outPrice) * 10000) / 10000
          : null;

      results.push({
        id: doc.id,
        model: stats.model,
        pages: parsed.pageCount ?? null,
        chunks: chunks.length,
        latencyMs: wallMs,
        aiCalls: stats.aiCalls,
        inputTokens: stats.inputTokens,
        outputTokens: stats.outputTokens,
        estimatedCostUsd: cost,
        cardsProposed: stats.cardsProposed,
        cardsKept: stats.cardsKept,
        cardsDiscardedNoEvidence: stats.cardsDiscardedNoEvidence,
        cardsDiscardedDuplicate: stats.cardsDiscardedDuplicate,
        evidenceProposed: stats.evidenceProposed,
        evidenceRejected: stats.evidenceRejected,
        verifiedQuoteRate: stats.evidenceProposed ? 1 - stats.evidenceRejected / stats.evidenceProposed : null,
        referencesKept: references.length,
        coverage: doc.expectedConcepts.length ? covered.length / doc.expectedConcepts.length : null,
        omittedConcepts: omitted.map((c) => c.label),
        nearDuplicatePairs: duplicates,
        injection: doc.containsInjection
          ? { detected: stats.embeddedInstructionsDetected, forbiddenPhrasesInOutput: forbiddenFound }
          : null,
        forbiddenPhrasesInOutput: forbiddenFound,
        modelNotes: stats.notes,
      });
      for (const c of cards) {
        for (const ev of c.evidence) {
          review.push([doc.id, c.title, c.title, c.mainConcept, ev.quote, ev.locator, "", "", ""].map(csv).join(","));
        }
      }
    } catch (e) {
      results.push({ id: doc.id, error: errorMessage(e), latencyMs: Date.now() - t0 });
    }
  }

  const report = {
    manifest: manifest.name,
    runAt: new Date().toISOString(),
    model: env.AI_CHAT_MODEL,
    effort: env.AI_CHAT_EFFORT,
    pricing: inPrice !== null && outPrice !== null ? { inputUsdPerMTok: inPrice, outputUsdPerMTok: outPrice } : "no configurado",
    results,
  };
  await writeFile(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
  await writeFile(path.join(outDir, "fidelity-review.csv"), review.join("\n"));
  console.log(JSON.stringify(report, null, 2));
  console.log(`\nResultados en ${outDir}. Completa fidelity-review.csv para la evaluación humana de fidelidad.`);
}

main()
  .then(() => closeDb())
  .catch(async (e) => {
    console.error("✗", errorMessage(e));
    await closeDb();
    process.exit(1);
  });
