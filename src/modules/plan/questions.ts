import "server-only";

import { and, eq, notInArray, sql } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { knowledgeConflicts, planQuestions } from "@/db/schema";

type Db = ReturnType<typeof getDb>;
type Conn = Pick<Db, "select" | "insert" | "update" | "execute">;

/** The conflict scan marks real contradictions this way (method/scope differences never interrupt). */
export const REAL_CONTRADICTION = "[contradicción potencial]";

export const RESTRICTION_QUESTION = "¿Hay algo que tus vendedores nunca deben prometerle a un cliente? Por ejemplo plazos, resultados, descuentos o condiciones que no se pueden garantizar.";

/**
 * Turns the open REAL contradictions of a product × market into questions for the manager (one per
 * conflict, idempotent). Method or scope differences are not asked: they never block the plan.
 */
export async function syncContradictionQuestions(db: Conn, input: { organizationId: string; productId: string; marketId: string }) {
  const conflicts = await db
    .select()
    .from(knowledgeConflicts)
    .where(
      and(
        eq(knowledgeConflicts.organizationId, input.organizationId),
        eq(knowledgeConflicts.productId, input.productId),
        eq(knowledgeConflicts.status, "open"),
        sql`${knowledgeConflicts.explanation} like ${`${REAL_CONTRADICTION}%`}`,
      ),
    );
  let created = 0;
  for (const c of conflicts) {
    const [row] = await db
      .insert(planQuestions)
      .values({
        organizationId: input.organizationId,
        productId: input.productId,
        marketId: c.marketId,
        kind: "contradiction",
        conflictId: c.id,
        question: `Tus documentos no coinciden: «${c.claimA}» vs «${c.claimB}». ¿Cuál vale?`,
        context: { summary: c.summary, claimA: c.claimA, claimB: c.claimB, cardVersionIds: c.sourceCardVersionIds },
      })
      .onConflictDoNothing()
      .returning({ id: planQuestions.id });
    if (row) created++;
  }
  // A conflict resolved or dismissed elsewhere closes its question.
  await db
    .update(planQuestions)
    .set({ status: "dismissed", updatedAt: new Date() })
    .where(
      and(
        eq(planQuestions.productId, input.productId),
        eq(planQuestions.kind, "contradiction"),
        eq(planQuestions.status, "open"),
        conflicts.length ? notInArray(planQuestions.conflictId, conflicts.map((c) => c.id)) : sql`true`,
      ),
    );
  return { created };
}

/** The «what must never be promised» question, asked once per product × market. */
export async function ensureRestrictionQuestion(db: Conn, input: { organizationId: string; productId: string; marketId: string }) {
  const [row] = await db
    .insert(planQuestions)
    .values({ ...input, kind: "restriction", question: RESTRICTION_QUESTION })
    .onConflictDoNothing()
    .returning({ id: planQuestions.id });
  return { created: !!row };
}

/** Open questions of a product × market (the plan cannot be published with open contradictions). */
export async function openQuestions(db: Conn, input: { productId: string; marketId: string }) {
  return db
    .select()
    .from(planQuestions)
    .where(and(eq(planQuestions.productId, input.productId), eq(planQuestions.marketId, input.marketId), eq(planQuestions.status, "open")))
    .orderBy(planQuestions.createdAt, planQuestions.id);
}

/** Open contradiction questions whose cards are among `cardVersionIds` (blocks publication). */
export async function blockingContradictions(db: Conn, input: { productId: string; cardVersionIds: string[] }) {
  if (input.cardVersionIds.length === 0) return [];
  const open = await db
    .select()
    .from(planQuestions)
    .where(and(eq(planQuestions.productId, input.productId), eq(planQuestions.kind, "contradiction"), eq(planQuestions.status, "open")));
  const ids = new Set(input.cardVersionIds);
  return open.filter((q) => ((q.context.cardVersionIds as string[] | undefined) ?? []).some((v) => ids.has(v)));
}

