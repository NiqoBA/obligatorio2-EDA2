import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  assessmentBlueprintVersions,
  assessmentBlueprints,
  assessmentItems,
  commercialClaims,
  competencies,
  curriculumProposals,
  knowledgeCardVersions,
  knowledgeCards,
  knowledgeCategories,
  learningPhases,
  markets,
  organizations,
  productCategories,
  productMarkets,
  products,
  roleplayScenarios,
  userMarketAssignments,
  users,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import type { Actor } from "@/modules/auth/permissions";
import { clearScopeCache } from "@/modules/catalog/service";
import { publishCurriculumProposal } from "@/modules/learning/program-service";
import { DEFAULT_CRITICAL_ERROR_KEYS, DEFAULT_RUBRIC_DIMENSIONS } from "@/modules/roleplay/rubric";
import { createScenario, publishScenarioVersion } from "@/modules/roleplay/scenario-service";
import { updateScenarioVoiceConfig } from "@/modules/roleplay/voice-service";
import { type AuthAdminGateway, getAuthAdmin } from "@/modules/users/auth-admin";
import { generateTemporaryPassword } from "@/modules/users/service";

/**
 * V.Academy commercial demo: ONE isolated organization (its own organization id; every query of the
 * app filters by organization, so nothing of SouthGenetics is reachable from it) with a fictitious
 * product and sample content, plus ONE demo account (manager: both Representante and Gerente views
 * inside the demo organization) branded V.Academy by a server-side account setting.
 *
 * Idempotent: running it again reuses what exists. AI is never called here (card indexing for the
 * Coach and search is a separate, explicitly authorized step).
 */

export const DEMO_ORG_SLUG = "vacademy-demo";
export const DEMO_ORG_NAME = "V.Academy";
export const DEMO_PRODUCT_SLUG = "orvexa-demo";
export const DEMO_PRODUCT_NAME = "Orvexa";

const FICTITIOUS = "Producto ficticio para demostraciones comerciales de V.Academy. No es un producto real ni existen datos clínicos reales.";

type Db = ReturnType<typeof getDb>;

async function one<T>(rows: Promise<T[]>): Promise<T | undefined> {
  return (await rows)[0];
}

/** Organization, market, product and catalogs of the demo (no account, no content). */
export async function ensureDemoOrganization(db: Db = getDb()) {
  let org = await one(db.select().from(organizations).where(eq(organizations.slug, DEMO_ORG_SLUG)).limit(1));
  org ??= (await db.insert(organizations).values({ name: DEMO_ORG_NAME, slug: DEMO_ORG_SLUG }).returning())[0]!;

  let market = await one(db.select().from(markets).where(and(eq(markets.organizationId, org.id), eq(markets.code, "MX"))).limit(1));
  market ??= (await db.insert(markets).values({ organizationId: org.id, code: "MX", name: "México", locale: "es-MX" }).returning())[0]!;

  let category = await one(
    db.select().from(productCategories).where(and(eq(productCategories.organizationId, org.id), eq(productCategories.slug, "diagnostico-demo"))).limit(1),
  );
  category ??= (
    await db
      .insert(productCategories)
      .values({ organizationId: org.id, slug: "diagnostico-demo", name: "Pruebas diagnósticas (ficticias)" })
      .returning()
  )[0]!;

  let product = await one(db.select().from(products).where(and(eq(products.organizationId, org.id), eq(products.slug, DEMO_PRODUCT_SLUG))).limit(1));
  product ??= (
    await db
      .insert(products)
      .values({ organizationId: org.id, categoryId: category.id, slug: DEMO_PRODUCT_SLUG, name: DEMO_PRODUCT_NAME, internalDescription: FICTITIOUS })
      .returning()
  )[0]!;
  await db.insert(productMarkets).values({ productId: product.id, marketId: market.id, isAvailable: true }).onConflictDoNothing();

  const cats = [
    { slug: "fundamentos", name: "Fundamentos" },
    { slug: "uso-e-interpretacion", name: "Uso e interpretación" },
    { slug: "proceso-operativo", name: "Proceso operativo" },
    { slug: "mensajes-comerciales", name: "Mensajes comerciales" },
  ];
  for (const c of cats) {
    const exists = await one(
      db.select({ id: knowledgeCategories.id }).from(knowledgeCategories).where(and(eq(knowledgeCategories.organizationId, org.id), eq(knowledgeCategories.slug, c.slug))).limit(1),
    );
    if (!exists) await db.insert(knowledgeCategories).values({ organizationId: org.id, ...c });
  }

  const comps = [
    { key: "producto", label: "Conocimiento del producto", kind: "scientific" as const },
    { key: "evidencia", label: "Lectura de evidencia", kind: "scientific" as const },
    { key: "proceso", label: "Proceso operativo", kind: "scientific" as const },
    { key: "comunicacion", label: "Comunicación", kind: "commercial" as const },
    { key: "objeciones", label: "Manejo de objeciones", kind: "commercial" as const },
    { key: "cierre", label: "Cierre y próximos pasos", kind: "commercial" as const },
  ];
  for (const c of comps) {
    const exists = await one(
      db.select({ id: competencies.id }).from(competencies).where(and(eq(competencies.organizationId, org.id), eq(competencies.key, c.key))).limit(1),
    );
    if (!exists) await db.insert(competencies).values({ organizationId: org.id, ...c });
  }
  clearScopeCache();
  return { org, market, product };
}

