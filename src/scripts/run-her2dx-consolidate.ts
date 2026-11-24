/**
 * Incremental consolidation for HER2DX MX batch.
 * Reuses existing cards + conflicts. Does not re-extract or re-scan conflicts.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();

import { eq } from "drizzle-orm";
import { getDb, closeDb } from "@/db/client";
import { users } from "@/db/schema";
import { enqueueBatchConsolidation } from "@/modules/import/consolidate";
import type { Actor } from "@/modules/auth/permissions";

const BATCH_ID = "f13b174a-f098-4c4e-b031-02cf82762917";
const ACTOR_EMAIL = "nvila@southgenetics.com";

async function main() {
  const db = getDb();
  const [user] = await db.select().from(users).where(eq(users.email, ACTOR_EMAIL)).limit(1);
  if (!user) throw new Error(`Usuario ${ACTOR_EMAIL} no encontrado`);

  const { userMarketAssignments, importBatches } = await import("@/db/schema");
  const markets = await db
    .select({ marketId: userMarketAssignments.marketId })
    .from(userMarketAssignments)
    .where(eq(userMarketAssignments.userId, user.id));
  const marketIds = markets.map((m) => m.marketId);
  if (!marketIds.includes("671998b4-b14e-4709-9843-a7ff324bac06")) {
    marketIds.push("671998b4-b14e-4709-9843-a7ff324bac06");
  }

  const actor: Actor = {
    userId: user.id,
    organizationId: user.organizationId,
    email: user.email,
    name: user.name,
    role: user.role as Actor["role"],
    marketIds,
    grants: [],
    mustChangePassword: false,
  };

  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, BATCH_ID)).limit(1);
  console.log("pre", {
    status: batch?.status,
    budget: batch?.aiBudgetUsd,
    estimated: batch?.estimatedAiCostUsd,
    recorded: batch?.recordedAiCostUsd,
  });

  const cons = await enqueueBatchConsolidation(actor, BATCH_ID, {
    ipAddress: "script:her2dx-incremental-consolidate",
  });
  console.log("incremental consolidate job", cons);
  console.log("Worker: ensure `pnpm worker` is running.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
