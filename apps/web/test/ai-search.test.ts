import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAssistResponse, sanitizeAssistFilters, filterChips } from "../lib/ai-search";

const f = { q: "tent", category: "outdoor", city: "stockholm", startDate: "2026-12-12", endDate: "2026-12-14" };
const known = { categories: ["outdoor"], cities: ["Stockholm"], today: "2026-11-27" };
test("parses valid response and rejects malformed", () => {
  assert.ok(parseAssistResponse({ mode: "rules", message: "hi", filters: f, missing: [], notice: "n" }));
  assert.equal(parseAssistResponse({ mode: "x", message: "hi", filters: f, missing: [], notice: "n" }), null);
  assert.equal(parseAssistResponse({ mode: "ai", message: "hi", filters: f, missing: ["bad"], notice: "n" }), null);
  assert.equal(parseAssistResponse({ mode: "ai", message: "hi", filters: { ...f, extra: 1 }, missing: [], notice: "n" }), null);
  assert.equal(parseAssistResponse(null), null);
});
test("sanitize normalises city and drops unknown values and bad dates", () => {
  assert.deepEqual(sanitizeAssistFilters(f, known).filters, { ...f, city: "Stockholm" });
  const bad = sanitizeAssistFilters({ ...f, category: "nope", city: "Atlantis", startDate: "2026-11-01" }, known);
  assert.equal(bad.filters.category, ""); assert.equal(bad.filters.city, ""); assert.equal(bad.filters.startDate, "");
  assert.equal(bad.issues.length, 3);
  assert.equal(sanitizeAssistFilters({ ...f, endDate: "" }, known).filters.startDate, "");
});
test("chips reflect filters", () => {
  assert.equal(filterChips({ ...f, category: "", city: "" }, (s) => s).length, 2);
});
test("rules mode is explained in the info tip, not a visible banner", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../components/ai-search-dialog.tsx", import.meta.url), "utf8");
  assert.match(src, /rule-based, not AI/);
  assert.doesNotMatch(src, /demoNotice|fallbackNotice|Chat is not saved\. Results/);
  assert.doesNotMatch(src, /powered by|AI-generated|GPT|model-generated/i);
});