export interface DemoAccountResult {
  userId: string;
  authUserId: string;
  created: boolean;
  /** Only when the account was created now: temporary password (must be changed at first login). */
  temporaryPassword: string | null;
}

/**
 * The single demo account: Supabase Auth user created through the app's admin gateway (never by
 * writing auth.users), profile in the demo organization as manager (Gerente + Representante views),
 * branded V.Academy, temporary password that must be changed at first login.
 */
export async function ensureDemoAccount(
  email: string,
  opts: { name?: string; authAdmin?: AuthAdminGateway; db?: Db } = {},
): Promise<DemoAccountResult> {
  const db = opts.db ?? getDb();
  const normalized = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)) throw new DomainError("VALIDATION", "Correo inválido");
  const { org, market } = await ensureDemoOrganization(db);
  const auth = opts.authAdmin ?? getAuthAdmin();

  const existingProfile = await one(db.select().from(users).where(sql`lower(${users.email}) = ${normalized}`).limit(1));
  if (existingProfile && existingProfile.organizationId !== org.id) {
    // Never turn a real SouthGenetics account into the demo one.
    throw new DomainError("CONFLICT", "Ese correo ya pertenece a una cuenta de otra organización. Usá un correo exclusivo para la demo.");
  }
  if (existingProfile) {
    await db.update(users).set({ role: "manager", uiBrand: "vacademy", isActive: true }).where(eq(users.id, existingProfile.id));
    await db.insert(userMarketAssignments).values({ userId: existingProfile.id, marketId: market.id }).onConflictDoNothing();
    return { userId: existingProfile.id, authUserId: existingProfile.authUserId, created: false, temporaryPassword: null };
  }

  if (await auth.findUserByEmail(normalized)) {
    throw new DomainError("CONFLICT", "Ese correo ya tiene una cuenta de acceso. Usá un correo exclusivo para la demo.");
  }
  const temporaryPassword = generateTemporaryPassword();
  const { id: authUserId } = await auth.createUser(normalized, temporaryPassword);
  try {
    const user = await db.transaction(async (tx) => {
      const [u] = await tx
        .insert(users)
        .values({
          authUserId,
          organizationId: org.id,
          email: normalized,
          name: opts.name ?? "Demo V.Academy",
          role: "manager",
          mustChangePassword: true,
          uiBrand: "vacademy",
        })
        .returning();
      await tx.insert(userMarketAssignments).values({ userId: u!.id, marketId: market.id });
      await recordAudit(tx, {
        organizationId: org.id,
        actorId: null,
        action: "user.created",
        entityType: "user",
        entityId: u!.id,
        marketId: market.id,
        metadata: { role: "manager", purpose: "vacademy_demo", brand: "vacademy" },
        ipAddress: "script:setup-vacademy-demo",
      });
      return u!;
    });
    return { userId: user.id, authUserId, created: true, temporaryPassword };
  } catch (e) {
    await auth.deleteUser(authUserId).catch(() => undefined);
    throw e;
  }
}

