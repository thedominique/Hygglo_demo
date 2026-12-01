// Pure view-model helpers for the server-reported automated test run (GET /test-runs). No network, no fake results.
import { TEST_FEATURES, testRunsResponseSchema, type TestRun, type TestRunCase, type TestRunsResponse } from "@demo/contracts";

export type Bucket = "running" | "passed" | "failed" | "notRun";
export const BUCKET_LABELS: Record<Bucket, string> = { running: "Running", passed: "Passed", failed: "Failed", notRun: "Not run" };
export const BUCKET_ORDER: readonly Bucket[] = ["running", "passed", "failed", "notRun"];

/** queued cases have not executed yet, so they count as Not run, never as passed. */
export function bucketOf(status: TestRunCase["status"]): Bucket {
  return status === "running" ? "running" : status === "passed" ? "passed" : status === "failed" ? "failed" : "notRun";
}
export type FeatureGroup = { feature: string; label: string; counts: Record<Bucket, number>; total: number; cases: TestRunCase[] };

const featureOrder = Object.keys(TEST_FEATURES);
export function groupByFeature(cases: readonly TestRunCase[]): FeatureGroup[] {
  const map = new Map<string, FeatureGroup>();
  for (const c of cases) {
    let g = map.get(c.feature);
    if (!g) { g = { feature: c.feature, label: c.featureLabel, counts: { running: 0, passed: 0, failed: 0, notRun: 0 }, total: 0, cases: [] }; map.set(c.feature, g); }
    g.counts[bucketOf(c.status)]++; g.total++; g.cases.push(c);
  }
  const rank = (f: string) => { const i = featureOrder.indexOf(f); return i < 0 ? featureOrder.length : i; };
  return [...map.values()].sort((a, b) => rank(a.feature) - rank(b.feature) || a.label.localeCompare(b.label));
}
export function overallCounts(cases: readonly TestRunCase[]): Record<Bucket, number> {
  const out: Record<Bucket, number> = { running: 0, passed: 0, failed: 0, notRun: 0 };
  for (const c of cases) out[bucketOf(c.status)]++;
  return out;
}
/** A feature is only "all passed" when every case passed; otherwise the most urgent bucket is named. */
export function groupVerdict(g: FeatureGroup): Bucket {
  if (g.counts.failed) return "failed";
  if (g.counts.running) return "running";
  if (g.counts.notRun) return "notRun";
  return "passed";
}
export function shortRevision(run: Pick<TestRun, "gitCommit" | "dirty">): string {
  if (!run.gitCommit) return "revision not recorded";
  return `${run.gitCommit.slice(0, 7)}${run.dirty ? " + uncommitted changes" : run.dirty === false ? "" : ""}`;
}
export function formatTimestamp(iso: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  return new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}
export function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}
export const RUN_STATUS_LABEL: Record<TestRun["status"], string> = { running: "Running", passed: "Passed", failed: "Failed", interrupted: "Interrupted" };

export type ParsedRuns = { ok: true; data: TestRunsResponse } | { ok: false; message: string };
export function parseTestRuns(raw: unknown): ParsedRuns {
  const r = testRunsResponseSchema.safeParse(raw);
  return r.success ? { ok: true, data: r.data } : { ok: false, message: "The server sent a test report in an unexpected format." };
}
/** Run to show: the in-progress run when there is one, else the last finished run. */
export function shownRun(d: TestRunsResponse): TestRun | null { return d.latest ?? d.lastFinished; }
