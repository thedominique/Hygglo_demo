import test from "node:test";
import assert from "node:assert/strict";
import { NATIVE_TEST_STEPS as S, INITIAL_GUIDE_STATE, parseGuideState, serializeGuideState, startGuide, nextGuideStep, backGuideStep, goToGuideStep, minimiseGuide, resumeGuide, resetGuide, stepAction } from "../src/lib/nativeTestSteps";

const valid = new Set(["catalogue", "create", "account", "demand", "tests", "about", "wanted", "requests"]);
const loaded = { ...INITIAL_GUIDE_STATE, loaded: true };
test("step ids are unique and routes are real, id-free native routes", () => {
  assert.equal(new Set(S.map(s => s.id)).size, S.length);
  for (const s of S) { assert.ok(valid.has(s.open.name), s.id); assert.ok(!("id" in s.open), s.id); assert.ok(s.title && s.body); }
});
test("covers the required areas", () => {
  for (const id of ["dates", "message", "waiting", "wallet", "photos", "manual", "integrations", "create", "demand", "tests", "about"]) assert.ok(S.some(s => s.id === id), id);
});
test("progress next/back clamps and finishes", () => {
  let g = startGuide(loaded);
  assert.equal(g.status, "active");
  assert.equal(backGuideStep(g).step, 0);
  for (let i = 0; i < S.length - 1; i++) g = nextGuideStep(g);
  assert.equal(g.step, S.length - 1);
  g = nextGuideStep(g);
  assert.deepEqual([g.status, g.step], ["done", 0]);
  assert.equal(goToGuideStep(g, 999).step, S.length - 1);
  assert.equal(goToGuideStep(g, -4).step, 0);
});
test("minimise and resume keep the step; start resumes a minimised guide", () => {
  const g = minimiseGuide(goToGuideStep(loaded, 4));
  assert.deepEqual([g.status, g.step], ["minimised", 4]);
  assert.equal(startGuide(g).step, 4);
  assert.deepEqual([resumeGuide(g).status, resumeGuide(g).step], ["active", 4]);
});
test("persistence round-trips and parses defensively", () => {
  const g = goToGuideStep(loaded, 5);
  assert.deepEqual(parseGuideState(serializeGuideState(g)), g);
  for (const bad of [null, "", "{", "null", "[]", '{"v":99,"status":"active","step":3}', '"x"']) assert.deepEqual(parseGuideState(bad), resetGuide(), String(bad));
  assert.deepEqual(parseGuideState('{"v":1,"status":"weird","step":"x"}'), { loaded: true, status: null, step: 0 });
  assert.equal(parseGuideState('{"v":1,"status":"active","step":1e9}').step, S.length - 1);
  assert.equal(parseGuideState('{"v":1,"status":"active","step":-5}').step, 0);
});
test("reset returns first-run state", () => {
  assert.deepEqual(resetGuide(), { loaded: true, status: null, step: 0 });
});
test("listing steps never invent an id", () => {
  const dates = S.find(s => s.id === "dates")!;
  const a = stepAction(dates, { name: "account" });
  assert.equal(a.kind, "need-listing");
  assert.equal(stepAction(dates, { name: "listing", id: "abc" }).kind, "here");
  const search = stepAction(S[0], { name: "about" });
  assert.deepEqual(search, { kind: "open", route: { name: "catalogue" } });
});
