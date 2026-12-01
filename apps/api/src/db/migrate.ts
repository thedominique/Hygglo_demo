import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type pg from "pg";
import { loadDatabaseUrl } from "../config.ts";
import { createPool } from "./pool.ts";

// Resolves to apps/api/migrations from both src/db and dist/db, independent of cwd.
export const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations/", import.meta.url));

// Arbitrary constant key for the migration advisory lock.
const LOCK_KEY = 7_312_001;

const FILE_RE = /^(\d{4}_[a-z0-9_]+)\.sql$/;

export async function runMigrations(pool: pg.Pool, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => FILE_RE.test(f)).sort();
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query("BEGIN");
    // Transaction-scoped lock on the same client: released on COMMIT/ROLLBACK.
    await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const done = new Map<string, string>(
      (await client.query<{ version: string; checksum: string }>("SELECT version, checksum FROM schema_migrations")).rows.map(
        (r) => [r.version, r.checksum],
      ),
    );
    for (const file of files) {
      const version = file.replace(/\.sql$/, "");
      const sql = await readFile(`${dir}/${file}`, "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const prior = done.get(version);
      if (prior !== undefined) {
        if (prior !== checksum) throw new Error(`Migration ${version} was modified after being applied`);
        continue;
      }
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)", [version, checksum]);
      applied.push(version);
    }
    await client.query("COMMIT");
    return applied;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const pool = createPool({ connectionString: loadDatabaseUrl() });
  try {
    const applied = await runMigrations(pool);
    console.log(applied.length ? `applied: ${applied.join(", ")}` : "migrations up to date");
  } catch (err) {
    console.error("migration failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
