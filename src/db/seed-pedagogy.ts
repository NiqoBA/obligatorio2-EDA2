/**
 * Seeds competencies, a draft→published learning program (6 template phases),
 * and a published diagnostic blueprint with conceptual foundation items.
 * Does NOT invent HER2DX clinical claims, prices, or promotional messages.
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import {
  assessmentBlueprintVersions,
  assessmentBlueprints,
  assessmentItems,
  competencies,
  learningObjectives,
  learningPhases,
  learningProgramVersions,
  learningPrograms,
} from "@/db/schema";

const COMPETENCIES = [
  { key: "oncologia", label: "Oncología básica", kind: "scientific" as const },
  { key: "biomarcadores", label: "Biomarcadores", kind: "scientific" as const },
  { key: "genomica", label: "Pruebas genómicas", kind: "scientific" as const },
  { key: "evidencia", label: "Lectura de evidencia", kind: "scientific" as const },
  { key: "comunicacion", label: "Comunicación", kind: "commercial" as const },
  { key: "objeciones", label: "Manejo de objeciones", kind: "commercial" as const },
  { key: "indagacion", label: "Indagación de necesidades", kind: "commercial" as const },
  { key: "cierre", label: "Cierre y próximos pasos", kind: "commercial" as const },
];

const PHASES = [
  { order: 0, code: "fase-0", title: "Conociendo HER2DX", description: "Fundamentos del producto y conceptos previos (plantilla)." },
  { order: 1, code: "fase-1", title: "Fundamentos clínicos y evidencia", description: "Plantilla: se completa con fichas aprobadas." },
  { order: 2, code: "fase-2", title: "Contexto clínico y pacientes candidatos", description: "Plantilla: casos ficticios; requiere fichas aprobadas." },
  { order: 3, code: "fase-3", title: "Comunicación del valor", description: "Plantilla: requiere claims comerciales aprobados." },
  { order: 4, code: "fase-4", title: "Manejo de objeciones", description: "Plantilla." },
  { order: 5, code: "fase-5", title: "Preparación de visitas", description: "Plantilla." },
];

/** Conceptual foundation items — not product efficacy claims. */
const DIAGNOSTIC_ITEMS: {
  competencyKey: string;
  kind: "multiple_choice" | "clinical_case";
  prompt: string;
  options: { id: string; label: string }[];
  correct: string[];
}[] = [
  {
    competencyKey: "oncologia",
    kind: "multiple_choice",
    prompt: "¿Qué describe mejor a HER2 en el contexto del cáncer de mama?",
    options: [
      { id: "a", label: "Un virus asociado al cáncer de mama" },
      { id: "b", label: "Una proteína receptora en la superficie celular que puede estar sobreexpresada" },
      { id: "c", label: "Un tipo de quimioterapia" },
      { id: "d", label: "Una hormona producida por el ovario" },
    ],
    correct: ["b"],
  },
  {
    competencyKey: "oncologia",
    kind: "multiple_choice",
    prompt: "¿Con qué técnicas se determina habitualmente el estado HER2 de un tumor?",
    options: [
      { id: "a", label: "Radiografía y ecografía" },
      { id: "b", label: "Inmunohistoquímica (IHC) e hibridación in situ (ISH)" },
      { id: "c", label: "Hemograma completo" },
      { id: "d", label: "Prueba de esfuerzo" },
    ],
    correct: ["b"],
  },
  {
    competencyKey: "biomarcadores",
    kind: "clinical_case",
    prompt: "Un biomarcador ayuda a estimar la probabilidad de respuesta a un tratamiento específico. ¿Cómo se clasifica?",
    options: [
      { id: "a", label: "Pronóstico" },
      { id: "b", label: "Predictivo" },
      { id: "c", label: "De tamizaje" },
      { id: "d", label: "Ninguno de los anteriores" },
    ],
    correct: ["b"],
  },
  {
    competencyKey: "genomica",
    kind: "multiple_choice",
    prompt: "¿Qué analiza típicamente una prueba de perfil de expresión génica?",
    options: [
      { id: "a", label: "La actividad (expresión) de un conjunto de genes del tumor" },
      { id: "b", label: "La presión arterial" },
      { id: "c", label: "Solo el tamaño del tumor" },
      { id: "d", label: "Los antecedentes familiares" },
    ],
    correct: ["a"],
  },
  {
    competencyKey: "evidencia",
    kind: "clinical_case",
    prompt: "Un médico te pregunta por un dato de eficacia que no conoces. ¿Cuál es la respuesta más adecuada?",
    options: [
      { id: "a", label: "Dar una cifra aproximada para no perder la visita" },
      { id: "b", label: "Decir que la prueba funciona en todos los casos" },
      { id: "c", label: "Reconocer que no lo sabes y comprometerte a enviar la fuente aprobada" },
      { id: "d", label: "Cambiar de tema" },
    ],
    correct: ["c"],
  },
];

