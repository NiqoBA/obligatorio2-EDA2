import "server-only";

import { type AudienceFilter } from "@/lib/audience";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  roleplayScenarioVersions,
  roleplayScenarios,
  type ScenarioHiddenConfig,
  type ScenarioPublicConfig,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";
import { audienceFilter, audienceInputSchema, requireAudienceAccess, requireAudienceWrite, resolveAudience, visibleIn } from "@/modules/catalog/audience";
import { DEFAULT_CRITICAL_ERROR_KEYS, DEFAULT_RUBRIC_DIMENSIONS } from "./rubric";
import { requireScope } from "@/modules/catalog/service";

type Meta = { ipAddress?: string | null };

const publicSchema = z.object({
  specialty: z.string().min(1).max(120),
  physicianDisplayName: z.string().min(1).max(120),
  physicianInitials: z.string().min(1).max(8),
  personalitySummary: z.string().min(1).max(2000),
  consultationContext: z.string().min(1).max(4000),
  priorProductKnowledge: z.string().max(2000).default(""),
  initialAttitude: z.enum(["receptive", "neutral", "skeptical", "resistant", "hostile"]),
  explicitNeeds: z.array(z.string()).max(12).default([]),
  visitObjective: z.string().min(1).max(1000),
  secondaryObjectives: z.array(z.string()).max(8).default([]),
  successConditions: z.array(z.string()).max(8).default([]),
  scenarioLimitations: z.array(z.string()).max(8).default([]),
  evaluableDimensionKeys: z.array(z.string()).max(12).default([]),
  estimatedMinutes: z.number().int().min(5).max(90).default(15),
  barriersVisible: z.array(z.string()).max(8).default([]),
});

const hiddenSchema = z.object({
  personalityInternal: z.string().min(1).max(4000),
  hiddenNeeds: z.array(z.string()).max(12).default([]),
  hiddenObjections: z.array(z.string()).max(12).default([]),
  adoptionBarriers: z.array(z.string()).max(12).default([]),
  knowledgeLimits: z.array(z.string()).max(12).default([]),
  acceptableOutcomes: z.array(z.string()).max(12).default([]),
  systemGuardrails: z.array(z.string()).max(12).default([]),
});

export const createScenarioSchema = z.object({
  productId: z.string().uuid(),
  marketId: z.string().uuid(),
  /** Defaults to the market's locale. */
  locale: z.string().min(2).max(16).optional(),
  slug: z.string().min(2).max(80).regex(/^[a-z0-9-]+$/),
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  mode: z.enum(["practice", "evaluated"]).default("practice"),
  difficulty: z.enum(["basic", "intermediate", "advanced"]).default("basic"),
  publicConfig: publicSchema,
  hiddenConfig: hiddenSchema,
  competencyIds: z.array(z.string().uuid()).default([]),
  approvedCardIds: z.array(z.string().uuid()).default([]),
  /** «Base» or countries; omitted = only `marketId`. Base only for who holds every market of the product. */
  audience: audienceInputSchema.nullish(),
});

function stripHiddenForRep(publicConfig: ScenarioPublicConfig) {
  return publicConfig;
}

export async function listScenariosForManager(
  actor: Actor,
  scope: { productId: string; marketId: string },
  /** Manager filter: «todos», «base», «pais». Omitted: visible in the scope's market. */
  audience?: AudienceFilter,
) {
  requirePermission(actor, "roleplay:manage");
  requireMarketAccess(actor, scope.marketId);
  return getDb()
    .select()
    .from(roleplayScenarios)
    .where(
      and(
        eq(roleplayScenarios.organizationId, actor.organizationId),
        eq(roleplayScenarios.productId, scope.productId),
        audienceFilter(roleplayScenarios, actor, scope.marketId, audience),
      ),
    )
    .orderBy(desc(roleplayScenarios.updatedAt), asc(roleplayScenarios.id));
}

