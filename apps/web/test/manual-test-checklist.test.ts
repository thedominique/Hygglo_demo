import assert from "node:assert/strict";
import { test } from "node:test";
import { MANUAL_CASES, MAX_NOTE, MAX_RUNS, STORAGE_KEY, counts, emptyStore, exportJson, failureStats, hydrate, load, resetRun, save, setNote, setStatus } from "../lib/manual-test-checklist";

const t = (n: number) => new Date(Date.UTC(2026, 10, 28, 10, n));
const id = MANUAL_CASES[0]!.id, id2 = MANUAL_CASES[1]!.id;

test("cases are unique, concise, English and linked", () => {
  assert.ok(MANUAL_CASES.length >= 25 && MANUAL_CASES.length <= 36);
  assert.equal(new Set(MANUAL_CASES.map(c => c.id)).size, MANUAL_CASES.length);
  for (const c of MANUAL_CASES) { assert.ok(c.href.startsWith("/")); assert.ok(c.steps.length < 300 && c.expected.length < 400, c.id); assert.ok(!/chat/i.test(c.title)); }
});
test("fail records timestamp and expected outcome; pass has no fail fields; counts", () => {
  let s = setStatus(emptyStore(t(0)), id, "fail", t(1));
  assert.equal(s.current.results[id]!.at, t(1).toISOString());
  assert.equal(s.current.results[id]!.expected, MANUAL_CASES[0]!.expected);
  s = setStatus(s, id2, "pass", t(2));
  assert.deepEqual(counts(s.current), { pass: 1, fail: 1, notrun: MANUAL_CASES.length - 2, total: MANUAL_CASES.length });
  assert.equal(setStatus(s, "nope", "pass"), s);
});
test("notes are plain text, control chars stripped, capped at 1000, only on fail", () => {
  let s = setStatus(emptyStore(t(0)), id, "fail", t(1));
  s = setNote(s, id, "<img src=x onerror=alert(1)>\u0000" + "a".repeat(2000));
  const n = s.current.results[id]!.note!;
  assert.equal(n.length, MAX_NOTE); assert.ok(n.startsWith("<img") && !n.includes("\u0000"));
  assert.equal(setNote(setStatus(s, id, "pass", t(3)), id, "x").current.results[id]!.note, undefined);
});
test("reset archives unfinished run, clears current, keeps failures", () => {
  let s = setNote(setStatus(emptyStore(t(0)), id, "fail", t(1)), id, "broken");
  s = resetRun(s, t(5));
  assert.equal(s.history.length, 1); assert.equal(s.history[0]!.results[id]!.note, "broken");
  assert.equal(counts(s.current).notrun, MANUAL_CASES.length);
  assert.notEqual(s.current.id, s.history[0]!.id);
});
test("recurring needs two distinct runs; repeated toggles do not count", () => {
  let s = emptyStore(t(0));
  for (let i = 0; i < 4; i++) { s = setStatus(s, id, "fail", t(1 + i)); s = setStatus(s, id, "pass", t(9)); }
  s = setStatus(s, id, "fail", t(10));
  assert.equal(failureStats(s)[0]!.failedRuns, 1); assert.equal(failureStats(s)[0]!.recurring, false);
  s = resetRun(s, t(11)); s = setStatus(s, id, "fail", t(12));
  const f = failureStats(s)[0]!; assert.equal(f.failedRuns, 2); assert.ok(f.recurring);
});
test("malformed storage never throws and yields a safe store", () => {
  for (const raw of ["{", "null", "[]", "\"x\"", "{\"v\":2}", "{\"v\":1}", "{\"v\":1,\"current\":{\"id\":1}}", null]) {
    const r = hydrate(raw, t(0)); assert.equal(r.store.v, 1); assert.equal(counts(r.store.current).notrun, MANUAL_CASES.length);
  }
  assert.equal(hydrate("{", t(0)).issue, "corrupt"); assert.equal(hydrate("{\"v\":2}", t(0)).issue, "version");
  const bad = JSON.stringify({ v: 1, current: { id: "a", startedAt: t(0).toISOString(), results: { [id]: { status: "fail", at: "garbage" }, [id2]: { status: "pass", at: t(1).toISOString() }, zzz: { status: "pass", at: t(1).toISOString() }, x: 5 } }, history: [5, { id: "h", startedAt: "bad" }] });
  const r = hydrate(bad, t(0));
  assert.deepEqual(Object.keys(r.store.current.results), [id2]); assert.equal(r.store.history.length, 0);
});
test("history cap is explicit, never silent", () => {
  let s = emptyStore(t(0));
  for (let i = 0; i < MAX_RUNS + 3; i++) s = resetRun(setStatus(s, id, "fail", t(1)), t(2));
  assert.equal(s.history.length, MAX_RUNS); assert.equal(s.droppedRuns, 3);
  assert.equal(hydrate(JSON.stringify(s), t(0)).store.droppedRuns, 3);
  assert.equal(JSON.parse(exportJson(s)).droppedRuns, 3);
});
test("save/load report storage failure honestly and roundtrip", () => {
  const mem = new Map<string, string>(); const ok = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  const s = setStatus(emptyStore(t(0)), id, "pass", t(1));
  assert.equal(save(ok, s).ok, true); assert.equal(load(ok, t(2)).store.current.results[id]!.status, "pass"); assert.ok(mem.has(STORAGE_KEY));
  const full = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
  assert.equal(save(full, s).ok, false); assert.equal(save(null, s).ok, false);
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => {} };
  const l = load(broken, t(0)); assert.equal(l.readable, false); assert.equal(l.store.history.length, 0);
});
test("export has no secrets and is valid JSON", () => {
  const j = JSON.parse(exportJson(setStatus(emptyStore(t(0)), id, "fail", t(1)), t(3)));
  assert.equal(j.kind, "manual-test-checklist"); assert.deepEqual(Object.keys(j).sort(), ["current", "droppedRuns", "exportedAt", "history", "kind", "maxRuns", "recurringFailures"]);
});

test("checkout cases cover the QR flow and drop the desktop outcome selector", () => {
  const by = (i: string) => MANUAL_CASES.find((c) => c.id === i)!;
  assert.match(by("checkout-balance").expected, /Pay with wallet \+ Swish/); assert.match(by("checkout-balance").expected, /QR charges only the remainder/); assert.match(by("checkout-balance").expected, /no Successful\/Unsuccessful selector/i);
  assert.match(by("checkout-qr-pay").expected, /digits only/); assert.match(by("checkout-qr-pay").expected, /never stored or sent/); assert.match(by("checkout-qr-pay").steps, /Open simulator on this device/);
  assert.match(by("checkout-qr-result").steps, /Simulate verification/); assert.match(by("checkout-qr-pay").expected, /not real identity verification/);
  assert.match(by("checkout-qr-result").steps, /Successful payment/); assert.match(by("checkout-qr-result").steps, /Failed payment/); assert.match(by("checkout-qr-result").steps, /side by side/); assert.match(by("checkout-qr-result").expected, /never paid/);
  assert.doesNotMatch(by("checkout-note").expected, /only for you and the owner/);
});
