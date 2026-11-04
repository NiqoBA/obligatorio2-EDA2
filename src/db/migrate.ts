import "dotenv/config";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDb, getDb } from "./client";

/** Applies versioned SQL migrations from ./drizzle. Safe to run repeatedly. */
export async function runMigrations(): Promise<void> {
  await migrate(getDb(), { migrationsFolder: "./drizzle" });
}

const isDirectRun = process.argv[1]?.endsWith("migrate.ts");
if (isDirectRun) {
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