/** Catalog for representatives — published only, public fields. */
/** Representative list: scenarios visible in the visit market (base, that market, shared). */
export async function listPublishedScenarios(
  actor: Actor,
  scope: { productId: string; marketId: string },
) {
  requirePermission(actor, "roleplay:participate");
  requireMarketAccess(actor, scope.marketId);
  const db = getDb();
  const rows = await db
    .select()
    .from(roleplayScenarios)
    .where(
      and(
        eq(roleplayScenarios.organizationId, actor.organizationId),
        eq(roleplayScenarios.productId, scope.productId),
        visibleIn(roleplayScenarios, scope.marketId),
        eq(roleplayScenarios.status, "published"),
      ),
    )
    .orderBy(asc(roleplayScenarios.createdAt), asc(roleplayScenarios.id));
  // Published versions in one query (was one per scenario).
  const versionIds = rows.flatMap((s) => (s.publishedVersionId ? [s.publishedVersionId] : []));
  const versions = versionIds.length
    ? await db.select().from(roleplayScenarioVersions).where(inArray(roleplayScenarioVersions.id, versionIds))
    : [];
  const versionById = new Map(versions.map((v) => [v.id, v]));
  const out = [];
  for (const s of rows) {
    if (!s.publishedVersionId) continue;
    const v = versionById.get(s.publishedVersionId);
    if (!v) continue;
    out.push({
      id: s.id,
      versionId: v.id,
      title: s.title,
      description: s.description,
      mode: v.mode,
      difficulty: v.difficulty,
      public: stripHiddenForRep(v.publicConfig),
      hasApprovedContent: (v.approvedCardIds?.length ?? 0) > 0,
    });
  }
  return out;
}

/** `mode`: "read" (visible in one of the actor's markets) or "write" (actor holds its whole audience). */
export async function getScenarioForManager(actor: Actor, scenarioId: string, mode: "read" | "write" = "read") {
  requirePermission(actor, "roleplay:manage");
  const db = getDb();
  const [s] = await db.select().from(roleplayScenarios).where(eq(roleplayScenarios.id, scenarioId)).limit(1);
  if (!s || s.organizationId !== actor.organizationId) throw new DomainError("NOT_FOUND", "Escenario no encontrado");
  if (mode === "write") await requireAudienceWrite(actor, s);
  else await requireAudienceAccess(actor, s);
  const versions = await db
    .select()
    .from(roleplayScenarioVersions)
    .where(eq(roleplayScenarioVersions.scenarioId, scenarioId))
    .orderBy(desc(roleplayScenarioVersions.versionNumber), asc(roleplayScenarioVersions.id));
  return { scenario: s, versions };
}

export async function createScenario(actor: Actor, raw: z.input<typeof createScenarioSchema>, meta: Meta = {}) {
  requirePermission(actor, "roleplay:manage");
  const input = createScenarioSchema.parse(raw);
  const scope = await requireScope(actor, input);
  const audience = await resolveAudience(actor, input.productId, input.marketId, input.audience);
  const db = getDb();

  return db.transaction(async (tx) => {
    const [s] = await tx
      .insert(roleplayScenarios)
      .values({
        organizationId: actor.organizationId,
        productId: input.productId,
        marketId: input.marketId,
        ...audience,
        locale: input.locale ?? scope.marketLocale,
        slug: input.slug,
        title: input.title,
        description: input.description ?? null,
        status: "draft",
        createdById: actor.userId,
      })
      .returning();

    const [v] = await tx
      .insert(roleplayScenarioVersions)
      .values({
        scenarioId: s!.id,
        versionNumber: 1,
        status: "draft",
        mode: input.mode,
        difficulty: input.difficulty,
        publicConfig: input.publicConfig,
        hiddenConfig: input.hiddenConfig,
        rubric: {
          dimensions: DEFAULT_RUBRIC_DIMENSIONS,
          criticalErrorKeys: [...DEFAULT_CRITICAL_ERROR_KEYS],
        },
        competencyIds: input.competencyIds,
        approvedCardIds: input.approvedCardIds,
        createdById: actor.userId,
        changelog: "Versión inicial",
      })
      .returning();

    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "roleplay_scenario.created",
      entityType: "roleplay_scenario",
      entityId: s!.id,
      metadata: { versionId: v!.id },
      ipAddress: meta.ipAddress ?? null,
    });

    return { scenario: s!, version: v! };
  });
}