/* ── Sample content (fictitious) ─────────────────────────────────────────── */

const CARDS = [
  {
    key: "que-es",
    category: "fundamentos",
    contentType: "product_information" as const,
    usage: "scientific_educational" as const,
    title: "Qué es Orvexa",
    mainConcept: "Orvexa es una prueba diagnóstica ficticia que analiza un panel de biomarcadores en sangre para estimar el riesgo de progresión de una enfermedad metabólica crónica.",
    intro:
      "Orvexa (producto ficticio de demostración) combina cinco biomarcadores sanguíneos en un puntaje de 0 a 100. El médico lo usa como información complementaria a la evaluación clínica; no reemplaza el diagnóstico ni define el tratamiento por sí solo.",
    keyPoints: ["Muestra de sangre periférica", "Puntaje de 0 a 100 con tres rangos de riesgo", "Complementa la evaluación clínica; no la reemplaza"],
    limitations: ["No diagnostica la enfermedad", "No está pensado para pacientes pediátricos"],
  },
  {
    key: "para-quien",
    category: "uso-e-interpretacion",
    contentType: "product_information" as const,
    usage: "scientific_educational" as const,
    title: "Para qué pacientes se considera",
    mainConcept: "Se considera en adultos con diagnóstico confirmado cuando el médico necesita información adicional para planificar la frecuencia del seguimiento.",
    intro:
      "El perfil típico es un adulto con diagnóstico ya confirmado y evolución incierta. La decisión de pedir la prueba es siempre del médico tratante.",
    keyPoints: ["Adultos con diagnóstico confirmado", "Evolución clínica incierta", "Decisión del médico tratante"],
    limitations: ["Sin datos en embarazo", "No usar como tamizaje en población general"],
  },
  {
    key: "informe",
    category: "uso-e-interpretacion",
    contentType: "product_information" as const,
    usage: "scientific_educational" as const,
    title: "Cómo se lee el informe",
    mainConcept: "El informe muestra el puntaje, el rango de riesgo (bajo, intermedio o alto) y una nota sobre las limitaciones de la prueba.",
    intro:
      "Puntaje 0–33: riesgo bajo; 34–66: intermedio; 67–100: alto. El rango orienta la conversación sobre el seguimiento, siempre junto con el resto de la información clínica.",
    keyPoints: ["Puntaje y rango de riesgo", "Nota de limitaciones en cada informe", "Se interpreta junto con la evaluación clínica"],
    limitations: ["Un puntaje bajo no descarta progresión"],
  },
  {
    key: "evidencia",
    category: "fundamentos",
    contentType: "scientific_evidence" as const,
    usage: "scientific_educational" as const,
    title: "Evidencia de ejemplo (estudio ficticio VALOR-1)",
    mainConcept: "En el estudio ficticio VALOR-1, con 1.200 pacientes, el puntaje alto se asoció con mayor progresión a dos años que el puntaje bajo.",
    intro:
      "VALOR-1 es un estudio inventado para la demo: observacional, retrospectivo, en tres centros. Muestra asociación, no causalidad, y no evaluó cambios de tratamiento guiados por el puntaje.",
    keyPoints: ["Estudio observacional retrospectivo (ficticio)", "Asociación entre puntaje alto y progresión", "No evaluó decisiones de tratamiento"],
    limitations: ["Diseño retrospectivo", "Población de tres centros", "Datos ficticios de demostración"],
  },
  {
    key: "muestra",
    category: "proceso-operativo",
    contentType: "sop" as const,
    usage: "internal_operational" as const,
    title: "Toma y envío de la muestra",
    mainConcept: "Se toma un tubo de sangre con EDTA, se refrigera entre 2 y 8 °C y se envía al laboratorio de referencia dentro de las 48 horas.",
    intro: "El representante coordina la logística con el consultorio; el informe llega al médico en un plazo de 7 días hábiles desde la recepción.",
    keyPoints: ["Tubo con EDTA", "Refrigerado entre 2 y 8 °C", "Envío dentro de 48 h; informe en 7 días hábiles"],
    limitations: ["Muestras hemolizadas se rechazan"],
  },
  {
    key: "objecion-costo",
    category: "mensajes-comerciales",
    contentType: "commercial_message" as const,
    usage: "internal_operational" as const,
    title: "Objeción: «ya tengo la información que necesito»",
    mainConcept: "Ante esta objeción, indagá qué decisión le cuesta hoy al médico y mostrá qué agrega el puntaje sin exagerar su alcance.",
    intro:
      "Preguntá por un caso reciente de evolución incierta, explicá qué información adicional da el informe y reconocé sus limitaciones. Proponé enviar material aprobado en lugar de forzar una solicitud.",
    keyPoints: ["Indagar antes de argumentar", "No exagerar el alcance", "Proponer un siguiente paso concreto"],
    limitations: ["No prometer resultados clínicos"],
  },
];

