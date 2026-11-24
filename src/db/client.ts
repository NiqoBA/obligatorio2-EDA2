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
    holder.pool = new Pool({
      connectionString: url,
      // Optional override for one-off scripts that must not compete for the session pooler's
      // client slots (e.g. scope-snapshot uses 2). The app keeps 10.
      max: Number(process.env.DB_POOL_MAX) > 0 ? Number(process.env.DB_POOL_MAX) : 10,
      // Opening a connection to the remote pooler costs ~0.6–0.7 s (TCP + TLS + auth), far more
      // than a query. pg's default closes idle connections after 10 s, so a user who reads a
      // card for a few seconds paid that again on the next click. Keep them for 5 minutes.
      idleTimeoutMillis: 300_000,
      keepAlive: true,
    });
    // An idle connection dropped by the server emits 'error' on the pool; without a listener
    // that would crash the process. The pool discards the client and reconnects on demand.
    holder.pool.on("error", (err) => console.error("[db] idle client error", err.message));
    if (process.env.SG_PERF_SQL === "1") instrumentPool(holder.pool);
    holder.db = drizzle(holder.pool, { schema });
    holder.url = url;
  }
  return holder.db;
}

/**
 * Opt-in diagnostics (SG_PERF_SQL=1): logs every query with its wall time and
 * start offset, to count round-trips per request. Never enabled by default.
 */
function instrumentPool(pool: Pool): void {
  const t0 = performance.now();
  // Time to obtain a client from the pool, and whether that required opening a new physical
  // connection (pg emits 'connect' only for new ones). pg's Pool.query goes through this.connect.
  let opened = 0;
  const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  (pool as unknown as { connect: (...args: unknown[]) => unknown }).connect = (...args: unknown[]) => {
    const start = performance.now();
    const openedBefore = opened;
    const idle = pool.idleCount;
    const total = pool.totalCount;
    const log = () =>
      console.log(
        `[sql-acquire] @${(start - t0).toFixed(0)} ${(performance.now() - start).toFixed(0)}ms ${opened > openedBefore ? "NUEVA" : "reutilizada"} (idle ${idle}/${total}, en espera ${pool.waitingCount}) t=${Date.now()}`,
      );
    const cb = args[0];
    if (typeof cb === "function") {
      return connect((err: unknown, client: unknown, done: unknown) => {
        log();
        (cb as (...a: unknown[]) => void)(err, client, done);
      });
    }
    const result = connect() as Promise<unknown>;
    void result.then(log, log);
    return result;
  };
  pool.on("connect", (client) => {
    opened += 1;
    const original = client.query.bind(client) as (...args: unknown[]) => unknown;
    (client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
      const start = performance.now();
      const first = args[0] as { text?: string } | string;
      const sql = (typeof first === "string" ? first : (first?.text ?? "")).replace(/\s+/g, " ").slice(0, 140);
      const log = (ok: boolean) =>
        console.log(`[sql] @${(start - t0).toFixed(0)} ${ok ? `${(performance.now() - start).toFixed(0)}ms` : "ERR"} t=${Date.now()} ${sql}`);
      // pg's Pool calls client.query with a trailing callback; wrap it so both forms are timed.
      const cbIndex = args.findIndex((a) => typeof a === "function");
      if (cbIndex >= 0) {
        const cb = args[cbIndex] as (err: unknown, res: unknown) => void;
        args[cbIndex] = (err: unknown, res: unknown) => {
          log(!err);
          cb(err, res);
        };
        return original(...args);
      }
      const result = original(...args);
      if (result && typeof (result as Promise<unknown>).then === "function") {
        void (result as Promise<unknown>).then(
          () => log(true),
          () => log(false),
        );
      }
      return result;
    };
  });
}

export async function closeDb(): Promise<void> {
  await holder.pool?.end();
  holder.pool = undefined;
  holder.db = undefined;
  holder.url = undefined;
}
