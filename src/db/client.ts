import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getEnv } from "@/lib/env";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Anything that can run queries: the root db or an open transaction. */
export type DbExecutor = Db | Tx;

type Holder = { pool?: Pool; db?: Db; url?: string };
const globalHolder = globalThis as unknown as { __sgDb?: Holder };
const holder: Holder = (globalHolder.__sgDb ??= {});

/** Shared connection pool (survives Next.js dev hot reloads). */
export function getDb(): Db {
  const url = getEnv().DATABASE_URL;
  if (!holder.db || holder.url !== url) {
    void holder.pool?.end();
    holder.pool = new Pool({ connectionString: url, max: 10 });
    holder.db = drizzle(holder.pool, { schema });
    holder.url = url;
  }
  return holder.db;
}

export async function closeDb(): Promise<void> {
  await holder.pool?.end();
  holder.pool = undefined;
  holder.db = undefined;
  holder.url = undefined;
}
