import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TOUR_STEPS, TOUR_STORAGE_KEY, INITIAL_TOUR_STATE, backStep, nextStep, parseTourState, pauseTour, resetTour, restartTour, serializeTourState, startTour } from "../lib/demo-tour";

const fresh = parseTourState(null);

test("8-14 compact steps with unique ids and fallbacks", () => {
  assert.ok(TOUR_STEPS.length >= 8 && TOUR_STEPS.length <= 14);
  assert.equal(new Set(TOUR_STEPS.map((s) => s.id)).size, TOUR_STEPS.length);
  for (const s of TOUR_STEPS) { assert.ok(s.fallback && s.targets.length && s.href.startsWith("/")); assert.ok(s.body.length < 260); }
});

test("path matching", () => {
  const byId = (id: string) => TOUR_STEPS.find((s) => s.id === id)!;
  assert.ok(byId("search").match("/") && !byId("search").match("/about"));
  assert.ok(byId("photos").match("/listings/abc"));
  assert.ok(byId("wallet").match("/account") && !byId("wallet").match("/messages"));
  assert.ok(byId("demand").match("/demand") && byId("tests").match("/about/tests") && byId("about").match("/about") && !byId("about").match("/about/tests"));
  assert.ok(byId("profile").targets[0] === '[data-tour="profile-location"]' && byId("tests").targets[0] === "[data-manual-test-checklist]");
  assert.match(byId("tests").body, /Features start collapsed/);
  assert.match(byId("tests").body, /Expand smoothly/);
  assert.match(byId("tests").body, /scrollbar beside the list/);
  assert.ok(byId("note").match("/listings/abc") && !TOUR_STEPS.some((s) => s.id === "messages"));
});

test("start, next, back, finish, pause, resume, restart", () => {
  let s = startTour(fresh);
  assert.deepEqual([s.status, s.step], ["active", 0]);
  s = backStep(s); assert.equal(s.step, 0);
  s = nextStep(nextStep(s)); assert.equal(s.step, 2);
  s = pauseTour(s); assert.deepEqual([s.status, s.step], ["paused", 2]);
  s = startTour(s); assert.deepEqual([s.status, s.step], ["active", 2]);
  for (let i = 0; i < TOUR_STEPS.length; i++) s = nextStep(s);
  assert.equal(s.status, "done");
  s = restartTour(s); assert.deepEqual([s.status, s.step], ["active", 0]);
});

test("persistence is versioned and defensive", () => {
  const s = nextStep(startTour(fresh));
  assert.deepEqual(parseTourState(serializeTourState(s)), s);
  for (const bad of ["", "{", "null", "[]", '{"v":0,"status":"active","step":3}', '{"v":1,"status":"x","step":99}']) {
    const p = parseTourState(bad);
    assert.ok(p.loaded && p.step >= 0 && p.step < TOUR_STEPS.length);
    if (bad.includes('"v":1')) assert.equal(p.status, null);
  }
  assert.equal(parseTourState('{"v":1,"status":"active","step":99}').step, TOUR_STEPS.length - 1);
});

