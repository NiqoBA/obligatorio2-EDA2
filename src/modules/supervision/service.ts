import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  approvalRecords,
  auditLogs,
  knowledgeCardVersions,
  knowledgeCards,
  markets,
  userMarketAssignments,
  users,
} from "@/db/schema";
import { visibleIn } from "@/modules/catalog/audience";
import { DomainError } from "@/lib/errors";
import { type Actor, requireMarketAccess, requirePermission } from "@/modules/auth/permissions";

/**
 * Read-only supervision queries. Only data that really exists is returned:
 * training/assessment metrics do not exist yet and are NOT synthesized here.
 */

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  markets: { id: string; code: string; name: string }[];
}

/** Representatives assigned to a market the supervisor can see. */
export async function listTeam(actor: Actor, marketId: string): Promise<TeamMember[]> {
  requirePermission(actor, "cards:read_all");
  requireMarketAccess(actor, marketId);
  const db = getDb();
  const reps = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      isActive: users.isActive,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .innerJoin(userMarketAssignments, eq(userMarketAssignments.userId, users.id))
    .where(
      and(
        eq(users.organizationId, actor.organizationId),
        eq(users.role, "representative"),
        eq(userMarketAssignments.marketId, marketId),
      ),
    )
    .orderBy(users.name, asc(users.id));
  if (reps.length === 0) return [];
  const assignments = await db
    .select({ userId: userMarketAssignments.userId, id: markets.id, code: markets.code, name: markets.name })
    .from(userMarketAssignments)
    .innerJoin(markets, eq(markets.id, userMarketAssignments.marketId))
    .where(inArray(userMarketAssignments.userId, reps.map((r) => r.id)));
  return reps.map((r) => ({
    ...r,
    markets: assignments.filter((a) => a.userId === r.id).map(({ id, code, name }) => ({ id, code, name })),
  }));
}

export async function getTeamMember(actor: Actor, userId: string): Promise<TeamMember> {
  requirePermission(actor, "cards:read_all");
  const db = getDb();
  const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!u || u.organizationId !== actor.organizationId || u.role !== "representative") {
    throw new DomainError("NOT_FOUND", "Representante no encontrado");
  }
  const ms = await db
    .select({ id: markets.id, code: markets.code, name: markets.name })
    .from(userMarketAssignments)
    .innerJoin(markets, eq(markets.id, userMarketAssignments.marketId))
    .where(eq(userMarketAssignments.userId, userId));
  // Visible only if the rep shares at least one market with the supervisor.
  if (!ms.some((m) => actor.marketIds.includes(m.id))) throw new DomainError("NOT_FOUND", "Representante no encontrado");
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    isActive: u.isActive,
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
    markets: ms,
  };
}

/** Recent review decisions on cards of a product/market (real approval records). */
export async function recentDecisions(actor: Actor, scope: { productId: string; marketId: string }, limit = 8) {
  requirePermission(actor, "cards:read_all");
  requireMarketAccess(actor, scope.marketId);
  return getDb()
    .select({
      id: approvalRecords.id,
      action: approvalRecords.action,
      createdAt: approvalRecords.createdAt,
      actorName: users.name,
      cardId: knowledgeCards.id,
      title: knowledgeCardVersions.title,
      versionNumber: knowledgeCardVersions.versionNumber,
    })
    .from(approvalRecords)
    .innerJoin(knowledgeCardVersions, eq(knowledgeCardVersions.id, approvalRecords.cardVersionId))
    .innerJoin(knowledgeCards, eq(knowledgeCards.id, knowledgeCardVersions.cardId))
    .innerJoin(users, eq(users.id, approvalRecords.actorId))
    .where(
      and(
        eq(knowledgeCards.organizationId, actor.organizationId),
        eq(knowledgeCards.productId, scope.productId),
        visibleIn(knowledgeCards, scope.marketId),
      ),
    )
    .orderBy(desc(approvalRecords.createdAt), asc(approvalRecords.id))
    .limit(limit);
}

const ACTIVITY_ACTIONS = [
  "document.uploaded",
  "document.version_uploaded",
  "document.ai_extraction_completed",
  "card.version_created",
  "card.approved",
  "card.rejected",
  "card.commercially_authorized",
  "card.revalidated",
  "card.invalidated",
  "card.archived",
];

/** Recent knowledge-management activity in a market (from the audit trail). */
/**
 * Recent knowledge activity of ONE product × market. Audit rows only carry the market, so the
 * product is resolved through the audited entity (card, document or document version).
 */
