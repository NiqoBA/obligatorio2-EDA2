/**
 * Segunda pasada de consolidación semántica — VISTA PREVIA (solo lectura, sin IA).
 *
 *   pnpm tsx -r ./tests/support/stub-server-only.cjs scripts/semantic-consolidation-preview.mts [batchId] [--out file.json]
 *
 * Corre dentro de una transacción READ ONLY. No llama a OpenAI ni escribe nada.
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { USAGE_SUGGESTION_LABEL } from "@/modules/import/semantic-consolidation-plan";
import { computeSemanticPlan } from "@/modules/import/semantic-consolidation";

const args = process.argv.slice(2);
const batchId = args.find((a) => /^[0-9a-f-]{36}$/i.test(a)) ?? "f13b174a-f098-4c4e-b031-02cf82762917";
const outIdx = args.indexOf("--out");
const out = outIdx >= 0 ? args[outIdx + 1] : null;

async function main() {
  const db = getDb();
  const p = await db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    return computeSemanticPlan(tx, batchId);
  });
  const s = p.summary;
  console.log(`\n=== Segunda pasada semántica · vista previa · lote ${batchId} ===`);
  const e = p.embeddingStep;
  console.log(`Vectores: ${s.vectorSource} · cobertura de embeddings ${s.embeddingCoverage.withEmbeddings}/${s.embeddingCoverage.total}`);
  console.table({
    "Embeddings faltantes (versiones)": e.versionsMissing,
    "Bloqueadas por confidencialidad sin autorización": e.versionsBlockedConfidential,
    "Tokens estimados": e.estimatedTokens,
    "Costo embeddings USD": Number(e.estimatedCostUsd.toFixed(5)),
    "Autorización de embeddings": e.authorization ? `${e.authorization.authorizedAt.toISOString()} · ${e.authorization.purpose}` : "NO",
  });
  console.table({
    "Independientes analizadas": s.independentAnalyzed,
    "Consolidadas analizadas": s.consolidatedAnalyzed,
    "Candidatos nuevos": s.candidatesNew,
    "Candidatos ampliar consolidada": s.candidatesExtend,
    "Fichas en candidatos": s.cardsInCandidates,
    "Grupos temáticos (no fusionan)": s.thematicGroups,
    "Fichas en grupos temáticos": s.cardsInThematicGroups,
    "Posibles contradicciones": s.contradictions,
    "Excluidas": s.excluded,
    "Permanecerían independientes": s.remainIndependent,
    "Cola hoy": s.queueNow,
    "Cola si se acepta todo": s.queueAfterIfAllAccepted,
    "Tokens entrada (est.)": s.estimatedInputTokens,
    "Tokens salida (est.)": s.estimatedOutputTokens,
    "Costo IA estimado USD (todos)": Number(p.estimatedCostUsd.toFixed(3)),
    "Entra en presupuesto USD": Number(p.costWithinBudgetUsd.toFixed(3)),
    "Candidatos diferidos": p.deferredCandidates,
    "Costo diferido USD": Number(p.deferredCostUsd.toFixed(3)),
    "Presupuesto restante USD": p.remainingBudgetUsd == null ? "sin tope" : Number(p.remainingBudgetUsd.toFixed(3)),
    "Dentro de presupuesto": p.withinBudget,
  });
  console.log("Clasificación de uso sugerida (independientes):");
  console.table(Object.fromEntries(Object.entries(s.usageSuggestions).map(([k, v]) => [USAGE_SUGGESTION_LABEL[k as never], v])));
  console.log("\nCandidatos:");
  for (const c of p.candidates) {
    console.log(
      `\n[${c.mode === "extend" ? `AMPLIAR → ${c.extendsTitle}` : "NUEVA"}]${c.fitsBudget === false ? " [DIFERIDO]" : ""} ${c.relation} · sim min ${c.minSimilarity.toFixed(2)} avg ${c.avgSimilarity.toFixed(2)} · ${c.cardIds.length} fichas`,
    );
    c.titles.forEach((t) => console.log(`   - ${t}`));
    c.warnings.forEach((w) => console.log(`   ⚠ ${w}`));
  }
  console.log("\nPosibles contradicciones:");
  p.contradictions.forEach((c) => console.log(`   ✖ ${c.titles[0]}  ↔  ${c.titles[1]} — ${c.reason}`));
  console.log("\nGrupos temáticos (relacionadas pero distintas; no se fusionan):");
  p.thematicGroups.slice(0, 15).forEach((g) => console.log(`   • ${g.titles.length} fichas: ${g.titles.slice(0, 3).join(" | ")} … — ${g.reasons.slice(0, 2).join("; ")}`));
  console.log("\nExcluidas:");
  p.excluded.forEach((e) => console.log(`   - ${e.title} — ${e.reason}`));
  if (out) {
    writeFileSync(out, JSON.stringify(p, null, 2));
    console.log(`\nVista previa completa → ${out}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
