import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { type Actor, requireMarketAccess } from "@/modules/auth/permissions";
import { visibleInAlias } from "./audience";

/** What a product × market already offers to representatives (only official, published content). */
export interface ContentAvailability {
  /** Approved, in-force, published cards (official knowledge: Coach, Búsqueda, lessons). */
  cards: number;
  /** A published program version exists (Capacitación). */
  program: boolean;
  /** A published diagnostic blueprint exists (Diagnóstico). */
  diagnostic: boolean;
  /** Published roleplay scenarios (Roleplays). */
  scenarios: number;
}

/**
 * One round-trip with four counts. Used to explain, on the representative screens of a new
 * product, which content is not available yet (instead of an empty list without context).
 */
export async function contentAvailability(actor: Actor, scope: { productId: string; marketId: string }): Promise<ContentAvailability> {
  requireMarketAccess(actor, scope.marketId);
  const org = actor.organizationId;
  const { productId, marketId } = scope;
  const r = await getDb().execute(sql`
    select
      (select count(*) from knowledge_cards k
         join knowledge_card_versions v on v.id = k.published_version_id
        where k.organization_id = ${org} and k.product_id = ${productId} and ${visibleInAlias("k", marketId)}
          and k.archived_at is null and v.status = 'approved' and v.invalidated_at is null
          and v.expires_at is not null and v.expires_at > now()) as cards,
      exists (select 1 from learning_programs p join learning_program_versions pv on pv.program_id = p.id
        where p.organization_id = ${org} and p.product_id = ${productId} and ${visibleInAlias("p", marketId)} and pv.status = 'published') as program,
      exists (select 1 from assessment_blueprints b join assessment_blueprint_versions bv on bv.blueprint_id = b.id
        where b.organization_id = ${org} and b.product_id = ${productId} and ${visibleInAlias("b", marketId)} and bv.status = 'published') as diagnostic,
      (select count(*) from roleplay_scenarios s
        where s.organization_id = ${org} and s.product_id = ${productId} and ${visibleInAlias("s", marketId)} and s.status = 'published') as scenarios
  `);
  const row = (r.rows[0] ?? {}) as Record<string, unknown>;
  return { cards: Number(row.cards ?? 0), program: !!row.program, diagnostic: !!row.diagnostic, scenarios: Number(row.scenarios ?? 0) };
}

/** Plain-language list of what is still missing for a representative. */
export function missingContent(a: ContentAvailability): string[] {
  return [
    !a.program && "el programa de capacitación",
    !a.diagnostic && "el diagnóstico",
    a.cards === 0 && "las fichas aprobadas (Coach y Búsqueda)",
    a.scenarios === 0 && "los escenarios de práctica",
  ].filter((x): x is string => !!x);
}