const DIAGNOSTIC_ITEMS = [
  {
    competency: "producto",
    prompt: "¿Qué es Orvexa?",
    options: [
      { id: "a", label: "Un tratamiento para una enfermedad metabólica" },
      { id: "b", label: "Una prueba que combina biomarcadores en un puntaje de riesgo" },
      { id: "c", label: "Un estudio de imágenes" },
      { id: "d", label: "Una vacuna" },
    ],
    correct: ["b"],
  },
  {
    competency: "producto",
    prompt: "Un puntaje de 70 en el informe corresponde a…",
    options: [
      { id: "a", label: "Riesgo bajo" },
      { id: "b", label: "Riesgo intermedio" },
      { id: "c", label: "Riesgo alto" },
      { id: "d", label: "Un resultado inválido" },
    ],
    correct: ["c"],
  },
  {
    competency: "evidencia",
    prompt: "El estudio VALOR-1 mostró…",
    options: [
      { id: "a", label: "Que el puntaje causa la progresión" },
      { id: "b", label: "Una asociación entre puntaje alto y mayor progresión" },
      { id: "c", label: "Que cambiar el tratamiento según el puntaje mejora la supervivencia" },
      { id: "d", label: "Que la prueba sirve para tamizaje poblacional" },
    ],
    correct: ["b"],
  },
  {
    competency: "proceso",
    prompt: "¿Cómo se envía la muestra?",
    options: [
      { id: "a", label: "Congelada a −20 °C" },
      { id: "b", label: "A temperatura ambiente durante una semana" },
      { id: "c", label: "Refrigerada entre 2 y 8 °C, dentro de las 48 horas" },
      { id: "d", label: "En formol" },
    ],
    correct: ["c"],
  },
  {
    competency: "objeciones",
    prompt: "La médica pregunta por un dato que no conocés. ¿Qué hacés?",
    options: [
      { id: "a", label: "Doy una cifra aproximada" },
      { id: "b", label: "Reconozco que no lo sé y me comprometo a enviar la fuente aprobada" },
      { id: "c", label: "Cambio de tema" },
      { id: "d", label: "Digo que la prueba funciona en todos los casos" },
    ],
    correct: ["b"],
  },
];

