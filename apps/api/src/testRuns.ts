import { timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Router, json, type ErrorRequestHandler } from "express";
import type pg from "pg";
import { TEST_FEATURES, TEST_CHECKS, TEST_RUN_MAX_BYTES, publicTestCaseName, testRunSnapshotSchema, type TestRunSnapshot, type TestRun, type TestRunsResponse } from "@demo/contracts";

const STALE_MS = 60000;
class ReportError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const fail = (message: string): never => { throw new ReportError(409, message); };
export function publicTestRun(snapshot: TestRunSnapshot, now = Date.now()): TestRun {
  const totals = { total: snapshot.cases.length, queued: 0, running: 0, passed: 0, failed: 0, not_run: 0 };
  for (const c of snapshot.cases) totals[c.status]++;
  return { ...snapshot, totals, stale: snapshot.status === "running" && now - Date.parse(snapshot.updatedAt) > STALE_MS };
}
export function validateTestRun(input: unknown, now = Date.now()): TestRunSnapshot {
  if (Buffer.byteLength(JSON.stringify(input) ?? "") > TEST_RUN_MAX_BYTES) throw new ReportError(413, "Report is too large.");
  const parsed = testRunSnapshotSchema.safeParse(input);
  if (!parsed.success) throw new ReportError(400, "Invalid fixture report.");
  const run = parsed.data;
  if (Date.parse(run.updatedAt) > now + 30000 || Date.parse(run.startedAt) < now - 86400000) throw new ReportError(400, "Invalid report time.");
  for (const c of run.cases) {
    // An authenticated publisher still cannot expose runtime titles or user data.
    const check = c.id.split("_")[0] as keyof typeof TEST_CHECKS;
    const ordinal = Number(c.name.match(/ — case ([1-9][0-9]{0,3})$/)?.[1]);
    const known = Object.hasOwn(TEST_CHECKS, check) ? TEST_CHECKS[check] : null;
    if (!known || !new RegExp(`^${check}_[0-9a-f]{12}$`).test(c.id) || ordinal > 2000 || c.feature !== known.feature || c.featureLabel !== TEST_FEATURES[known.feature] || c.name !== publicTestCaseName(check, ordinal))
      throw new ReportError(400, "Use only public fixture identifiers.");
    if ((c.status === "passed" && c.error !== null) || (c.status === "failed" && c.error === null)) throw new ReportError(400, "Invalid case outcome.");
  }
  if (run.status !== "running") {
    if (run.cases.some(c => c.status === "running" || c.status === "queued")) throw new ReportError(400, "Finalize unfinished cases as not run.");
    const derived = run.cases.some(c => c.status === "failed") ? "failed" : !run.cases.length || run.cases.some(c => c.status === "not_run") ? "interrupted" : "passed";
    if (derived !== run.status) throw new ReportError(400, "Run outcome must match actual cases.");
  }
  return run;
}
/** Pure state machine shared by PostgreSQL storage and isolated tests. At most 2 active + 10 completed. */
export function reconcileTestRuns(rows: TestRunSnapshot[], next: TestRunSnapshot, now = Date.now()): TestRunSnapshot[] {
  const prior = rows.find(r => r.id === next.id);
  if (prior) {
    if (next.seq === prior.seq && isDeepStrictEqual(next, prior)) return rows;
    if (prior.status !== "running" || next.seq <= prior.seq) fail("Report is terminal or out of order.");
    if (next.startedAt !== prior.startedAt || next.gitCommit !== prior.gitCommit || next.dirty !== prior.dirty || Date.parse(next.updatedAt) < Date.parse(prior.updatedAt)) fail("Run metadata changed.");
    const cases = new Map(next.cases.map(c => [c.id, c]));
    for (const c of prior.cases) {
      const n = cases.get(c.id);
      if (!n || n.feature !== c.feature || n.featureLabel !== c.featureLabel || n.name !== c.name || n.level !== c.level || n.viewport !== c.viewport) fail("Case metadata changed.");
      if (["passed", "failed", "not_run"].includes(c.status) && !isDeepStrictEqual(c, n)) fail("Case outcome is terminal.");
      if (c.status === "running" && n?.status === "queued") fail("Case cannot return to queued.");
    }
  } else if (next.seq !== 0 || next.status !== "running" || now - Date.parse(next.startedAt) > 300000) fail("Start a new report with sequence zero.");
  const others = rows.filter(r => r.id !== next.id).map(r => {
    if (r.status !== "running" || now - Date.parse(r.updatedAt) <= STALE_MS) return r;
    // Retire a genuinely abandoned heartbeat; never infer success from missing events.
    const cases = r.cases.map(c => ["queued", "running"].includes(c.status) ? { ...c, status: "not_run" as const, error: "Test process stopped before reporting a result." as const } : c);
    return { ...r, cases, status: cases.some(c => c.status === "failed") ? "failed" as const : "interrupted" as const, finishedAt: r.updatedAt };
  });
  const all = [...others, next];
  const active = all.filter(r => r.status === "running");
  if (active.length > 2) fail("Too many active reports.");
  return [...active, ...all.filter(r => r.status !== "running").sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 10)];
}
export interface TestRunStore {
  read(): Promise<TestRunSnapshot[]>;
  write(run: TestRunSnapshot, now: number): Promise<void>;
}
export function postgresTestRunStore(pool: pg.Pool): TestRunStore {
  // Reporting may hold at most one payment-pool connection or unresolved acquisition.
  let active = false, acquiring = false;
  async function transaction<T>(readOnly: boolean, action: (query: <R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]) => Promise<pg.QueryResult<R>>) => Promise<T>): Promise<T> {
    if (active || acquiring) throw new ReportError(503, "Test reporting is temporarily unavailable.");
    active = true; acquiring = true;
    let client: pg.PoolClient | undefined, expired = false, discard = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = pool.connect().then(c => { if (expired) { c.release(); throw new Error("Report connection deadline"); } return c; }).finally(() => { acquiring = false; });
    try {
      client = await Promise.race([pending, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { expired = true; reject(new Error("Report connection deadline")); }, 300); })]);
      clearTimeout(timer);
      const deadline = Date.now() + 2000;
      const query = <R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]) => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error("Report transaction deadline");
        return client!.query<R>({ text, values, query_timeout: Math.min(2000, remaining) } as pg.QueryConfig & { query_timeout: number });
      };
      await query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
      await query("SET LOCAL statement_timeout='1500ms'");
      await query("SET LOCAL lock_timeout='1000ms'");
      await query("SET LOCAL idle_in_transaction_session_timeout='3s'");
      const result = await action(query);
      await query("COMMIT");
      return result;
    } catch (error) {
      // Discard instead of waiting on an unbounded rollback after a timeout.
      discard = true;
      if (error instanceof ReportError) throw error;
      throw new ReportError(503, "Test reporting is temporarily unavailable.");
    } finally { clearTimeout(timer); client?.release(discard); active = false; }
  }
  return {
    read() { return transaction(true, async query => (await query<{ snapshot: TestRunSnapshot }>("SELECT snapshot FROM test_runs ORDER BY started_at DESC LIMIT 12")).rows.map(r => r.snapshot)); },
    write(run, now) { return transaction(false, async query => {
      await query("SELECT pg_advisory_xact_lock(1488276401)");
      const rows = (await query<{ snapshot: TestRunSnapshot }>("SELECT snapshot FROM test_runs ORDER BY started_at DESC LIMIT 12 FOR UPDATE")).rows.map(r => r.snapshot);
      const updated = reconcileTestRuns(rows, run, now);
      for (const snapshot of updated) await query(`INSERT INTO test_runs(id,seq,started_at,updated_at,status,snapshot) VALUES($1,$2,$3,$4,$5,$6::jsonb)
        ON CONFLICT(id) DO UPDATE SET seq=EXCLUDED.seq,updated_at=EXCLUDED.updated_at,status=EXCLUDED.status,snapshot=EXCLUDED.snapshot`,
      [snapshot.id, snapshot.seq, snapshot.startedAt, snapshot.updatedAt, snapshot.status, JSON.stringify(snapshot)]);
      await query("DELETE FROM test_runs WHERE NOT (id = ANY($1::uuid[]))", [updated.map(r => r.id)]);
    }); },
  };
}
export function createTestRunsRouter(pool: pg.Pool, key: string | undefined, store: TestRunStore = postgresTestRunStore(pool), clock = Date.now) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/", async (req, res) => {
    if (Object.keys(req.query).length) { res.status(400).json({ error: { code: "invalid_request", message: "No query parameters supported." } }); return; }
    const rows = (await store.read()).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const ongoing = rows.find(r => r.status === "running");
    const finished = rows.find(r => r.status !== "running");
    const result: TestRunsResponse = { generatedAt: new Date(clock()).toISOString(), latest: ongoing ? publicTestRun(ongoing, clock()) : finished ? publicTestRun(finished, clock()) : null, lastFinished: finished ? publicTestRun(finished, clock()) : null };
    res.json(result);
  });
  router.post("/", (req, res, next) => {
    if (!key || key.length < 32) { res.status(503).json({ error: { code: "reporting_disabled", message: "Report ingestion is disabled." } }); return; }
    const supplied = req.headers["x-test-report-key"];
    const expected = Buffer.from(key), candidate = Buffer.from(typeof supplied === "string" ? supplied : "");
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) { res.status(401).json({ error: { code: "unauthorized", message: "Invalid report credentials." } }); return; }
    next();
  }, json({ limit: TEST_RUN_MAX_BYTES, strict: true }), async (req, res) => {
    if (Object.keys(req.query).length) throw new ReportError(400, "No query parameters supported.");
    const run = validateTestRun(req.body, clock());
    await store.write(run, clock());
    res.status(202).json({ accepted: true, id: run.id, seq: run.seq });
  });
  const errors: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (error instanceof ReportError) { res.status(error.status).json({ error: { code: "invalid_report", message: error.message } }); return; }
    const type = (error as { type?: string } | null)?.type;
    if (type === "entity.too.large" || type === "entity.parse.failed") { res.status(type === "entity.too.large" ? 413 : 400).json({ error: { code: "invalid_report", message: "Invalid bounded JSON report." } }); return; }
    next(error);
  };
  router.use(errors);
  return router;
}
