/**
 * Phase 0 · introductory sequence (HER2DX México) — DRAFT ONLY.
 *
 * 1. Proposes three introductory cards written ONLY from the organization's own documents, through
 *    the existing review flow (pending_review; nothing is approved or published).
 * 2. Drafts a curriculum proposal that restructures Phase 0 into
 *      01 · Qué es HER2 positivo y qué es HER2DX
 *      02 · Cómo interpretar los biomarcadores y sus límites
 *    copying every other objective of the published version unchanged.
 * Idempotent: re-running reuses the cards / proposal already created.
 *
 * Usage: NODE_OPTIONS=--conditions=react-server npx tsx scripts/phase0-intro-proposal.ts <actor-email>
 */
import "dotenv/config";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, closeDb } from "@/db/client";
import { curriculumProposals, knowledgeCardVersions, knowledgeCards, learningPrograms, markets, products, users } from "@/db/schema";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { proposeCardFromSources } from "@/modules/cards/proposal-service";
import { proposePhaseRestructure } from "@/modules/learning/curriculum-service";

async function main() {
const MARKER = "[Fase 0 · secuencia introductoria]";
const email = process.argv[2];
if (!email) throw new Error("Falta el email del actor (gerente/admin que firma la propuesta).");

const db = getDb();
const [u] = await db.select().from(users).where(eq(users.email, email)).limit(1);
if (!u) throw new Error("Usuario no encontrado");
const actor = (await loadActorByAuthUserId(u.authUserId))!;
const [scope] = await db
  .select({ productId: products.id, marketId: markets.id })
  .from(products)
  .innerJoin(markets, eq(markets.organizationId, products.organizationId))
  .where(and(eq(products.organizationId, actor.organizationId), eq(products.slug, "her2dx"), eq(markets.code, "MX")));
if (!scope) throw new Error("HER2DX México no encontrado");

/** Existing approved cards (by id prefix, within HER2DX MX). */
async function card(prefix: string) {
  const [c] = await db
    .select({ id: knowledgeCards.id })
    .from(knowledgeCards)
    .where(and(sql`${knowledgeCards.id}::text like ${prefix + "%"}`, eq(knowledgeCards.productId, scope.productId), eq(knowledgeCards.marketId, scope.marketId)));
  if (!c) throw new Error(`Ficha ${prefix} no encontrada`);
  return c.id;
}

/** Reuse a proposal already created by this script (same title + marker). */
async function existing(title: string) {
  const [v] = await db
    .select({ cardId: knowledgeCardVersions.cardId })
    .from(knowledgeCardVersions)
    .innerJoin(knowledgeCards, eq(knowledgeCards.id, knowledgeCardVersions.cardId))
    .where(and(eq(knowledgeCardVersions.title, title), sql`${knowledgeCardVersions.changeSummary} like ${MARKER + "%"}`, eq(knowledgeCards.marketId, scope.marketId)))
    .limit(1);
  return v?.cardId ?? null;
}

const common = { productId: scope.productId, marketId: scope.marketId, categorySlug: "fundamentos", difficulty: "basic" as const, prerequisites: [] as string[] };

const proposals = [
  {
    ...common,
    contentType: "scientific_evidence" as const,
    title: "Qué es HER2 y qué significa «HER2 positivo»",
    mainConcept:
      "HER2 es el receptor 2 del factor de crecimiento epidérmico humano. Un cáncer de mama es HER2 positivo cuando el tumor presenta sobreexpresión de este receptor; el estado HER2 lo determina la anatomía patológica según las guías.",
    introExplanation:
      "HER2 es la sigla del receptor 2 del factor de crecimiento epidérmico humano. La revisión de Tolaney describe los cánceres de mama HER2 positivos como los caracterizados por la sobreexpresión de este receptor. En los materiales de HER2DX, «HER2 +3» se define como sobreexpresión de HER2 y la sigla ISH corresponde a hibridación in situ.",
    advancedExplanation:
      "El estado HER2 se determina en el tejido tumoral. La guía española citada indica que debe determinarse según las guías ASCO-CAP, y la revisión de Tolaney menciona la evaluación estándar de HER2 mediante inmunohistoquímica (IHC) e hibridación in situ (ISH). Que un tumor sea HER2 positivo importa porque existen terapias dirigidas a HER2: según la revisión, la introducción de terapias anti-HER2, en particular trastuzumab con quimioterapia, mejoró sustancialmente los resultados en la enfermedad en estadio temprano.",
    keyPoints: [
      "HER2 = receptor 2 del factor de crecimiento epidérmico humano.",
      "HER2 positivo: el tumor presenta sobreexpresión de HER2 (en los materiales, «HER2 +3»); los materiales también nombran los casos «HER2 ISH+», evaluados por hibridación in situ.",
      "El estado HER2 lo determina la patología con IHC e ISH, según las guías ASCO-CAP.",
      "Existen terapias dirigidas a HER2, como trastuzumab.",
    ],
    learningObjectives: ["Explicar con tus palabras qué significa que un cáncer de mama sea HER2 positivo.", "Indicar quién determina el estado HER2 y con qué tipo de pruebas."],
    limitations: [
      "Los fragmentos disponibles no reproducen los puntos de corte ni el algoritmo completo de ASCO-CAP para clasificar HER2: para eso hay que consultar la guía.",
      "Es una ficha introductoria: no describe indicaciones de tratamiento.",
      "Las fuentes son una revisión internacional, una guía española y material del distribuidor; la aplicabilidad en México requiere revisión.",
    ],
    evidence: [
      { chunkId: "c2ddc6f9-ea76-491f-b324-2fc3d2f7b2cd", quote: "Los cánceres de mama caracterizados por la sobreexpresión del receptor 2 del factor de crecimiento epidérmico humano (HER2)" },
      { chunkId: "521f8529-159e-414f-bb87-d68959e6ab7e", quote: "ISH, hibridación in situ; ER, receptor de estrógeno; HER2 +3, sobreexpresión de HER2" },
      { chunkId: "03851871-7a82-4865-9400-7aa10bf45be1", quote: "HER2 status should also be determined as per ASCO-CAP guidelines" },
      { chunkId: "62b910d8-75a6-4025-892c-581251738ca3", quote: "complements standard HER2 assessment by immunohistochemistry and in situ hybridization" },
      {
        chunkId: "c2ddc6f9-ea76-491f-b324-2fc3d2f7b2cd",
        quote: "La introducción de terapias anti-HER2, en particular el trastuzumab en combinación con quimioterapia, ha mejorado sustancialmente los resultados en la enfermedad en estadio temprano",
      },
    ],
  },
  {
    ...common,
    contentType: "product_information" as const,
    title: "Qué es HER2DX: una prueba genómico-clínica para el cáncer de mama HER2 positivo temprano",
    mainConcept:
      "HER2DX es una prueba genómico-clínica: combina la expresión de 27 genes del tumor con el tamaño tumoral y el estado ganglionar, y entrega tres resultados: riesgo de recaída, probabilidad de respuesta patológica completa (pCR) y expresión de ERBB2.",
    introExplanation:
      "La revisión de Tolaney describe HER2DX como una prueba desarrollada para apoyar decisiones individualizadas en el cáncer de mama HER2 positivo en estadios I a III. Se realiza sobre tejido tumoral fijado en formol e incluido en parafina (FFPE) de un carcinoma invasivo ya diagnosticado como HER2 positivo.",
    advancedExplanation:
      "La prueba mide 27 genes agrupados en cuatro firmas biológicas: inmunitaria (inmunoglobulinas), diferenciación luminal, proliferación y expresión del amplicón HER2. Con esa información y el estadio clínico genera tres resultados: una puntuación de riesgo pronóstico que refleja los resultados a largo plazo, una puntuación de pCR que estima la sensibilidad a la terapia neoadyuvante y una puntuación de ARN mensajero de ERBB2 que refleja los niveles de HER2. Según la revisión, se desarrolló porque, a diferencia del cáncer de mama con receptores hormonales positivos y HER2 negativo, faltaban herramientas biológicas comparables para estratificar el riesgo en la enfermedad HER2 positiva.",
    keyPoints: [
      "Tipo de prueba: genómico-clínica, sobre tejido tumoral FFPE.",
      "Usa 27 genes (cuatro firmas) más el tamaño tumoral y el estado ganglionar.",
      "Entrega tres resultados distintos: riesgo de recaída, probabilidad de pCR y expresión de ERBB2.",
      "Contexto en que se estudió: cáncer de mama HER2 positivo en estadio temprano (I a III).",
    ],
    learningObjectives: ["Explicar qué tipo de prueba es HER2DX y qué información utiliza.", "Nombrar sus tres resultados y el contexto clínico en que se estudió."],
    limitations: [
      "Según la revisión, HER2DX no está integrado en los algoritmos de ESMO, ASCO ni NCCN; la guía SEOM/GEICAM/SOLTI 2025 lo incluye como apoyo en determinadas situaciones, mientras continúa su validación prospectiva.",
      "Se presenta como una herramienta complementaria, junto con los factores clinicopatológicos establecidos.",
      "Describir la prueba no demuestra por sí solo que cambiar el tratamiento según sus resultados mejore los desenlaces.",
      "La disponibilidad y las condiciones de uso en México no surgen de estas fuentes.",
    ],
    evidence: [
      {
        chunkId: "eea787af-d676-4f78-bc91-f2c04db8e69e",
        quote: "HER2DX es una prueba genómico-clínica desarrollada para apoyar la toma de decisiones individualizadas en el cáncer de mama HER2-positivo en estadios I-III",
      },
      { chunkId: "3ea045da-4e45-46a7-9611-c10665c3d3ac", quote: "Basándose en la expresión de 27 genes y en la incorporación del estadio clínico, HER2DX proporciona tres resultados clínicamente relevantes" },
      { chunkId: "a495af12-c2ce-418b-84f8-8fda264cd62d", quote: "It measures the expression of 27 genes grouped into four biological signatures" },
      { chunkId: "af3632a0-37a5-45e5-83a5-51ef24962d3a", quote: "The HER2DX assay procedure utilizes formalin-fixed paraffin-embedded (FFPE) tissue samples" },
      {
        chunkId: "849f40df-51b2-4747-b2cc-dac6062833f9",
        quote: "históricamente han faltado herramientas biológicas comparables para la estratificación individualizada del riesgo y la personalización del tratamiento en el cáncer de mama HER2 positivo",
      },
      { chunkId: "e58c2510-5581-4c0a-812a-cc3476f8fc47", quote: "Aunque HER2DX no está integrado actualmente en los algoritmos terapéuticos de la Sociedad Europea de Oncología Médica (ESMO)" },
      {
        chunkId: "e58c2510-5581-4c0a-812a-cc3476f8fc47",
        quote: "HER2DX puede considerarse una herramienta biológica complementaria de apoyo a la toma de decisiones, junto con los factores clinicopatológicos establecidos",
      },
    ],
  },
  {
    ...common,
    contentType: "scientific_evidence" as const,
    title: "Estado HER2 y HER2DX: qué pregunta responde cada uno",
    mainConcept:
      "El estado HER2 responde si el tumor es HER2 positivo, y lo determina la patología según las guías. HER2DX se realiza en tumores ya diagnosticados como HER2 positivos y aporta información adicional: riesgo de recaída, probabilidad de pCR y expresión de ERBB2.",
    introExplanation:
      "Son dos preguntas distintas. La primera, «¿el tumor es HER2 positivo?», se responde con la evaluación patológica estándar (inmunohistoquímica e hibridación in situ) según las guías. La segunda, «en un cáncer HER2 positivo temprano, ¿qué información biológica adicional hay sobre el riesgo y la respuesta esperada?», es la que aborda HER2DX.",
    advancedExplanation:
      "La puntuación ERBB2 de HER2DX mide el ARN mensajero de ERBB2, el gen de HER2, y según la revisión complementa la evaluación estándar de HER2 por IHC e ISH. El reporte de HER2DX aclara que ese resultado no puede usarse como reemplazo del estado HER2 clínico según las guías. Por eso no se debe presentar HER2DX como una forma de decidir si un tumor es HER2 positivo.",
    keyPoints: [
      "Estado HER2: ¿el tumor es HER2 positivo? Lo responde la patología (IHC/ISH) según las guías.",
      "HER2DX: en un tumor HER2 positivo temprano ya diagnosticado, aporta riesgo de recaída, probabilidad de pCR y expresión de ERBB2.",
      "La puntuación ERBB2 complementa, pero no reemplaza, el estado HER2 clínico.",
    ],
    learningObjectives: ["Explicar qué pregunta responde el estado HER2 y cuál responde HER2DX.", "Evitar presentar HER2DX como sustituto de la determinación del estado HER2."],
    limitations: [
      "Según la revisión, los datos sobre la relación entre la expresión de ERBB2 de HER2DX y el número de copias de HER2 son limitados.",
      "Que HER2DX aporte información adicional no establece por sí solo una indicación de tratamiento.",
      "Esta ficha no establece cómo actuar ante resultados discordantes: corresponde al equipo tratante.",
    ],
    evidence: [
      { chunkId: "62b910d8-75a6-4025-892c-581251738ca3", quote: "complements standard HER2 assessment by immunohistochemistry and in situ hybridization" },
      { chunkId: "2f851128-7ec9-438c-86e6-f1388fd84879", quote: "This result cannot be used as a replacement for clinical HER2 status according to guidelines." },
      { chunkId: "af3632a0-37a5-45e5-83a5-51ef24962d3a", quote: "tissue samples, each previously diagnosed with viable invasive HER2-positive breast" },
      { chunkId: "a72e04b3-f0f5-44e5-9f3a-dd65e33f8267", quote: "To date, limited data are available regarding the relationship between HER2DX ERBB2 expression and HER2 copy number." },
      { chunkId: "03851871-7a82-4865-9400-7aa10bf45be1", quote: "HER2 status should also be determined as per ASCO-CAP guidelines" },
    ],
  },
];

const created: Record<string, string> = {};
for (const p of proposals) {
  const reuse = await existing(p.title);
  if (reuse) {
    created[p.title] = reuse;
    console.log(`= ya existía: ${p.title} (${reuse})`);
    continue;
  }
  const r = await proposeCardFromSources(actor, { ...p, changeSummary: `${MARKER} Propuesta introductoria redactada solo a partir de documentos de la biblioteca; pendiente de revisión científica.` });
  created[p.title] = r.cardId;
  console.log(`+ propuesta pendiente de revisión: ${p.title} (${r.cardId})`);
}
const [her2, her2dx, question] = proposals.map((p) => created[p.title]!);

const [program] = await db
  .select()
  .from(learningPrograms)
  .where(and(eq(learningPrograms.organizationId, actor.organizationId), eq(learningPrograms.productId, scope.productId), eq(learningPrograms.marketId, scope.marketId), sql`${learningPrograms.publishedVersionId} is not null`))
  .orderBy(desc(learningPrograms.updatedAt))
  .limit(1);
if (!program) throw new Error("Programa publicado no encontrado");

const [prior] = await db
  .select({ id: curriculumProposals.id })
  .from(curriculumProposals)
  .where(and(eq(curriculumProposals.programId, program.id), eq(curriculumProposals.status, "draft"), sql`${curriculumProposals.proposal}->>'sequenceNotes' like ${MARKER + "%"}`))
  .limit(1);
if (prior) {
  console.log(`= propuesta curricular ya existente: ${prior.id}`);
} else {
  const r = await proposePhaseRestructure(actor, {
    programId: program.id,
    phaseOrder: 0,
    objectives: [
      {
        code: "F0-01",
        title: "Qué es HER2 positivo y qué es HER2DX",
        description:
          "Definir HER2 y qué significa que un cáncer de mama sea HER2 positivo; explicar qué es HER2DX, qué información usa, qué resultados entrega y en qué contexto se estudió; distinguir la pregunta que responde el estado HER2 de la que responde HER2DX.",
        competencyKey: "",
        difficulty: "basic",
        cardIds: [her2, her2dx, await card("bc6d0aeb"), question, await card("4ff9a669")],
      },
      {
        code: "F0-02",
        title: "Cómo interpretar los biomarcadores y sus límites",
        description:
          "Reconocer por qué los casos HER2 positivos pueden diferir (heterogeneidad) e interpretar los biomarcadores del informe patológico (receptores hormonales, HER2, Ki67, TILs) sin ir más allá de lo que respaldan.",
        competencyKey: "",
        difficulty: "basic",
        prerequisiteCodes: ["F0-01"],
        cardIds: [await card("d2abfdbe"), await card("523a6baa"), await card("5461cf81"), await card("b8755536"), await card("a7883920")],
      },
    ],
    gaps: [
      "HER2 positivo: no había una ficha aprobada que lo definiera para principiantes; se propone «Qué es HER2 y qué significa «HER2 positivo»» (pendiente de revisión) con fuentes Tolaney 2026 (es), distribuidor 2026 (es-419), guía española 2023 y Tolaney p. 5.",
      "Qué es HER2DX: hay fichas aprobadas parciales (bc6d0aeb, 91176238) pero ninguna explica a un principiante tipo de prueba, contexto estudiado y resultados juntos; se propone una ficha introductoria (pendiente de revisión).",
      "Relación estado HER2 ↔ HER2DX: hay fichas aprobadas sobre ERBB2 que no reemplaza el estado HER2 (4ff9a669, 609adaf7), pero ninguna formula qué pregunta responde cada uno; se propone una ficha (pendiente de revisión).",
      "Falta fuente: los documentos no reproducen los puntos de corte de ASCO-CAP (IHC 0–3+, ISH) para clasificar HER2; queda declarado como límite, no se completa con conocimiento externo.",
      "Falta fuente: no hay datos de frecuencia del cáncer de mama HER2 positivo en México.",
      "Falta fuente científica: disponibilidad, circuito y condiciones de uso de HER2DX en México (el circuito operativo descrito proviene de presentaciones de Chile y Uruguay).",
      "Mientras las tres fichas nuevas estén en revisión, publicar esta propuesta vincularía en F0-01 solo las aprobadas (bc6d0aeb y 4ff9a669): conviene revisarlas antes de publicar.",
    ],
    sequenceNotes: `${MARKER} Primero las definiciones (HER2 positivo, HER2DX y qué pregunta responde cada uno); recién después la heterogeneidad y la interpretación de biomarcadores. La guía española sobre ER, PgR y HER2 queda como profundización en el bloque 02. La versión publicada sigue vigente hasta que se revise y publique esta propuesta.`,
  });
  console.log(`+ propuesta curricular en borrador: ${r.proposalId} (${r.objectives} objetivos)`);
}
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