export const updateDraftVersionSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  mode: z.enum(["practice", "evaluated"]).optional(),
  difficulty: z.enum(["basic", "intermediate", "advanced"]).optional(),
  publicConfig: publicSchema.optional(),
  hiddenConfig: hiddenSchema.optional(),
  competencyIds: z.array(z.string().uuid()).optional(),
  approvedCardIds: z.array(z.string().uuid()).optional(),
});

export async function updateDraftVersion(
  actor: Actor,
  scenarioId: string,
  versionId: string,
  raw: z.input<typeof updateDraftVersionSchema>,
  meta: Meta = {},
) {
  requirePermission(actor, "roleplay:manage");
  const input = updateDraftVersionSchema.parse(raw);
  const db = getDb();
  const detail = await getScenarioForManager(actor, scenarioId, "write");
  const ver = detail.versions.find((v) => v.id === versionId);
  if (!ver) throw new DomainError("NOT_FOUND", "Versión no encontrada");
  if (ver.status === "published") {
    throw new DomainError("VALIDATION", "No se edita una versión publicada. Creá una nueva versión.");
  }

  if (input.title != null || input.description !== undefined) {
    await db
      .update(roleplayScenarios)
      .set({
        ...(input.title != null ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        updatedAt: new Date(),
      })
      .where(eq(roleplayScenarios.id, scenarioId));
  }

  await db
    .update(roleplayScenarioVersions)
    .set({
      ...(input.mode ? { mode: input.mode } : {}),
      ...(input.difficulty ? { difficulty: input.difficulty } : {}),
      ...(input.publicConfig ? { publicConfig: input.publicConfig } : {}),
      ...(input.hiddenConfig ? { hiddenConfig: input.hiddenConfig as ScenarioHiddenConfig } : {}),
      ...(input.competencyIds ? { competencyIds: input.competencyIds } : {}),
      ...(input.approvedCardIds ? { approvedCardIds: input.approvedCardIds } : {}),
      updatedAt: new Date(),
    })
    .where(eq(roleplayScenarioVersions.id, versionId));

  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "roleplay_scenario.updated",
    entityType: "roleplay_scenario_version",
    entityId: versionId,
    ipAddress: meta.ipAddress ?? null,
  });
  return getScenarioForManager(actor, scenarioId);
}

/** Publish freezes the version; attempts pin this version id. */
export async function publishScenarioVersion(
  actor: Actor,
  scenarioId: string,
  versionId: string,
  meta: Meta = {},
) {
  requirePermission(actor, "roleplay:publish");
  const detail = await getScenarioForManager(actor, scenarioId, "write");
  const ver = detail.versions.find((v) => v.id === versionId);
  if (!ver) throw new DomainError("NOT_FOUND", "Versión no encontrada");

  const db = getDb();
  await db.transaction(async (tx) => {
    if (detail.scenario.publishedVersionId) {
      await tx
        .update(roleplayScenarioVersions)
        .set({ status: "archived", updatedAt: new Date() })
        .where(eq(roleplayScenarioVersions.id, detail.scenario.publishedVersionId));
    }
    await tx
      .update(roleplayScenarioVersions)
      .set({
        status: "published",
        publishedAt: new Date(),
        publishedById: actor.userId,
        updatedAt: new Date(),
      })
      .where(eq(roleplayScenarioVersions.id, versionId));
    await tx
      .update(roleplayScenarios)
      .set({ status: "published", publishedVersionId: versionId, updatedAt: new Date() })
      .where(eq(roleplayScenarios.id, scenarioId));
    await recordAudit(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: "roleplay_scenario.published",
      entityType: "roleplay_scenario",
      entityId: scenarioId,
      metadata: { versionId },
      ipAddress: meta.ipAddress ?? null,
    });
  });
  return getScenarioForManager(actor, scenarioId);
}