export async function recentActivity(actor: Actor, scope: { productId: string; marketId: string }, limit = 8) {
  requirePermission(actor, "cards:read_all");
  const marketId = scope.marketId;
  requireMarketAccess(actor, marketId);
  const ofProduct = sql`(
    (${auditLogs.entityType} = 'knowledge_card' and exists (select 1 from knowledge_cards k where k.id = ${auditLogs.entityId} and k.product_id = ${scope.productId}))
    or (${auditLogs.entityType} = 'document' and exists (select 1 from documents d where d.id = ${auditLogs.entityId} and d.product_id = ${scope.productId}))
    or (${auditLogs.entityType} = 'document_version' and exists (
      select 1 from document_versions v join documents d on d.id = v.document_id where v.id = ${auditLogs.entityId} and d.product_id = ${scope.productId}))
  )`;
  return getDb()
    .select({ id: auditLogs.id, action: auditLogs.action, createdAt: auditLogs.createdAt, actorName: users.name })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorId))
    .where(
      and(
        eq(auditLogs.organizationId, actor.organizationId),
        eq(auditLogs.marketId, marketId),
        inArray(auditLogs.action, ACTIVITY_ACTIONS),
        ofProduct,
      ),
    )
    .orderBy(desc(auditLogs.createdAt), asc(auditLogs.id))
    .limit(limit);
}

/** Training activity of a representative in ONE product × market (official = non-demo only). */
export interface RepTraining {
  plan: { objectives: number; completedObjectives: number; studiedCards: number; startedAt: Date } | null;
  diagnostic: { score: number | null; completedAt: Date } | null;
  roleplays: { completed: number; lastScore: number | null; lastAt: Date | null };
  coachLastAt: Date | null;
}

const EMPTY_TRAINING: RepTraining = { plan: null, diagnostic: null, roleplays: { completed: 0, lastScore: null, lastAt: null }, coachLastAt: null };
const asDate = (v: unknown) => (v == null ? null : v instanceof Date ? v : new Date(String(v)));
const asNum = (v: unknown) => (v == null ? null : Number(v));

/**
 * Real training records of the given representatives for the active product × market: plan
 * progress, last diagnostic, roleplays and Coach activity. Demo practice never counts. Four
 * independent reads, in parallel.
 */
export async function teamTraining(
  actor: Actor,
  scope: { productId: string; marketId: string },
  userIds: string[],
): Promise<Map<string, RepTraining>> {
  requirePermission(actor, "cards:read_all");
  requireMarketAccess(actor, scope.marketId);
  const out = new Map<string, RepTraining>(userIds.map((id) => [id, structuredClone(EMPTY_TRAINING)]));
  if (userIds.length === 0) return out;
  const db = getDb();
  const org = actor.organizationId;
  const ids = sql.join(userIds.map((id) => sql`${id}::uuid`), sql`, `);
  const [plans, diags, plays, coach] = await Promise.all([
    db.execute(sql`
      select p.user_id, p.created_at,
             jsonb_array_length(p.objective_queue) as objectives,
             (select count(*) from objective_progress op where op.plan_id = p.id and op.completed_at is not null) as completed,
             (select count(*) from card_study_progress cs where cs.plan_id = p.id and cs.status = 'studied') as studied
      from learning_plans p
      where p.organization_id = ${org} and p.product_id = ${scope.productId} and p.market_id = ${scope.marketId}
        and p.is_demo = false and p.status = 'active' and p.user_id in (${ids})`),
    db.execute(sql`
      select distinct on (a.user_id) a.user_id, a.overall_score, a.completed_at
      from assessment_attempts a
      where a.organization_id = ${org} and a.product_id = ${scope.productId} and a.market_id = ${scope.marketId}
        and a.is_demo = false and a.status = 'completed' and a.user_id in (${ids})
      order by a.user_id, a.completed_at desc`),
    db.execute(sql`
      select s.user_id, count(*) as completed, max(s.ended_at) as last_at,
             (array_agg(e.overall_score order by s.ended_at desc nulls last))[1] as last_score
      from roleplay_sessions s left join roleplay_evaluations e on e.session_id = s.id
      where s.organization_id = ${org} and s.product_id = ${scope.productId} and s.market_id = ${scope.marketId}
        and s.is_demo = false and s.status = 'completed' and s.user_id in (${ids})
      group by s.user_id`),
    db.execute(sql`
      select l.user_id, max(coalesce(l.last_message_at, l.started_at)) as last_at
      from learning_sessions l
      where l.organization_id = ${org} and l.product_id = ${scope.productId} and l.market_id = ${scope.marketId}
        and l.is_demo = false and l.user_id in (${ids})
      group by l.user_id`),
  ]);
  type Row = Record<string, unknown>;
  for (const r of plans.rows as Row[]) {
    const t = out.get(String(r.user_id));
    if (t) t.plan = { objectives: Number(r.objectives ?? 0), completedObjectives: Number(r.completed ?? 0), studiedCards: Number(r.studied ?? 0), startedAt: asDate(r.created_at)! };
  }
  for (const r of diags.rows as Row[]) {
    const t = out.get(String(r.user_id));
    if (t) t.diagnostic = { score: asNum(r.overall_score), completedAt: asDate(r.completed_at)! };
  }
  for (const r of plays.rows as Row[]) {
    const t = out.get(String(r.user_id));
    if (t) t.roleplays = { completed: Number(r.completed ?? 0), lastScore: asNum(r.last_score), lastAt: asDate(r.last_at) };
  }
  for (const r of coach.rows as Row[]) {
    const t = out.get(String(r.user_id));
    if (t) t.coachLastAt = asDate(r.last_at);
  }
  return out;
}