export async function seedPedagogy(
  db: Db,
  ctx: { organizationId: string; productId: string; marketId: string; actorId: string | null },
): Promise<void> {
  // Competencies
  const compIds: Record<string, string> = {};
  for (const c of COMPETENCIES) {
    const [existing] = await db
      .select()
      .from(competencies)
      .where(and(eq(competencies.organizationId, ctx.organizationId), eq(competencies.key, c.key)))
      .limit(1);
    if (existing) {
      compIds[c.key] = existing.id;
    } else {
      const [row] = await db
        .insert(competencies)
        .values({ organizationId: ctx.organizationId, ...c })
        .returning();
      compIds[c.key] = row!.id;
    }
  }

  // Program
  let [prog] = await db
    .select()
    .from(learningPrograms)
    .where(and(eq(learningPrograms.organizationId, ctx.organizationId), eq(learningPrograms.slug, "her2dx-mx")))
    .limit(1);
  if (!prog) {
    [prog] = await db
      .insert(learningPrograms)
      .values({
        organizationId: ctx.organizationId,
        productId: ctx.productId,
        marketId: ctx.marketId,
        locale: "es-MX",
        slug: "her2dx-mx",
        title: "Capacitación HER2DX · México",
        description: "Programa plantilla. Los objetivos de fases 1–5 requieren fichas aprobadas.",
        status: "draft",
        createdById: ctx.actorId,
      })
      .returning();
  }

  let [ver] = await db
    .select()
    .from(learningProgramVersions)
    .where(eq(learningProgramVersions.programId, prog!.id))
    .limit(1);
  if (!ver) {
    [ver] = await db
      .insert(learningProgramVersions)
      .values({
        programId: prog!.id,
        versionNumber: 1,
        status: "published",
        publishedAt: new Date(),
        publishedById: ctx.actorId,
        createdById: ctx.actorId,
        changelog: "Versión inicial plantilla (Fase 0 con objetivos conceptuales).",
      })
      .returning();
    await db
      .update(learningPrograms)
      .set({ status: "published", publishedVersionId: ver!.id, updatedAt: new Date() })
      .where(eq(learningPrograms.id, prog!.id));

    for (const ph of PHASES) {
      const [phase] = await db
        .insert(learningPhases)
        .values({
          programVersionId: ver!.id,
          orderIndex: ph.order,
          code: ph.code,
          title: ph.title,
          description: ph.description,
          isTemplate: true,
        })
        .returning();
      // Phase 0 starter objectives (conceptual; contentBacked false until cards linked)
      if (ph.order === 0) {
        const starters = [
          { code: "0.1", title: "HER2: concepto y detección", competencyKey: "oncologia" },
          { code: "0.2", title: "Biomarcadores pronósticos y predictivos", competencyKey: "biomarcadores" },
          { code: "0.3", title: "Pruebas genómicas (conceptos)", competencyKey: "genomica" },
        ];
        for (let i = 0; i < starters.length; i++) {
          const s = starters[i]!;
          await db.insert(learningObjectives).values({
            phaseId: phase!.id,
            orderIndex: i,
            code: s.code,
            title: s.title,
            description: "Objetivo conceptual de Fase 0. Completar con fichas aprobadas cuando existan.",
            competencyId: compIds[s.competencyKey]!,
            difficulty: "basic",
            contentBacked: false,
          });
        }
      }
    }
  }

  // Diagnostic blueprint
  let [bp] = await db
    .select()
    .from(assessmentBlueprints)
    .where(and(eq(assessmentBlueprints.organizationId, ctx.organizationId), eq(assessmentBlueprints.slug, "diagnostic-her2dx-mx")))
    .limit(1);
  if (!bp) {
    [bp] = await db
      .insert(assessmentBlueprints)
      .values({
        organizationId: ctx.organizationId,
        productId: ctx.productId,
        marketId: ctx.marketId,
        locale: "es-MX",
        slug: "diagnostic-her2dx-mx",
        title: "Diagnóstico inicial HER2DX · México",
        description: "Ítems conceptuales de fundamentos. No incluyen claims de producto ni cifras clínicas inventadas.",
        kind: "diagnostic",
        status: "draft",
        createdById: ctx.actorId,
      })
      .returning();
  }

  let [bpv] = await db
    .select()
    .from(assessmentBlueprintVersions)
    .where(eq(assessmentBlueprintVersions.blueprintId, bp!.id))
    .limit(1);
  if (!bpv) {
    [bpv] = await db
      .insert(assessmentBlueprintVersions)
      .values({
        blueprintId: bp!.id,
        versionNumber: 1,
        status: "published",
        publishedAt: new Date(),
        publishedById: ctx.actorId,
        createdById: ctx.actorId,
      })
      .returning();
    await db
      .update(assessmentBlueprints)
      .set({ status: "published", publishedVersionId: bpv!.id, updatedAt: new Date() })
      .where(eq(assessmentBlueprints.id, bp!.id));

    for (let i = 0; i < DIAGNOSTIC_ITEMS.length; i++) {
      const it = DIAGNOSTIC_ITEMS[i]!;
      await db.insert(assessmentItems).values({
        blueprintVersionId: bpv!.id,
        orderIndex: i,
        competencyId: compIds[it.competencyKey]!,
        kind: it.kind,
        prompt: it.prompt,
        options: it.options,
        scoring: { correctOptionIds: it.correct },
      });
    }
  }

  console.log("· Pedagogía: competencias, programa plantilla y diagnóstico publicados");
}