export async function archiveScenario(actor: Actor, scenarioId: string, meta: Meta = {}) {
  requirePermission(actor, "roleplay:manage");
  const detail = await getScenarioForManager(actor, scenarioId, "write");
  const db = getDb();
  await db
    .update(roleplayScenarios)
    .set({ status: "archived", updatedAt: new Date() })
    .where(eq(roleplayScenarios.id, scenarioId));
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "roleplay_scenario.archived",
    entityType: "roleplay_scenario",
    entityId: scenarioId,
    ipAddress: meta.ipAddress ?? null,
  });
  return detail.scenario.id;
}

/** Fork a new draft version from the latest (or a specific) version for edits after publish. */
export async function createNewDraftVersion(
  actor: Actor,
  scenarioId: string,
  fromVersionId?: string,
  meta: Meta = {},
) {
  requirePermission(actor, "roleplay:manage");
  const detail = await getScenarioForManager(actor, scenarioId, "write");
  const source =
    (fromVersionId ? detail.versions.find((v) => v.id === fromVersionId) : null) ?? detail.versions[0];
  if (!source) throw new DomainError("NOT_FOUND", "No hay versión base");
  const nextNumber = Math.max(...detail.versions.map((v) => v.versionNumber)) + 1;
  const db = getDb();
  const [v] = await db
    .insert(roleplayScenarioVersions)
    .values({
      scenarioId,
      versionNumber: nextNumber,
      status: "draft",
      mode: source.mode,
      difficulty: source.difficulty,
      publicConfig: source.publicConfig,
      hiddenConfig: source.hiddenConfig,
      rubric: source.rubric,
      competencyIds: source.competencyIds,
      approvedCardIds: source.approvedCardIds,
      createdById: actor.userId,
      changelog: `Borrador v${nextNumber} desde v${source.versionNumber}`,
    })
    .returning();
  await recordAudit(db, {
    organizationId: actor.organizationId,
    actorId: actor.userId,
    action: "roleplay_scenario.version_forked",
    entityType: "roleplay_scenario_version",
    entityId: v!.id,
    metadata: { fromVersionId: source.id, versionNumber: nextNumber },
    ipAddress: meta.ipAddress ?? null,
  });
  if (detail.scenario.status === "archived") {
    await db
      .update(roleplayScenarios)
      .set({ status: "draft", updatedAt: new Date() })
      .where(eq(roleplayScenarios.id, scenarioId));
  }
  return getScenarioForManager(actor, scenarioId);
}

/**
 * Load published version for attempt start — returns hidden only for server physician.
 * `marketId` is the VISIT market chosen by the representative: the scenario must be visible there
 * (base, that market or shared) and the representative must work in it.
 */
export async function loadPublishedVersionForAttempt(actor: Actor, scenarioId: string, marketId: string) {
  requirePermission(actor, "roleplay:participate");
  requireMarketAccess(actor, marketId);
  const db = getDb();
  const [s] = await db
    .select()
    .from(roleplayScenarios)
    .where(and(eq(roleplayScenarios.id, scenarioId), visibleIn(roleplayScenarios, marketId)))
    .limit(1);
  if (!s || s.organizationId !== actor.organizationId || s.status !== "published" || !s.publishedVersionId) {
    throw new DomainError("NOT_FOUND", "Escenario publicado no encontrado");
  }
  const [v] = await db
    .select()
    .from(roleplayScenarioVersions)
    .where(eq(roleplayScenarioVersions.id, s.publishedVersionId))
    .limit(1);
  if (!v || v.status !== "published") throw new DomainError("NOT_FOUND", "Versión publicada no encontrada");
  return { scenario: s, version: v };
}
