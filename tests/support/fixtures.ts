import { randomUUID } from "node:crypto";
import { getDb } from "@/db/client";
import {
  knowledgeCategories,
  markets,
  organizations,
  productMarkets,
  products,
  userMarketAssignments,
  users,
} from "@/db/schema";
import type { Actor, Role } from "@/modules/auth/permissions";
import { loadActorByAuthUserId } from "@/modules/auth/service";

/** Test-only scenario: one org, markets MX and CO, product HER2DX in both, users per role. */
export async function createScenario() {
  const db = getDb();
  const [org] = await db.insert(organizations).values({ name: "Org Test", slug: `org-${randomUUID()}` }).returning();
  const [mx] = await db.insert(markets).values({ organizationId: org!.id, code: "MX", name: "México", locale: "es-MX" }).returning();
  const [co] = await db.insert(markets).values({ organizationId: org!.id, code: "CO", name: "Colombia", locale: "es-CO" }).returning();
  const [product] = await db.insert(products).values({ organizationId: org!.id, slug: "her2dx", name: "HER2DX" }).returning();
  await db.insert(productMarkets).values([
    { productId: product!.id, marketId: mx!.id },
    { productId: product!.id, marketId: co!.id },
  ]);
  const categories = await db
    .insert(knowledgeCategories)
    .values([
      { organizationId: org!.id, slug: "fundamentos", name: "Fundamentos científicos" },
      { organizationId: org!.id, slug: "proceso-operativo", name: "Proceso operativo" },
    ])
    .returning();

  async function makeUser(role: Role, marketIds: string[], label: string): Promise<Actor> {
    const authUserId = randomUUID();
    const [u] = await db
      .insert(users)
      .values({ authUserId, organizationId: org!.id, email: `${label}-${authUserId}@test.local`, name: label, role })
      .returning();
    for (const marketId of marketIds) await db.insert(userMarketAssignments).values({ userId: u!.id, marketId });
    const actor = await loadActorByAuthUserId(authUserId);
    if (!actor) throw new Error("fixture actor not loaded");
    return actor;
  }

  return {
    org: org!,
    mx: mx!,
    co: co!,
    product: product!,
    categories,
    admin: await makeUser("admin", [mx!.id, co!.id], "admin"),
    manager: await makeUser("manager", [mx!.id], "manager"),
    manager2: await makeUser("manager", [mx!.id], "manager2"),
    managerCo: await makeUser("manager", [co!.id], "manager-co"),
    rep: await makeUser("representative", [mx!.id], "rep"),
  };
}
export type Scenario = Awaited<ReturnType<typeof createScenario>>;
