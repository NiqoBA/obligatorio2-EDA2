import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { resetEnvCache } from "@/lib/env";
import { flushInvocationLogs, setAiProvidersForTests } from "@/modules/ai/registry";
import { waitForJobsIdle } from "@/modules/processing/runner";
import { setStorageForTests } from "@/modules/storage";

let migrated = false;

/** Migrate once per test file, wipe all application data, and disable real AI providers. */
export async function resetDatabase(): Promise<void> {
  // A previous test may have left a fire-and-forget drain (kickJobs) running on the shared pool;
  // truncating under it deadlocks (40P01). Wait for it before touching config or tables.
  await waitForJobsIdle();
  // Same for invocation records written in the background (embedTexts `deferLog`).
  await flushInvocationLogs();
  resetEnvCache();
  setStorageForTests(undefined);
  setAiProvidersForTests({ chat: null, embedding: null });
  if (!migrated) {
    await runMigrations();
    migrated = true;
  }
  const db = getDb();
  const { rows } = await db.execute<{ tablename: string }>(
    sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
  );
  if (rows.length > 0) {
    await db.execute(sql.raw(`TRUNCATE ${rows.map((r) => `"public"."${r.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`));
  }
}
