import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseReportText } from "../lib/regression-report";
import {
  POLL_IDLE_MS, POLL_LIVE_MS, POLL_STALE_MS, STALE_AFTER_MS, caseCoverage, countCases, filterGroups, fromRecorded, groupByFeature,
  groupSummary, missingCases, parseSnapshot, phaseOf, pollDelay, selectedCase, verdict,
} from "../lib/test-dashboard";

const NOW = Date.parse("2026-11-28T18:00:00.000Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
type C = { id: string; feature: string; featureLabel: string; level: string; name: string; status: string; durationMs: number | null; error: string | null; viewport?: number };
const kase = (id: string, feature: string, status: string, extra: Partial<C> = {}): C => ({
  id, feature, featureLabel: feature === "payments" ? "Payments and Swish" : "Catalogue and search", level: "unit",
  name: `Authored coverage sentence ${id}`, status, durationMs: status === "passed" || status === "failed" ? 120 : null,
  error: status === "failed" ? "Test failed. Inspect the private local output." : null, ...extra,
});
function run(status: string, cases: C[], o: { updatedAgo?: number; stale?: boolean; total?: number } = {}) {
  const updatedAt = iso(o.updatedAgo ?? 2000);
  const t = { total: o.total ?? cases.length, queued: 0, running: 0, passed: 0, failed: 0, not_run: 0 } as Record<string, number>;
  for (const c of cases) t[c.status]!++;
  return {
    id: "11111111-1111-4111-8111-111111111111", seq: 7, status, gitCommit: "a".repeat(40), dirty: false, environment: "local",
    startedAt: iso(600000), updatedAt, finishedAt: status === "running" ? null : updatedAt, cases, stale: o.stale ?? false, totals: t,
  };
}
const body = (latest: unknown, lastFinished: unknown = null) => ({ generatedAt: iso(0), latest, lastFinished });

test("groups actual statuses by feature with recomputed counts", () => {
  const s = parseSnapshot(body(run("running", [
    kase("a", "catalogue", "passed"), kase("b", "catalogue", "running"), kase("c", "payments", "failed"), kase("d", "payments", "queued", { level: "browser", viewport: 390 }),
  ])))!;
  assert.ok(s.latest);
  const groups = groupByFeature(s.latest.cases);
  assert.deepEqual(groups.map((g) => [g.feature, g.status]), [["payments", "failed"], ["catalogue", "running"]]);
  assert.equal(groups[0]!.label, "Payments and Swish");
  assert.match(groups[0]!.description, /Swish/);
  assert.deepEqual(groups[0]!.levels, ["unit", "browser"]);
  assert.deepEqual(countCases(s.latest.cases), { total: 4, queued: 1, running: 1, passed: 1, failed: 1, not_run: 0 });
  assert.equal(groupSummary(groups[1]!, "live"), "1 running · 1 passed of 2");
  assert.equal(groupSummary(groups[1]!, "stale"), "1 last seen running · 1 passed of 2");
  assert.deepEqual(filterGroups(groups, "failed").map((g) => g.feature), ["payments"]);
  assert.deepEqual(filterGroups(groups, "running").map((g) => g.feature), ["payments", "catalogue"]);
  assert.equal(filterGroups(groups, "all").length, 2);
});

test("live vs stale vs interrupted vs finished, with poll cadence", () => {
  const live = parseSnapshot(body(run("running", [kase("a", "catalogue", "running")])))!.latest!;
  assert.equal(phaseOf(live, NOW), "live");
  assert.equal(verdict(live, NOW), "running");
  assert.equal(phaseOf(live, NOW + STALE_AFTER_MS + 1), "stale", "a silent reporter turns stale without a new response");
  const serverStale = parseSnapshot(body(run("running", [kase("a", "catalogue", "running")], { stale: true })))!.latest!;
  assert.equal(verdict(serverStale, NOW), "stale");
  const interrupted = parseSnapshot(body(run("interrupted", [kase("a", "catalogue", "passed"), kase("b", "catalogue", "not_run")])))!.latest!;
  assert.equal(verdict(interrupted, NOW), "interrupted");
  const done = parseSnapshot(body(run("passed", [kase("a", "catalogue", "passed")])))!.latest!;
  assert.equal(phaseOf(done, NOW), "finished");
  assert.equal(verdict(done, NOW), "passed");
  assert.equal(pollDelay("live", true), POLL_LIVE_MS);
  assert.ok(POLL_LIVE_MS >= 3000 && POLL_LIVE_MS <= 5000);
  assert.equal(pollDelay("stale", true), POLL_STALE_MS);
  assert.equal(pollDelay("finished", true), POLL_IDLE_MS);
  assert.equal(pollDelay("live", false), null, "hidden tab never polls");
});

test("never infers pass from missing or unfinished cases", () => {
  const missing = parseSnapshot(body(run("passed", [kase("a", "catalogue", "passed")], { total: 3 })))!.latest!;
  assert.equal(missingCases(missing), 2);
  assert.equal(verdict(missing, NOW), "partial");
  const notRun = parseSnapshot(body(run("passed", [kase("a", "catalogue", "passed"), kase("b", "catalogue", "not_run")])))!.latest!;
  assert.equal(verdict(notRun, NOW), "partial");
  const empty = parseSnapshot(body(run("passed", [])))!.latest!;
  assert.equal(verdict(empty, NOW), "empty");
  const failed = parseSnapshot(body(run("failed", [kase("a", "catalogue", "failed")])))!.latest!;
  assert.equal(verdict(failed, NOW), "failed");
  assert.deepEqual(parseSnapshot(body(null)), { generatedAt: iso(0), latest: null, lastFinished: null });
});

test("malformed or private responses are rejected, not shown", () => {
  assert.equal(parseSnapshot(null), null);
  assert.equal(parseSnapshot({}), null);
  assert.equal(parseSnapshot("<html>"), null);
  assert.equal(parseSnapshot(body(run("running", [kase("a", "catalogue", "sideways")]))), null);
  assert.equal(parseSnapshot(body(run("failed", [kase("a", "catalogue", "failed", { error: "AssertionError at /Users/x/app.ts" })]))), null, "raw errors are not in the contract");
  assert.equal(parseSnapshot(body(run("passed", [kase("a", "catalogue", "passed", { name: "owner@demo.example sees /Users/x" })]))), null);
  assert.equal(parseSnapshot(body({ ...run("passed", [kase("a", "catalogue", "passed")]), stdout: "secret" })), null, "unknown fields rejected");
  const tokenish = parseSnapshot(body(run("passed", [kase("a", "catalogue", "passed", { name: "Token abcdefghijklmnopqrstuvwxyzABCDEF0123456789 leaked" })])))!;
  assert.equal(tokenish.latest!.cases[0]!.name, "Unnamed case (label withheld)");
});

test("recorded regression.json fallback keeps its own statuses and scope", () => {
  const report = parseReportText(readFileSync(new URL("../public/test-results/regression.json", import.meta.url), "utf8"))!;
  const r = fromRecorded(report);
  assert.equal(r.cases.length, 17);
  assert.equal(r.cases.filter((c) => c.level === "unit").length, 3);
  assert.equal(r.cases.filter((c) => c.level === "browser").length, 14);
  assert.equal(phaseOf(r, NOW), "recorded");
  assert.deepEqual(countCases(r.cases), { ...countCases(r.cases), total: 17 });
  const features = groupByFeature(r.cases).map((g) => g.feature).sort();
  assert.deepEqual(features, ["bookings", "catalogue", "listings", "messaging", "payments", "reporting"]);
  assert.ok(r.cases.every((c) => !c.name.startsWith("regression:")));
});

test("case selection is opt-in and resolves fresh details only inside visible expanded groups", () => {
  const first = parseSnapshot(body(run("running", [kase("a", "catalogue", "running"), kase("b", "payments", "failed")])))!.latest!;
  const groups = groupByFeature(first.cases);
  assert.equal(selectedCase(groups, new Set(), "a"), null, "all features start collapsed");
  assert.equal(selectedCase(groups, new Set(["payments"]), "a"), null);
  assert.equal(selectedCase(groups, new Set(["catalogue"]), "a")?.status, "running");
  const next = parseSnapshot(body(run("passed", [kase("a", "catalogue", "passed")])))!.latest!;
  assert.equal(selectedCase(groupByFeature(next.cases), new Set(["catalogue"]), "a")?.status, "passed", "same ID follows polling updates");
  assert.equal(selectedCase(filterGroups(groups, "failed"), new Set(["catalogue"]), "a"), null, "filtered-out case cannot leave stale details");
  assert.equal(selectedCase(groupByFeature(next.cases), new Set(["payments"]), "b"), null, "removed case cannot leave stale details");
  assert.equal(selectedCase(groups, new Set(["catalogue"]), null), null);
});

test("case coverage is explicitly feature and level metadata, not invented individual assertions", () => {
  const c = parseSnapshot(body(run("passed", [kase("a", "payments", "passed", { level: "browser" })])))!.latest!.cases[0]!;
  const copy = caseCoverage(c);
  assert.match(copy, /test-only Swish simulator/);
  assert.match(copy, /Browser coverage: production build in headless Chromium with mocked APIs/);
  assert.ok(!copy.includes(c.name), "does not turn the reported title into an invented assertion description");
  assert.match(caseCoverage({ ...c, feature: "new-feature", featureLabel: "New feature" }), /No description has been written/);
});

test("dashboard exposes accessible compact-list and detail hooks with run-scoped selection", () => {
  const src = readFileSync(new URL("../components/test-dashboard.tsx", import.meta.url), "utf8");
  assert.match(src, /\[expanded, setExpanded\] = useState<Set<string>>\(\(\) => new Set\(\)\)/);
  assert.match(src, /open=\{expanded\.has\(g\.feature\)\}/);
  assert.match(src, /data-test-case-button=\{c\.id\}/);
  assert.match(src, /aria-pressed=\{selectedId === c\.id\}/);
  assert.match(src, /data-test-workspace/);
  assert.match(src, /data-test-case-details aria-labelledby/);
  assert.match(src, /Back to cases/);
  assert.match(src, /focus\(\{ preventScroll: true \}\)/);
  assert.match(src, /key=\{run\.id\}/, "switching runs remounts selection state");
  assert.match(src, /Detailed assertions are not published/);
  assert.doesNotMatch(src, /test: \{LEVEL_HELP\[c\.level\]\}/, "rows do not repeat level help prose");
  const css = readFileSync(new URL("../components/test-dashboard.module.css", import.meta.url), "utf8");
  assert.match(css, /\.workspace \{[^}]*grid-template-columns: minmax\(0, 1\.35fr\) minmax\(0, 0fr\)/, "initial list uses the full width");
  assert.match(css, /\.workspace\[data-has-selection="true"\] \{[^}]*minmax\(0, 1fr\)/, "selection opens the right pane");
  assert.doesNotMatch(src, /detailPlaceholder/, "no blank placeholder panel before selection");
  assert.match(css, /@media \(max-width: 899px\)/);
  assert.match(src, /data-test-feature-reveal data-open=\{open\} inert=\{!open\} aria-hidden=\{!open\}/, "closed content is immediately inert and removed from the accessibility tree");
  assert.doesNotMatch(src, /\shidden=\{!open\}/, "do not display:none the body before it can animate closed");
  assert.match(css, /\.featureReveal \{[^}]*grid-template-rows: 0fr/);
  assert.match(css, /\.featureReveal\[data-open="true"\] \{[^}]*grid-template-rows: 1fr/);
  assert.match(css, /\.featureRevealInner \{ min-height: 0; overflow: hidden/);
  assert.match(css, /\.caseList \{[^}]*scrollbar-gutter: stable; padding: 3px 20px 3px 3px/, "explicit lane also protects cards from overlay scrollbars");
  assert.match(css, /prefers-reduced-motion: reduce[^}]+\}[^}]*\.featureReveal \{ transition: none;/);
  assert.match(css, /\.caseButton \{ min-height: 52px/);
});

test("dashboard client is read-only and never triggers tests", () => {
  const src = readFileSync(new URL("../components/test-dashboard.tsx", import.meta.url), "utf8");
  const fetches = src.match(/fetch\(/g) ?? [];
  assert.equal(fetches.length, 1);
  assert.match(src, /fetch\(TEST_RUNS_URL, \{ signal/);
  assert.match(src, /TEST_RUNS_URL = "\/api\/market\/test-runs"/);
  assert.doesNotMatch(src, /method:|POST|child_process|exec\(|localStorage|sessionStorage/);
  assert.match(src, /AbortController/);
  assert.match(src, /visibilitychange/);
});