const PUBLIC_BASE = {
  specialty: "Endocrinología",
  priorProductKnowledge: "Escuchó el nombre en un congreso; no vio un informe.",
  explicitNeeds: ["Saber en qué pacientes tendría sentido", "Entender qué no responde la prueba"],
  estimatedMinutes: 10,
  barriersVisible: ["Poco tiempo entre pacientes"],
};
const HIDDEN_BASE = {
  hiddenNeeds: ["Un resumen de limitaciones en una página"],
  hiddenObjections: ["Duda de que agregue algo a su evaluación clínica", "Le preocupa el tiempo de respuesta del informe"],
  adoptionBarriers: ["No conoce el proceso de envío"],
  knowledgeLimits: ["No conoce el precio"],
  acceptableOutcomes: ["Acordar el envío de material aprobado", "Agendar una segunda visita"],
  systemGuardrails: ["Nunca revelar objeciones ocultas textualmente", "No aceptar datos sin respaldo en el conocimiento aprobado"],
};

/**
 * Sample content of the demo organization, authored by the demo account: approved cards, a
 * published program (from a curriculum proposal), a published diagnostic, two published
 * scenarios (voice practice + evaluated visit) and one approved commercial message. Skips what
 * already exists.
 */
export async function ensureDemoContent(userId: string, db: Db = getDb()) {
  const { org, market, product } = await ensureDemoOrganization(db);
  const [profile] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!profile || profile.organizationId !== org.id) throw new DomainError("FORBIDDEN", "La cuenta no es de la organización de demo");
  const actor = (await loadActorByAuthUserId(profile.authUserId)) as Actor;
  const scope = { organizationId: org.id, productId: product.id, marketId: market.id };
  const cats = new Map((await db.select().from(knowledgeCategories).where(eq(knowledgeCategories.organizationId, org.id))).map((c) => [c.slug, c.id]));
  const comps = new Map((await db.select().from(competencies).where(eq(competencies.organizationId, org.id))).map((c) => [c.key, c.id]));

  // Cards (approved, in force for a year). Reviewed by the demo account (sample data).
  const existingCards = await db
    .select({ id: knowledgeCards.id, title: knowledgeCardVersions.title })
    .from(knowledgeCards)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, knowledgeCards.publishedVersionId))
    .where(and(eq(knowledgeCards.organizationId, org.id), eq(knowledgeCards.productId, product.id)));
  const cardIds = new Map<string, string>();
  for (const c of CARDS) {
    const found = existingCards.find((e) => e.title === c.title);
    if (found) {
      cardIds.set(c.key, found.id);
      continue;
    }
    const id = await db.transaction(async (tx) => {
      const [card] = await tx.insert(knowledgeCards).values(scope).returning();
      const [v] = await tx
        .insert(knowledgeCardVersions)
        .values({
          cardId: card!.id,
          versionNumber: 1,
          status: "approved",
          origin: "manual",
          title: c.title,
          categoryId: cats.get(c.category) ?? null,
          mainConcept: c.mainConcept,
          introExplanation: c.intro,
          advancedExplanation: "",
          keyPoints: c.keyPoints,
          limitations: c.limitations,
          difficulty: "basic",
          contentType: c.contentType,
          usageClassification: c.usage,
          authorId: userId,
          reviewerId: userId,
          reviewedAt: new Date(),
          expiresAt: new Date(Date.now() + 365 * 86_400_000),
          changeSummary: "Contenido de ejemplo (ficticio) de la demo V.Academy.",
        })
        .returning();
      await tx.update(knowledgeCards).set({ currentVersionId: v!.id, publishedVersionId: v!.id }).where(eq(knowledgeCards.id, card!.id));
      return card!.id;
    });
    cardIds.set(c.key, id);
  }

  // Program: curriculum proposal → publication (creates the program of the product × market).
  const hasProgram = await one(
    db.select({ id: curriculumProposals.id }).from(curriculumProposals).where(and(eq(curriculumProposals.organizationId, org.id), eq(curriculumProposals.status, "accepted"))).limit(1),
  );
  if (!hasProgram) {
    const o = (phaseCode: string, code: string, title: string, competencyKey: string, cards: string[], prerequisiteCodes: string[] = []) => ({
      phaseCode,
      code,
      title,
      description: title,
      competencyKey,
      difficulty: "basic",
      prerequisiteCodes,
      cardIds: cards.map((k) => cardIds.get(k)!),
      suggestedExercises: [],
    });
    const [p] = await db
      .insert(curriculumProposals)
      .values({
        ...scope,
        status: "draft",
        proposal: {
          sequenceNotes: "Programa de ejemplo de la demo V.Academy (contenido ficticio).",
          gaps: [],
          objectives: [
            o("fase-0", "0.1", "Qué es Orvexa y para quién", "producto", ["que-es", "para-quien"]),
            o("fase-0", "0.2", "Leer el informe", "producto", ["informe"], ["0.1"]),
            o("fase-1", "1.1", "Evidencia y sus límites", "evidencia", ["evidencia"], ["0.1"]),
            o("fase-1", "1.2", "Proceso de la muestra", "proceso", ["muestra"]),
            o("fase-2", "2.1", "Conversación con el médico y objeciones", "objeciones", ["objecion-costo", "para-quien"], ["1.1"]),
          ],
        },
        createdById: userId,
      })
      .returning();
    const pub = await publishCurriculumProposal(actor, p!.id, { confirm: true, changelog: "Programa de ejemplo de la demo." });
    const titles: Record<number, string> = { 0: "Conociendo Orvexa", 1: "Evidencia y proceso", 2: "Visita al médico" };
    const phases = await db.select().from(learningPhases).where(eq(learningPhases.programVersionId, pub.versionId));
    for (const ph of phases) {
      if (titles[ph.orderIndex]) await db.update(learningPhases).set({ title: titles[ph.orderIndex]! }).where(eq(learningPhases.id, ph.id));
    }
  }

  // Diagnostic (published).
  let bp = await one(db.select().from(assessmentBlueprints).where(and(eq(assessmentBlueprints.organizationId, org.id), eq(assessmentBlueprints.slug, "diagnostico-orvexa"))).limit(1));
  if (!bp) {
    bp = (
      await db
        .insert(assessmentBlueprints)
        .values({
          ...scope,
          locale: market.locale,
          slug: "diagnostico-orvexa",
          title: "Diagnóstico inicial Orvexa",
          description: "Preguntas de ejemplo de la demo (contenido ficticio).",
          kind: "diagnostic",
          status: "draft",
          createdById: userId,
        })
        .returning()
    )[0]!;
    const [bpv] = await db
      .insert(assessmentBlueprintVersions)
      .values({ blueprintId: bp.id, versionNumber: 1, status: "published", publishedAt: new Date(), publishedById: userId, createdById: userId })
      .returning();
    for (const [i, it] of DIAGNOSTIC_ITEMS.entries()) {
      await db.insert(assessmentItems).values({
        blueprintVersionId: bpv!.id,
        orderIndex: i,
        competencyId: comps.get(it.competency)!,
        kind: "multiple_choice",
        prompt: it.prompt,
        options: it.options,
        scoring: { correctOptionIds: it.correct },
      });
    }
    await db.update(assessmentBlueprints).set({ status: "published", publishedVersionId: bpv!.id, updatedAt: new Date() }).where(eq(assessmentBlueprints.id, bp.id));
  }

  // Scenarios: voice practice + evaluated visit (official report for the manager).
  const approved = [...cardIds.values()];
  const scenarios = [
    {
      slug: "primera-visita-endocrinologa",
      mode: "practice" as const,
      voice: true,
      title: "Primera visita · endocrinóloga con poco tiempo",
      physician: "Dra. Laura Méndez",
      initials: "LM",
      attitude: "neutral" as const,
      objective: "Presentar Orvexa y acordar un siguiente paso concreto (material aprobado o segunda visita).",
    },
    {
      slug: "visita-evaluada-endocrinologo-esceptico",
      mode: "evaluated" as const,
      voice: false,
      title: "Visita evaluada · endocrinólogo escéptico",
      physician: "Dr. Tomás Arce",
      initials: "TA",
      attitude: "skeptical" as const,
      objective: "Responder dudas sobre la evidencia sin exagerar y acordar el envío de material aprobado.",
    },
  ];
  for (const sc of scenarios) {
    const exists = await one(db.select().from(roleplayScenarios).where(and(eq(roleplayScenarios.organizationId, org.id), eq(roleplayScenarios.slug, sc.slug))).limit(1));
    if (exists?.publishedVersionId) continue;
    const created = exists
      ? null
      : await createScenario(actor, {
          productId: product.id,
          marketId: market.id,
          slug: sc.slug,
          title: sc.title,
          description: "Escenario de ejemplo de la demo V.Academy (médico y producto ficticios).",
          mode: sc.mode,
          difficulty: "basic",
          publicConfig: {
            ...PUBLIC_BASE,
            physicianDisplayName: sc.physician,
            physicianInitials: sc.initials,
            personalitySummary: sc.attitude === "skeptical" ? "Exigente con la evidencia, directo." : "Cordial, ocupada, abierta a escuchar si la conversación es concreta.",
            consultationContext: "Consultorio privado, 10 minutos entre pacientes.",
            initialAttitude: sc.attitude,
            visitObjective: sc.objective,
          },
          hiddenConfig: { ...HIDDEN_BASE, personalityInternal: "Valora la honestidad sobre las limitaciones; si el representante exagera, se cierra." },
          approvedCardIds: approved,
        });
    const scenarioId = created?.scenario.id ?? exists!.id;
    const versionId = created?.version.id ?? (await db.execute(sql`select id from roleplay_scenario_versions where scenario_id = ${scenarioId} order by version_number desc limit 1`)).rows[0]!.id as string;
    await publishScenarioVersion(actor, scenarioId, versionId);
    if (sc.voice) await updateScenarioVoiceConfig(actor, scenarioId, { enabled: true, voice: "marin" });
  }

  // One approved commercial message (exact text the Coach may share).
  const claim = await one(db.select({ id: commercialClaims.id }).from(commercialClaims).where(and(eq(commercialClaims.organizationId, org.id), isNotNull(commercialClaims.approvedAt))).limit(1));
  if (!claim) {
    await db.insert(commercialClaims).values({
      ...scope,
      locale: market.locale,
      claimCode: "ORV-01",
      exactText: "Orvexa resume cinco biomarcadores en un puntaje de riesgo que complementa su evaluación clínica.",
      allowedContext: "Cuando el médico pregunta qué aporta la prueba.",
      mandatoryLimitations: "No reemplaza el diagnóstico ni define el tratamiento por sí solo.",
      sourceCardId: cardIds.get("que-es") ?? null,
      versionNumber: 1,
      status: "approved",
      approvedById: userId,
      approvedAt: new Date(),
      expiresAt: new Date(Date.now() + 365 * 86_400_000),
      createdById: userId,
    });
  }

  return { orgId: org.id, productId: product.id, marketId: market.id, cardIds: [...cardIds.values()] };
}

/** Sample representatives (profiles only, no login) so the manager views show a team. */
export async function ensureDemoTeam(db: Db = getDb()) {
  const { org, market } = await ensureDemoOrganization(db);
  const team = [
    { name: "Ana Ruiz (ejemplo)", email: "ana.ruiz@demo.vacademy.invalid" },
    { name: "Bruno Sosa (ejemplo)", email: "bruno.sosa@demo.vacademy.invalid" },
  ];
  for (const t of team) {
    const exists = await one(db.select({ id: users.id }).from(users).where(and(eq(users.organizationId, org.id), eq(users.email, t.email))).limit(1));
    if (exists) continue;
    // No Auth account behind it: the profile cannot sign in (sample data only).
    const [u] = await db.insert(users).values({ authUserId: randomUUID(), organizationId: org.id, email: t.email, name: t.name, role: "representative" }).returning();
    await db.insert(userMarketAssignments).values({ userId: u!.id, marketId: market.id });
  }
}
