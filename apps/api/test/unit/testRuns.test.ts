import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import express from "express";
import request from "supertest";
import type pg from "pg";
import { TEST_FEATURES, publicTestCaseName, testRunSnapshotSchema, testRunsResponseSchema, type TestRunSnapshot } from "@demo/contracts";
import { createTestRunsRouter, publicTestRun, postgresTestRunStore, reconcileTestRuns, validateTestRun, type TestRunStore } from "../../src/testRuns.ts";
const now = Date.parse("2026-11-28T12:00:00.000Z");
const iso = (n = 0) => new Date(now + n).toISOString();
const fixture = (): TestRunSnapshot => ({ id: randomUUID(), seq: 0, status: "running", gitCommit: "a".repeat(40), dirty: false, environment: "local", startedAt: iso(), updatedAt: iso(), finishedAt: null, cases: [{ id: "booking_abcdef123456", feature: "bookings", featureLabel: TEST_FEATURES.bookings, level: "unit", name: publicTestCaseName("booking", 1), status: "queued", durationMs: null, error: null }] });
function setup(key: string | undefined = "k".repeat(40)) {
  let rows: TestRunSnapshot[] = [];
  const store: TestRunStore = { async read() { return rows; }, async write(run, time) { rows = reconcileTestRuns(rows, run, time); } };
  const app = express(); app.use("/v1/test-runs", createTestRunsRouter({} as pg.Pool, key, store, () => now));
  return app;
}
test("report ingestion is disabled without a separate long key and does not accept browser auth", async () => {
  for (const key of ["", "short"]) assert.equal((await request(setup(key)).post("/v1/test-runs").send(fixture())).status, 503);
  const app = setup();
  for (const header of [{}, { "X-Test-Report-Key": "bad" }, { "X-Demo-Api-Key": "k".repeat(40) }, { Authorization: `Bearer ${"k".repeat(40)}` }]) assert.equal((await request(app).post("/v1/test-runs").set(header).send(fixture())).status, 401);
});
test("public reads return real ongoing progress and latest finished report with derived counts", async () => {
  const app = setup(), run = fixture();
  assert.equal((await request(app).get("/v1/test-runs")).body.latest, null);
  const send = (r: TestRunSnapshot) => request(app).post("/v1/test-runs").set("X-Test-Report-Key", "k".repeat(40)).send(r);
  assert.equal((await send(run)).status, 202);
  run.seq++; run.cases[0]!.status = "running";
  assert.equal((await send(run)).status, 202);
  let read = await request(app).get("/v1/test-runs");
  assert.equal(read.headers["cache-control"], "no-store");
  assert.equal(read.body.latest.totals.running, 1); assert.equal(read.body.lastFinished, null);
  run.seq++; run.status = "passed"; run.finishedAt = iso(); run.cases[0]!.status = "passed"; run.cases[0]!.durationMs = 12;
  assert.equal((await send(run)).status, 202);
  read = await request(app).get("/v1/test-runs");
  assert.equal(testRunsResponseSchema.safeParse(read.body).success, true);
  assert.equal(read.body.lastFinished.totals.passed, 1);
  assert.equal((await request(app).get("/v1/test-runs?path=secret")).status, 400);
});
test("strict byte, case, string and safe public fixture limits reject paths, user names and raw assertion errors", async () => {
  const app = setup();
  const invalid: object[] = [
    { ...fixture(), output: "private output" },
    { ...fixture(), cases: Array.from({ length: 2001 }, () => fixture().cases[0]) },
    { ...fixture(), cases: [{ ...fixture().cases[0], name: "Private person information" }] },
    { ...fixture(), cases: [{ ...fixture().cases[0], error: "secret assertion payload" }] },
    { ...fixture(), cases: [{ ...fixture().cases[0], featureLabel: "Wrong label" }] },
    { ...fixture(), cases: [{ ...fixture().cases[0], id: "../../private-file" }] },
    { ...fixture(), cases: [{ ...fixture().cases[0], id: "booking_private_name_abcdef123456" }] },
    { ...fixture(), cases: [{ ...fixture().cases[0], name: "x".repeat(181) }] },
  ];
  for (const input of invalid) assert.equal((await request(app).post("/v1/test-runs").set("X-Test-Report-Key", "k".repeat(40)).send(input)).status, 400);
  const large = await request(app).post("/v1/test-runs").set("X-Test-Report-Key", "k".repeat(40)).send({ giant: "x".repeat(800000) });
  assert.equal(large.status, 413); assert.doesNotMatch(JSON.stringify(large.body), /xxxx/);
});
test("duplicate sequence is idempotent only for the same snapshot; terminal reports cannot reopen", () => {
  const run = validateTestRun(fixture(), now); let rows = reconcileTestRuns([], run, now);
  assert.deepEqual(reconcileTestRuns(rows, structuredClone(run), now), rows);
  assert.throws(() => reconcileTestRuns(rows, { ...run, cases: [] }, now));
  const next = structuredClone(run); next.seq = 1; next.cases[0]!.status = "passed"; next.status = "passed"; next.finishedAt = iso();
  rows = reconcileTestRuns(rows, validateTestRun(next, now), now);
  assert.throws(() => reconcileTestRuns(rows, { ...run, seq: 2 }, now));
  assert.throws(() => reconcileTestRuns(rows, run, now));
  assert.deepEqual(reconcileTestRuns(rows, structuredClone(next), now), rows);
});
test("case transitions preserve metadata and terminal results, and unfinished cases cannot imply success", () => {
  const run = fixture();
  for (const changed of [
    { ...run, seq: 1, gitCommit: "b".repeat(40) }, { ...run, seq: 1, cases: [] },
    { ...run, seq: 1, cases: [{ ...run.cases[0]!, level: "browser" as const }] },
  ]) assert.throws(() => reconcileTestRuns([run], changed, now));
  for (const changed of [
    { ...run, status: "passed", finishedAt: iso() },
    { ...run, status: "passed", cases: [], finishedAt: iso() },
    { ...run, updatedAt: iso(-1) }, { ...run, updatedAt: iso(60000) },
  ]) assert.throws(() => validateTestRun(changed, now));
  const running = structuredClone(run); running.cases[0]!.status = "running";
  assert.throws(() => reconcileTestRuns([running], { ...run, seq: 1 }, now));
  const passed = structuredClone(run); passed.cases[0]!.status = "passed";
  assert.throws(() => reconcileTestRuns([passed], { ...run, seq: 1 }, now));
  assert.equal(testRunSnapshotSchema.safeParse({ ...run, finishedAt: iso() }).success, false);
});
test("stale heartbeat is explicit, abandoned cases become interrupted not passed, retention is bounded", () => {
  const old = fixture(); old.startedAt = iso(-120000); old.updatedAt = iso(-61000);
  assert.equal(publicTestRun(old, now).stale, true);
  const rows = reconcileTestRuns([old], fixture(), now);
  const retired = rows.find(r => r.id === old.id)!;
  assert.equal(retired.status, "interrupted"); assert.equal(retired.cases[0]!.status, "not_run");
  assert.equal(retired.finishedAt, old.updatedAt);
  assert.throws(() => reconcileTestRuns([fixture(), fixture()], fixture(), now));
  const completed = Array.from({ length: 12 }, (_, i) => { const r = fixture(); r.status = "passed"; r.cases[0]!.status = "passed"; r.finishedAt = r.updatedAt; r.startedAt = iso(-i); return r; });
  assert.equal(reconcileTestRuns(completed, fixture(), now).length, 11);
  assert.throws(() => reconcileTestRuns([], { ...fixture(), seq: 8 }, now));
});
test("report acquisition expires, releases late clients and bounds unresolved waiters", async () => {
  let settle!: (client: pg.PoolClient) => void, calls = 0, releases = 0;
  const pool = { connect() { calls++; return new Promise<pg.PoolClient>(resolve => { settle = resolve; }); } } as unknown as pg.Pool;
  const store = postgresTestRunStore(pool), start = Date.now();
  await assert.rejects(store.read(), /temporarily unavailable/);
  assert.ok(Date.now() - start < 800);
  await assert.rejects(store.read(), /temporarily unavailable/);
  assert.equal(calls, 1);
  settle({ release() { releases++; } } as unknown as pg.PoolClient);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(releases, 1);
});
test("report queries apply local deadlines and discard broken connections without leaking database errors", async () => {
  const texts: string[] = []; let discarded = false;
  const client = { async query(config: pg.QueryConfig & { query_timeout: number }) {
    texts.push(config.text); assert.ok(config.query_timeout > 0 && config.query_timeout <= 2000);
    if (config.text.startsWith("SELECT snapshot")) throw new Error("private database assertion payload");
    return { rows: [] };
  }, release(value: boolean) { discarded = value; } };
  const store = postgresTestRunStore({ async connect() { return client; } } as unknown as pg.Pool);
  await assert.rejects(store.read(), error => { assert.doesNotMatch(String(error), /private database/); return true; });
  assert.ok(texts.includes("SET LOCAL lock_timeout='1000ms'"));
  assert.ok(texts.includes("SET LOCAL statement_timeout='1500ms'"));
  assert.equal(discarded, true);
});
test("concurrent public polling can transiently reject report writes without changing their metadata", async () => {
  let unblock!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const client = { async query(config: pg.QueryConfig) { if (config.text.startsWith("SELECT snapshot")) { entered(); await gate; } return { rows: [] }; }, release() {} };
  const pool = { async connect() { return client; } } as unknown as pg.Pool;
  const app = express(); app.use("/v1/test-runs", createTestRunsRouter(pool, "k".repeat(40), undefined, () => now));
  const reading = request(app).get("/v1/test-runs").then(response => response.status);
  await ready;
  const run = fixture();
  const send = () => request(app).post("/v1/test-runs").set("X-Test-Report-Key", "k".repeat(40)).send(run);
  try {
    const busy = await send(); assert.equal(busy.status, 503); assert.equal(busy.body.error.code, "invalid_report");
  } finally { unblock(); }
  assert.equal(await reading, 200);
  assert.equal((await send()).status, 202);
});