test("reset returns a first-visit state and the store only owns its own key", () => {
  assert.deepEqual(resetTour(), { ...INITIAL_TOUR_STATE, loaded: true });
  const src = readFileSync(new URL("../components/demo-tour.tsx", import.meta.url), "utf8");
  assert.equal(TOUR_STORAGE_KEY, "demo-tour:v1");
  assert.doesNotMatch(src, /localStorage\.clear|sessionStorage\.clear|\.fetch\(|\bfetch\(/);
  assert.equal([...src.matchAll(/localStorage\.(\w+)/g)].every((m) => ["getItem", "setItem", "removeItem"].includes(m[1]!)), true);
});

test("goToStep jumps, activates and clamps; stepBrief is one short sentence", async () => {
  const { goToStep, stepBrief } = await import("../lib/demo-tour");
  assert.deepEqual(goToStep({ ...INITIAL_TOUR_STATE, loaded: true, status: "paused", step: 1 }, 3), { ...INITIAL_TOUR_STATE, loaded: true, status: "active", step: 3 });
  assert.equal(goToStep(INITIAL_TOUR_STATE, 999).step, TOUR_STEPS.length - 1);
  for (const t of TOUR_STEPS) assert.ok(stepBrief(t).length > 0 && stepBrief(t).length <= 110);
});

test("payment step describes the QR phone flow without retired selectors", () => {
  const s = TOUR_STEPS.find((x) => x.id === "swish")!;
  for (const re of [/Sign in; dates return/, /demo number on phones only/, /Pay → scan with your camera/, /Choose outcome → Simulate verification/, /Fail verification: Try again or Cancel/, /Results update automatically/, /Unknown stays recoverable/, /Real BankID test is separate/]) assert.match(s.body, re);
  assert.doesNotMatch(s.body, /BankID, SMS|always|required/i);
  assert.doesNotMatch(s.body, /Successful or Unsuccessful/);
  const create = TOUR_STEPS.find((x) => x.id === "create")!;
  assert.match(create.body, /Date fields ease into place; reduced motion stays still/);
  assert.match(TOUR_STEPS.find((x) => x.id === "wallet")!.body, /Swish for any remainder/);
  assert.ok(s.body.length < 260);
  assert.ok(s.match("/listings/abc") && !s.match("/swish") && !s.targets.some((t) => /Swish test transaction/.test(t)));
});

test("About documents planned message analysis without claiming it exists", () => {
  const page = readFileSync(new URL("../app/about/page.tsx", import.meta.url), "utf8");
  const rec = page.slice(page.indexOf('<section id="recommendations"'));
  const block = rec.slice(rec.indexOf('id="future-message-analysis"'), rec.indexOf("<RecommendationOutcomeStats"));
  for (const re of [/Planned, not implemented/, /explicit consent/, /owner would review/, /search matching/, /recommendation ranking/, /SEO/, /AEO/, /never be republished/, /No ranking or placement is guaranteed/, /completed rental history, not messages/, /Chat is retired/]) assert.match(block, re);
  const s = TOUR_STEPS.find((x) => x.id === "about")!;
  assert.match(s.body, /Message analysis is planned only/);
  assert.match(s.body, /Architecture has a numbered flow/);
  assert.match(s.body, /Performance explains decisions and trade-offs/);
  assert.match(TOUR_STEPS.find((x) => x.id === "photos")!.body, /soft light sweep/);
  assert.ok(s.body.length < 260);
});

test("guide is opt-in: stored active progress restores paused; the menu item opens or resumes it", async () => {
  const { restoreTourState, openTour, tourMenuLabel } = await import("../lib/demo-tour");
  const raw = serializeTourState({ loaded: true, status: "active", step: 3, inviteDismissed: false });
  const r = restoreTourState(raw);
  assert.equal(r.status, "paused"); assert.equal(r.step, 3);
  assert.equal(parseTourState(raw).status, "active", "parse stays a faithful reader");
  for (const bad of [null, "", "{", JSON.stringify({ v: 99, status: "active" }), JSON.stringify({ v: 1, status: "active", step: 1e9 })]) assert.notEqual(restoreTourState(bad).status, "active");
  assert.equal(restoreTourState(JSON.stringify({ v: 1, status: "done", step: 2 })).status, "done");
  assert.match(tourMenuLabel(r), /^Resume test steps · 4\/\d+$/);
  assert.equal(tourMenuLabel(parseTourState(null)), "Test steps");
  assert.deepEqual([openTour(r).status, openTour(r).step], ["active", 3]);
  const act = openTour(r); assert.equal(openTour(act).step, 3, "already active keeps its step");
  assert.deepEqual([openTour(parseTourState(null)).step, openTour({ ...r, status: "done", step: 0 }).step], [0, 0]);
});

test("no unsolicited invitation or floating launcher; nav and mobile menus carry the item", () => {
  const tour = readFileSync(new URL("../components/demo-tour.tsx", import.meta.url), "utf8");
  const nav = readFileSync(new URL("../components/session-nav.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../components/session-nav.module.css", import.meta.url), "utf8");
  assert.doesNotMatch(tour, /Test steps invitation|demo-tour-resume|Dismiss tour invitation/);
  assert.match(tour, /if \(!active\) return null;/);
  assert.ok((nav.match(/<DemoTourMenuItem/g) ?? []).length >= 4, "guest + account dropdowns and both mobile sheet variants");
  assert.match(nav, /aria-label="Menu, test steps"/);
  assert.match(css, /menu-out/); assert.match(css, /prefers-reduced-motion: reduce\) \{[^}]*animation: none/);
});
