import assert from "node:assert/strict";
import test from "node:test";
import { countCases, overallStatus, parseReport, parseReportText, sanitizeError } from "../lib/regression-report";

const base = (cases: unknown[]) => ({ schemaVersion: 1, generatedAt: "2026-11-28T10:00:00Z", source: { commit: "abcdef1234", dirty: true }, environment: { description: "x", viewports: [390] }, suites: [{ id: "u", title: "U", cases }] });

test("missing or malformed reports are unknown, never passed", () => {
  for (const bad of [null, "", "{", "[]", JSON.stringify({ schemaVersion: 2, suites: [] }), JSON.stringify(base([{ name: "a", status: "ok" }]))]) {
    assert.equal(overallStatus(parseReportText(bad)), "unknown");
  }
  assert.equal(overallStatus(parseReport(base([]))), "unknown");
});

test("failures and not-run cases are preserved in the totals", () => {
  const r = parseReport(base([{ name: "a", status: "passed" }, { name: "b", status: "failed", error: "boom" }, { name: "c", status: "not_run" }]))!;
  assert.deepEqual(countCases(r.suites[0]!.cases), { passed: 1, failed: 1, notRun: 1, total: 3 });
  assert.equal(overallStatus(r), "failed");
  assert.equal(overallStatus(parseReport(base([{ name: "a", status: "passed" }, { name: "c", status: "not_run" }]))), "partial");
  assert.equal(overallStatus(parseReport(base([{ name: "a", status: "passed" }]))), "passed");
  assert.equal(r.source.dirty, true);
});

test("errors lose paths and urls", () => {
  assert.equal(sanitizeError("fail at /Users/x/dev/app.ts and http://127.0.0.1:4540/a?q=1"), "fail at [path] and [url]");
});
