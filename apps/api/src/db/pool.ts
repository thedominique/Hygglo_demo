import pg from "pg";

export const POOL_MAX = 5;
// Fly developer databases can take up to ~25s to wake; allow headroom.
export const CONNECTION_TIMEOUT_MS = 35_000;
export const STATEMENT_TIMEOUT_MS = 10_000;

export type PoolOptions = { connectionString: string; options?: string };

/** TLS is governed solely by the connection string; certificate validation is never disabled here. */
export function createPool({ connectionString, options }: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: POOL_MAX,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    query_timeout: STATEMENT_TIMEOUT_MS + 2_000,
    idle_in_transaction_session_timeout: 15_000,
    application_name: "demo-api",
    ...(options ? { options } : {}),
  });
  // Idle client errors (e.g. DB restart) must not crash the process.
  pool.on("error", (err) => console.error("pg pool error:", err.message));
  return pool;
}
