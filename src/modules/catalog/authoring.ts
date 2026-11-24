import "server-only";

import { eq } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { type AuthoringMode, products } from "@/db/schema";
import { DomainError } from "@/lib/errors";

type Conn = Pick<ReturnType<typeof getDb>, "select">;

/** How a product's training is authored ('cards' = card by card; 'plan' = the plan is approved). */
export async function productAuthoringMode(db: Conn, productId: string): Promise<AuthoringMode> {
  const [p] = await db.select({ mode: products.authoringMode }).from(products).where(eq(products.id, productId)).limit(1);
  if (!p) throw new DomainError("NOT_FOUND", "Producto no encontrado");
  return p.mode;
}

export async function isPlanMode(db: Conn, productId: string): Promise<boolean> {
  return (await productAuthoringMode(db, productId)) === "plan";
}

/** Guard for plan-mode-only operations. */
export async function requirePlanMode(db: Conn, productId: string): Promise<void> {
  if (!(await isPlanMode(db, productId))) {
    throw new DomainError("INVALID_STATE", "Este producto se gestiona aprobando fichas, no por plan.");
  }
}
