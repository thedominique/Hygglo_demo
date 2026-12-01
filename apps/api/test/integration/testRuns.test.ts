import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { TEST_FEATURES, publicTestCaseName, type TestRunSnapshot } from "@demo/contracts";
import { runMigrations } from "../../src/db/migrate.ts";
import { postgresTestRunStore, validateTestRun } from "../../src/testRuns.ts";

// Only random-schema fixtures. Never insert marketplace users, payments or live provider calls.
const url = process.env.TEST_DATABASE_URL;
describe("public test reports in isolated PostgreSQL", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_reports_${randomBytes(6).toString("hex")}`;
  let pool: pg.Pool, admin: pg.Pool;
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new pg.Pool({ connectionString: url!, max: 3, options: `-c search_path=${schema}` });
    await runMigrations(pool);
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  const fixture = (): TestRunSnapshot => { const time = new Date().toISOString(); return { id: randomUUID(), seq: 0, status: "running", gitCommit: null, dirty: null, environment: "local", startedAt: time, updatedAt: time, finishedAt: null, cases: [{ id: "reporting_123456abcdef", feature: "reporting", featureLabel: TEST_FEATURES.reporting, level: "integration", name: publicTestCaseName("reporting", 1), status: "running", durationMs: null, error: null }] }; };
  test("migration persists monotonic snapshots and JSONB reordered keys remain idempotent", async () => {
    const store = postgresTestRunStore(pool), run = fixture();
    await store.write(validateTestRun(run), Date.now());
    await store.write(structuredClone(run), Date.now());
    run.seq = 1; run.status = "passed"; run.updatedAt = new Date().toISOString(); run.finishedAt = run.updatedAt; run.cases[0]!.status = "passed"; run.cases[0]!.durationMs = 4;
    await store.write(validateTestRun(run), Date.now());
    await store.write(structuredClone(run), Date.now());
    assert.deepEqual((await store.read()).find(r => r.id === run.id), run);
    await assert.rejects(store.write({ ...run, seq: 2, status: "running", finishedAt: null }, Date.now()));
    assert.equal((await store.read()).find(r => r.id === run.id)!.status, "passed");
  });
  test("advisory contention is bounded and does not retain the payment-pool connection", async () => {
    const lock = await pool.connect(); await lock.query("BEGIN"); await lock.query("SELECT pg_advisory_xact_lock(1488276401)");
    const store = postgresTestRunStore(pool), start = Date.now();
    try { await assert.rejects(store.write(fixture(), Date.now()), /temporarily unavailable/); assert.ok(Date.now() - start < 2500); }
    finally { await lock.query("ROLLBACK"); lock.release(); }
    await store.write(fixture(), Date.now());
    assert.ok((await store.read()).length > 0);
  });
  test("completed history retention is at most ten plus two active reports", async () => {
    await pool.query("DELETE FROM test_runs");
    const store = postgresTestRunStore(pool);
    for (let i = 0; i < 13; i++) {
      const run = fixture(); await store.write(run, Date.now());
      run.seq++; run.status = "passed"; run.finishedAt = run.updatedAt; run.cases[0]!.status = "passed";
      await store.write(run, Date.now());
    }
    assert.equal((await store.read()).length, 10);
    const one = fixture(), two = fixture();
    await store.write(one, Date.now()); await store.write(two, Date.now());
    assert.equal((await store.read()).length, 12);
    await assert.rejects(store.write(fixture(), Date.now()), /Too many active/);
    assert.equal((await store.read()).length, 12);
  });
});
