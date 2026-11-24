import "dotenv/config";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDb, getDb } from "./client";
import { resetEnvCache } from "@/lib/env";

/**
 * Applies versioned SQL migrations from ./drizzle.
 *
 * Raises *session* statement/lock timeouts so a brief wait on pg_catalog
 * (common on Supabase) does not hit the default 2min statement_timeout.
 * Prefer `DATABASE_DIRECT_URL` (db.<project-ref>.supabase.co) for remote DDL
 * when the Session Pooler is unreliable; do not permanently replace app
 * DATABASE_URL with local Docker.
 */
export async function runMigrations(): Promise<void> {
  const db = getDb();
  await db.execute(sql`SET statement_timeout = '10min'`);
  await db.execute(sql`SET lock_timeout = '2min'`);
  await migrate(db, { migrationsFolder: "./drizzle" });
}

function resolveMigrateUrl(): void {
  const direct = process.env.DATABASE_DIRECT_URL?.trim();
  if (direct) {
    console.log("· Usando DATABASE_DIRECT_URL para migraciones DDL");
    process.env.DATABASE_URL = direct;
    resetEnvCache();
    return;
  }
  const primary = process.env.DATABASE_URL ?? "";
  if (primary.includes("pooler.supabase.com")) {
    console.log(
      "· AVISO: DATABASE_URL usa Session Pooler. Si falla por timeout en CREATE TYPE, configurá DATABASE_DIRECT_URL (Connect → Direct).",
    );
  }
}

const isDirectRun = process.argv[1]?.endsWith("migrate.ts");
if (isDirectRun) {
  resolveMigrateUrl();
  runMigrations()
    .then(async () => {
      console.log("✓ Migraciones aplicadas");
      await closeDb();
    })
    .catch(async (e) => {
      console.error("✗ Error aplicando migraciones:", e);
      await closeDb();
      process.exit(1);
    });
}
