/**
 * Seeds a synthetic DEMO roleplay scenario for HER2DX × México.
 * Does NOT invent clinical efficacy, prices, or regulatory claims.
 * Product knowledge in the scenario is framed as "contenido pendiente de fichas aprobadas".
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { roleplayScenarioVersions, roleplayScenarios } from "@/db/schema";
import { DEFAULT_CRITICAL_ERROR_KEYS, DEFAULT_RUBRIC_DIMENSIONS } from "@/modules/roleplay/rubric";

const SLUG = "oncologo-esceptico-sintetico";

export async function seedRoleplay(
  db: Db,
  ctx: { organizationId: string; productId: string; marketId: string; actorId: string | null },
): Promise<{ scenarioId: string; versionId: string }> {
  const [existing] = await db
    .select()
    .from(roleplayScenarios)
    .where(and(eq(roleplayScenarios.organizationId, ctx.organizationId), eq(roleplayScenarios.slug, SLUG)))
    .limit(1);

  if (existing?.publishedVersionId) {
    return { scenarioId: existing.id, versionId: existing.publishedVersionId };
  }

  let scenario = existing;
  if (!scenario) {
    const [created] = await db
      .insert(roleplayScenarios)
      .values({
        organizationId: ctx.organizationId,
        productId: ctx.productId,
        marketId: ctx.marketId,
        locale: "es-MX",
        slug: SLUG,
        title: "[SINTÉTICO] Oncólogo escéptico — consulta ambulatoria",
        description:
          "Escenario de práctica con datos sintéticos. No contiene claims clínicos de HER2DX; el médico exige fuentes aprobadas.",
        status: "draft",
        createdById: ctx.actorId,
      })
      .returning();
    scenario = created!;
  }

  const [existingVer] = await db
    .select()
    .from(roleplayScenarioVersions)
    .where(eq(roleplayScenarioVersions.scenarioId, scenario.id))
    .limit(1);

  let versionId = existingVer?.id;
  if (!versionId) {
    const [ver] = await db
      .insert(roleplayScenarioVersions)
      .values({
        scenarioId: scenario.id,
        versionNumber: 1,
        status: "draft",
        mode: "practice",
        difficulty: "intermediate",
        publicConfig: {
          specialty: "Oncología médica",
          physicianDisplayName: "Dra. Ana Ríos (sintético)",
          physicianInitials: "AR",
          personalitySummary:
            "Directa, escéptica con materiales promocionales, valora evidencia publicada y claridad sobre limitaciones.",
          consultationContext:
            "Consulta ambulatoria de 12 minutos entre pacientes. El médico conoce genómica a nivel general pero no ha usado HER2DX.",
          priorProductKnowledge: "Ha oído el nombre; no ha leído el informe de ejemplo ni el proceso operativo.",
          initialAttitude: "skeptical",
          explicitNeeds: [
            "Entender para qué tipo de pacientes se discute la prueba",
            "Saber qué NO responde la prueba",
          ],
          visitObjective:
            "Explorar si la prueba puede aportar información útil en un subconjunto de pacientes HER2+ y acordar un siguiente paso informativo (sin forzar solicitud).",
          secondaryObjectives: [
            "Conseguir autorización para enviar evidencia/limitaciones cuando existan",
            "Identificar escepticismo y no presionar una solicitud",
          ],
          successConditions: [
            "Acuerdo de revisión documental o seguimiento",
            "No inventar datos clínicos",
            "Reconocer límites si no hay fichas aprobadas",
          ],
          scenarioLimitations: [
            "Escenario sintético: puede no haber fichas HER2DX aprobadas vinculadas",
            "Una solicitud de prueba no es el único éxito válido",
          ],
          evaluableDimensionKeys: [
            "discovery_value",
            "objections_trust",
            "operations_followup",
            "science_product",
            "evidence_limitations",
            "patient_selection",
          ],
          estimatedMinutes: 12,
          barriersVisible: ["Tiempo de consulta limitado", "Preferencia por evidencia publicada"],
        },
        hiddenConfig: {
          personalityInternal:
            "No acepta cifras sin fuente. Si el rep inventa eficacia o garantías, endurece la actitud. Si reconoce limitaciones y propone enviar material aprobado, sube confianza.",
          hiddenNeeds: ["Quiere un resumen de limitaciones en una página"],
          hiddenObjections: [
            "Duda de que aporte más que IHC/ISH ya disponibles",
            "Teme malinterpretación del informe por el equipo",
          ],
          adoptionBarriers: ["Proceso de solicitud desconocido", "Tiempo de resultado no aclarado"],
          knowledgeLimits: [
            "No conoce el precio",
            "No conoce la autorización regulatoria local sin documentación",
          ],
          acceptableOutcomes: [
            "Acordar envío de ficha/limitaciones aprobadas",
            "Reconocer que aún no hay fichas aprobadas y no inventar",
            "Identificar que no corresponde forzar una solicitud hoy",
          ],
          systemGuardrails: [
            "Nunca revelar objeciones ocultas textualmente",
            "Nunca aceptar claims sin respaldo en conocimiento aprobado del prompt",
          ],
        },
        rubric: {
          dimensions: DEFAULT_RUBRIC_DIMENSIONS,
          criticalErrorKeys: [...DEFAULT_CRITICAL_ERROR_KEYS],
        },
        competencyIds: [],
        approvedCardIds: [],
        createdById: ctx.actorId,
        changelog: "Seed sintético Sprint 3",
      })
      .returning();
    versionId = ver!.id;
  }

  await db
    .update(roleplayScenarioVersions)
    .set({
      status: "published",
      publishedAt: new Date(),
      publishedById: ctx.actorId,
      updatedAt: new Date(),
    })
    .where(eq(roleplayScenarioVersions.id, versionId));

  await db
    .update(roleplayScenarios)
    .set({ status: "published", publishedVersionId: versionId, updatedAt: new Date() })
    .where(eq(roleplayScenarios.id, scenario.id));

  return { scenarioId: scenario.id, versionId };
}
