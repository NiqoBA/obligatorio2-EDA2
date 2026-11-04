import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { resetEnvCache } from "@/lib/env";
import { setAiProvidersForTests } from "@/modules/ai/registry";
import { setStorageForTests } from "@/modules/storage";

let migrated = false;

/** Migrate once per test file, wipe all application data, and disable real AI providers. */
export async function resetDatabase(): Promise<void> {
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
