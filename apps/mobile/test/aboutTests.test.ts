import assert from "node:assert/strict";
import { test } from "node:test";
import { ABOUT_LINKS, ABOUT_SECTIONS, isAllowedAboutUrl } from "../src/lib/aboutContent";
import { demandPath, diagnosticLines, groupStatus, parseDemand, plural } from "../src/lib/demandView";
import { CHECKLIST_GROUPS, MANUAL_CASES, counts, emptyStore, exportJson, failureStats, hydrate, resetRun, serialize, setNote, setStatus } from "../src/lib/manualChecklist";
import { bucketOf, groupByFeature, groupVerdict, overallCounts, parseTestRuns, shortRevision, shownRun } from "../src/lib/testRuns";
import { buildPayload, draftKey, loadWantedState, saveDraftLocked, withAccountLock, submitWanted, formFromPayload, isDefiniteRejection, parsePending, pendingKey, readPending, verifyCreated, emptyForm, hasErrors, listPath, parseDraft, parseSearchSource, validateForm } from "../src/lib/wanted";

const NOW = new Date("2026-11-28T10:00:00Z");
const caseOf = (id: string, feature: string, status: string) => ({ id, feature, featureLabel: feature, level: "unit", name: `Case ${id}`, status, durationMs: 5, error: null });
const run = (cases: unknown[], extra = {}) => ({ id: "11111111-1111-4111-8111-111111111111", seq: 1, status: "passed", gitCommit: "a".repeat(40), dirty: false, environment: "local", startedAt: "2026-11-28T09:00:00.000Z", updatedAt: "2026-11-28T09:05:00.000Z", finishedAt: "2026-11-28T09:05:00.000Z", cases, stale: false, totals: { total: cases.length, queued: 0, running: 0, passed: 0, failed: 0, not_run: 0 }, ...extra });

test("about content is non-empty and links are fixed https origins", () => {
  assert.ok(ABOUT_SECTIONS.length >= 6);
  for (const l of ABOUT_LINKS) { assert.match(l.url, /^https:\/\//); assert.ok(isAllowedAboutUrl(l.url)); }
  assert.equal(isAllowedAboutUrl("https://evil.example/"), false);
  assert.ok(ABOUT_SECTIONS.some(s => /limitations/i.test(s.title)));
});
test("test run buckets never turn queued or not_run into passed", () => {
  assert.equal(bucketOf("queued"), "notRun"); assert.equal(bucketOf("not_run"), "notRun"); assert.equal(bucketOf("running"), "running");
  const groups = groupByFeature([caseOf("a", "catalogue", "passed"), caseOf("b", "catalogue", "queued"), caseOf("c", "payments", "failed")] as never);
  assert.equal(groupVerdict(groups[0]), "notRun"); assert.equal(groupVerdict(groups[1]), "failed");
  assert.deepEqual(overallCounts(groups.flatMap(g => g.cases)), { running: 0, passed: 1, failed: 1, notRun: 1 });
});
test("parseTestRuns validates the server schema and empty/invalid states", () => {
  const empty = parseTestRuns({ generatedAt: "2026-11-28T10:00:00.000Z", latest: null, lastFinished: null });
  assert.ok(empty.ok); assert.equal(empty.ok && shownRun(empty.data), null);
  assert.equal(parseTestRuns({ items: [] }).ok, false);
  const ok = parseTestRuns({ generatedAt: "2026-11-28T10:00:00.000Z", latest: null, lastFinished: run([caseOf("a", "catalogue", "passed")]) });
  assert.ok(ok.ok); if (ok.ok) assert.equal(shortRevision(shownRun(ok.data)!), "aaaaaaa");
  assert.equal(shortRevision({ gitCommit: null, dirty: null }), "revision not recorded");
});
test("manual checklist cases, persists safely and archives on reset", () => {
  assert.ok(MANUAL_CASES.length >= 20);
  for (const k of MANUAL_CASES) assert.ok(CHECKLIST_GROUPS.includes(k.group as never));
  let s = emptyStore(NOW);
  s = setStatus(s, MANUAL_CASES[0].id, "fail", NOW); s = setNote(s, MANUAL_CASES[0].id, "broke\u0000 here"); s = setStatus(s, MANUAL_CASES[1].id, "pass", NOW);
  assert.deepEqual(counts(s.current), { pass: 1, fail: 1, notrun: MANUAL_CASES.length - 2, total: MANUAL_CASES.length });
  assert.equal(s.current.results[MANUAL_CASES[0].id].note, "broke here");
  assert.deepEqual(hydrate(serialize(s), NOW).store, s);
  assert.equal(hydrate("{not json", NOW).issue, "corrupt");
  assert.equal(hydrate(JSON.stringify({ v: 2 }), NOW).issue, "version");
  const later = new Date("2026-11-29T10:00:00Z");
  let r = resetRun(s, later);
  assert.equal(r.history.length, 1); assert.equal(counts(r.current).pass, 0);
  r = setStatus(r, MANUAL_CASES[0].id, "fail", later);
  const stat = failureStats(r)[0]; assert.equal(stat.failedRuns, 2); assert.ok(stat.recurring);
  const exported = JSON.parse(exportJson(r, later));
  assert.equal(exported.kind, "manual-test-checklist"); assert.equal(exported.history.length, 1); assert.equal(exported.recurringFailures.length, 1);
});
test("manual cases target native routes and make no website or replies claims", () => {
  const routes = ["catalogue", "create", "account", "requests", "my-listings", "wanted", "demand", "about", "tests", "login"];
  assert.equal(new Set(MANUAL_CASES.map(k => k.id)).size, MANUAL_CASES.length);
  for (const k of MANUAL_CASES) { assert.ok(routes.includes(k.route)); assert.doesNotMatch(`${k.steps} ${k.expected}`, /browser|keyboard|Escape|https?:/i); }
});
test("wanted drafts are scoped per account", () => {
  assert.notEqual(draftKey("a"), draftKey("b")); assert.match(draftKey("u1"), /u1$/);
});
test("demand helpers encode city and parse the real schema", () => {
  assert.equal(demandPath(null), "/demand"); assert.equal(demandPath("Göteborg", 24), "/demand?city=G%C3%B6teborg&offset=24");
  assert.equal(plural(1, "group", "groups"), "1 group");
  assert.equal(parseDemand({}).ok, false);
  const g = { intentId: "tent", label: "Tent", category: "camping", city: "Stockholm", distinctAccounts: 3, searchAccounts: 3, wantedAccounts: 0, lastSeenAt: "2026-11-28T09:00:00.000Z", score: 1, promotable: true, explanation: "x" };
  const d = parseDemand({ items: [g], suggestions: [g], total: 1, nextOffset: null, scope: "city", city: "Stockholm", diagnostics: { searches: [{ source: "ai-search", outcome: "missing", count: 2 }] }, methodology: { version: "rules-v1", windowDays: 30, minimumDistinctAccounts: 3, signedInOnly: true, sharedDemoAccounts: true, description: "d" } });
  assert.ok(d.ok);
  if (d.ok) { assert.deepEqual(diagnosticLines(d.data), ["AI search box · no match: 2"]); assert.match(groupStatus(d.data.items[0]), /may be suggested/); }
});
test("wanted form validates like the API and builds an idempotent payload", () => {
  assert.ok(hasErrors(validateForm(emptyForm(), NOW)));
  const ok = { title: " Drill for weekend ", description: "Need a cordless drill for shelves", city: "Stockholm", category: "", startDate: "2026-11-30", endDate: "2026-12-02" };
  assert.deepEqual(validateForm(ok, NOW), {});
  assert.ok(validateForm({ ...ok, startDate: "2026-11-27" }, NOW).startDate);
  assert.ok(validateForm({ ...ok, endDate: "2026-11-29" }, NOW).endDate);
  assert.ok(validateForm({ ...ok, endDate: "2027-01-30" }, NOW).endDate);
  const id = "22222222-2222-4222-8222-222222222222";
  const p = buildPayload(ok, id); assert.equal(p.title, "Drill for weekend"); assert.equal(p.searchSource, undefined); assert.equal("category" in p, false);
  assert.equal(buildPayload(ok, id, "ai-search").searchSource, "ai-search");
  assert.equal(parseSearchSource("bogus"), undefined);
  assert.equal(listPath(" tent ", ""), "/rental-requests?q=tent");
  assert.equal(parseDraft("nope"), null); assert.equal(parseDraft(JSON.stringify({ form: ok, requestId: id }))?.requestId, id);
});

test("wanted pending post is frozen, verified and replayed exactly", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const form = { title: "Drill for weekend", description: "Need a cordless drill for shelves", city: "Stockholm", category: "", startDate: "2026-11-30", endDate: "2026-12-02" };
  const payload = buildPayload(form, id, "ai-search");
  // restart: persisted payload parses back identically (same UUID and source); garbage does not
  assert.deepEqual(parsePending(JSON.stringify(payload)), payload);
  assert.equal(parsePending("{bad"), null); assert.equal(parsePending(JSON.stringify({ ...payload, requestId: "x" })), null);
  assert.notEqual(pendingKey("a"), pendingKey("b"));
  assert.deepEqual(formFromPayload(payload).title, form.title);
  const owner = { id: "33333333-3333-4333-8333-333333333333", name: "Ann" };
  const created = { ...payload, id: "44444444-4444-4444-8444-444444444444", owner, createdAt: "2026-11-28T10:00:00.000Z" };
  delete (created as { requestId?: string }).requestId;
  assert.ok(verifyCreated(created, payload, owner.id));
  // lost / malformed / foreign / mismatching replies are never success
  assert.equal(verifyCreated(undefined, payload, owner.id), null);
  assert.equal(verifyCreated({}, payload, owner.id), null);
  assert.equal(verifyCreated(created, payload, "someone-else"), null);
  assert.equal(verifyCreated({ ...created, title: "Other" }, payload, owner.id), null);
  assert.equal(isDefiniteRejection(400, "invalid_dates"), true); for (const [st, c] of [[401, "unauthorized"], [403, "forbidden"], [409, "idempotency_conflict"], [409, "session_changed"], [429, "rate_limited"], [500, "x"], [400, "request_failed"]] as const) assert.equal(isDefiniteRejection(st, c), false);
});

const noReq = <T extends { requestId?: string }>(o: T) => { const { requestId: _r, ...rest } = o; return rest; };
const mk = (over: Record<string, unknown> = {}) => {
  const id = "22222222-2222-4222-8222-222222222222";
  const payload = buildPayload({ title: "Drill for weekend", description: "Need a cordless drill for shelves", city: "Stockholm", category: "", startDate: "2026-11-30", endDate: "2026-12-02" }, id, "traditional");
  const owner = { id: "33333333-3333-4333-8333-333333333333", name: "Ann" };
  const created = { ...payload, id: "44444444-4444-4444-8444-444444444444", owner, createdAt: "2026-11-28T10:00:00.000Z" } as Record<string, unknown>; delete created.requestId;
  const store = new Map<string, string>(); const posts: unknown[] = []; let current = true;
  const deps = { uid: owner.id, payload, alreadyPersisted: false, getItem: async (k: string) => store.get(k) ?? null, post: async (b: unknown) => { posts.push(b); return created; },
    setItem: async (k: string, v: string) => { store.set(k, v); }, removeItem: async (k: string) => { store.delete(k); },
    isCurrent: () => current, rejectionStatus: (e: unknown) => { const x = e as { status?: number; code?: string }; return x.status ? { status: x.status, code: x.code ?? "x" } : null; }, ...over };
  return { deps, store, posts, payload, owner, setCurrent: (v: boolean) => { current = v; } };
};
test("submitWanted persists exact intent before posting and clears it only on verified success", async () => {
  const m = mk(); let sawIntent = false;
  m.deps.post = async b => { sawIntent = m.store.get(pendingKey(m.owner.id)) === JSON.stringify(m.payload); m.posts.push(b); return { ...(await Promise.resolve({})), ...JSON.parse(JSON.stringify({ ...m.payload, id: "44444444-4444-4444-8444-444444444444", owner: m.owner, createdAt: "2026-11-28T10:00:00.000Z", requestId: undefined })) }; };
  const out = await submitWanted(m.deps);
  assert.ok(sawIntent); assert.equal(out.kind, "posted"); assert.equal(m.store.size, 0); assert.equal(m.posts[0], m.payload);
});
test("submitWanted: timeout, malformed 2xx and 5xx keep the original UUID/intent for exact retry", async () => {
  for (const fail of [async () => { throw new Error("timeout"); }, async () => ({ ok: true }), async () => { throw Object.assign(new Error("x"), { status: 503 }); }]) {
    const m = mk({ post: fail });
    const out = await submitWanted(m.deps);
    assert.equal(out.kind, "unknown");
    assert.equal(parsePending(m.store.get(pendingKey(m.owner.id)) ?? null)?.requestId, m.payload.requestId);
    // restart: a fresh screen loads the stored intent and replays the identical body, even though the route prefill differs
    const replay = mk({ alreadyPersisted: true, payload: parsePending(m.store.get(pendingKey(m.owner.id)) ?? null)! });
    const again = await submitWanted(replay.deps);
    assert.equal(again.kind, "posted"); assert.deepEqual(replay.posts[0], m.payload);
  }
});
test("submitWanted: definite 4xx clears intent; storage failure sends nothing", async () => {
  const r = mk({ post: async () => { throw Object.assign(new Error("Invalid dates"), { status: 400, code: "invalid_dates" }); } });
  const out = await submitWanted(r.deps); assert.equal(out.kind, "rejected"); assert.equal(r.store.size, 0);
  const n = mk({ setItem: async () => { throw new Error("disk"); } });
  assert.equal((await submitWanted(n.deps)).kind, "not-saved"); assert.equal(n.posts.length, 0);
});
test("submitWanted reports late results as not current after unmount or account switch", async () => {
  const m = mk(); m.deps.post = async () => { m.setCurrent(false); return {}; };
  const out = await submitWanted(m.deps);
  assert.equal(out.kind, "unknown"); assert.equal("current" in out && out.current, false); assert.equal(m.store.size, 1);
  const ok = mk(); ok.deps.post = async () => { ok.setCurrent(false); return ok.deps.payload && JSON.parse(JSON.stringify({ ...noReq(ok.payload), id: "44444444-4444-4444-8444-444444444444", owner: ok.owner, createdAt: "2026-11-28T10:00:00.000Z" })); };
  const o2 = await submitWanted(ok.deps); assert.equal(o2.kind, "posted"); assert.equal("current" in o2 && o2.current, false); assert.equal(ok.store.size, 0);
});

test("late old POST cannot clear a newer pending intent (compare-and-delete)", async () => {
  const m = mk();
  const newer = { ...m.payload, requestId: "55555555-5555-4555-8555-555555555555", title: "Ladder for the weekend" };
  m.deps.post = async () => { m.store.set(pendingKey(m.owner.id), JSON.stringify(newer)); return { ...noReq(m.payload), id: "44444444-4444-4444-8444-444444444444", owner: m.owner, createdAt: "2026-11-28T10:00:00.000Z" }; };
  assert.equal((await submitWanted(m.deps)).kind, "posted");
  assert.deepEqual(parsePending(m.store.get(pendingKey(m.owner.id)) ?? null), newer);
});
test("draft keeps the search source across a resumed reopen", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const form = { title: "Drill for weekend", description: "Need a cordless drill", city: "Stockholm", category: "", startDate: "2026-11-30", endDate: "2026-12-02" };
  assert.equal(parseDraft(JSON.stringify({ form, requestId: id, source: "ai-search" }))?.source, "ai-search");
  assert.equal(parseDraft(JSON.stringify({ form, requestId: id, source: "bogus" }))?.source, undefined);
});

test("fail closed: unreadable pending storage is never treated as absence", () => {
  assert.deepEqual(readPending(null), { kind: "none" });
  assert.equal(readPending("{garbage").kind, "unreadable"); assert.equal(readPending("").kind, "unreadable");
  assert.equal(readPending(JSON.stringify({ title: "x" })).kind, "unreadable");
});
test("unknown outcome then 409 account change keeps the frozen intent; same-account exact retry succeeds", async () => {
  const m = mk({ post: async () => { throw new Error("timeout"); } });
  assert.equal((await submitWanted(m.deps)).kind, "unknown");
  for (const code of ["session_changed", "idempotency_conflict", "unauthorized"]) {
    const r = mk({ post: async () => { throw Object.assign(new Error(code), { status: code === "unauthorized" ? 401 : 409, code }); } });
    r.store.set(pendingKey(r.owner.id), JSON.stringify(r.payload));
    const out = await submitWanted({ ...r.deps, alreadyPersisted: true });
    assert.equal(out.kind, "unknown"); assert.equal(parsePending(r.store.get(pendingKey(r.owner.id)) ?? null)?.requestId, r.payload.requestId);
  }
  const back = mk({ alreadyPersisted: true, payload: parsePending(m.store.get(pendingKey(m.owner.id)) ?? null)! });
  const out = await submitWanted(back.deps);
  assert.equal(out.kind, "posted"); assert.deepEqual(back.posts[0], m.payload);
});

test("storage CAS is serialised: an old callback paused between read and delete cannot erase a newer intent", async () => {
  const m = mk(); const key = pendingKey(m.owner.id);
  m.store.set(key, JSON.stringify(m.payload)); // old intent persisted
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  let paused = false;
  const old = mk();
  Object.assign(old.deps, { alreadyPersisted: true, getItem: async (k: string) => { const v = m.store.get(k) ?? null; if (k === key && !paused) { paused = true; await gate; } return v; },
    setItem: m.deps.setItem, removeItem: m.deps.removeItem, post: async () => ({ ...noReq(m.payload), id: "44444444-4444-4444-8444-444444444444", owner: m.owner, createdAt: "2026-11-28T10:00:00.000Z" }) });
  const oldRun = submitWanted(old.deps); // persistIntent reads (paused at first read)
  const newer = { ...m.payload, requestId: "55555555-5555-4555-8555-555555555555" };
  const newerRun = submitWanted({ ...m.deps, payload: newer, alreadyPersisted: false });
  release();
  const [o1, o2] = await Promise.all([oldRun, newerRun]);
  assert.equal(o1.kind, "posted");
  // the newer attempt ran after the old one fully finished (serialised), so it saw no pending and wrote its own intent, or was refused; never silently lost
  assert.ok(["posted", "conflict"].includes(o2.kind));
});
test("persist refuses to overwrite a different frozen intent and unreadable storage blocks", async () => {
  const m = mk(); const key = pendingKey(m.owner.id);
  m.store.set(key, JSON.stringify({ ...m.payload, requestId: "55555555-5555-4555-8555-555555555555" }));
  const out = await submitWanted(m.deps);
  assert.equal(out.kind, "conflict"); assert.equal(m.posts.length, 0);
  const bad = mk(); bad.store.set(pendingKey(bad.owner.id), "{corrupt");
  assert.equal((await submitWanted(bad.deps)).kind, "not-saved"); assert.equal(bad.posts.length, 0);
  const down = mk({ getItem: async () => { throw new Error("io"); } });
  assert.equal((await submitWanted(down.deps)).kind, "not-saved"); assert.equal(down.posts.length, 0);
  await assert.rejects(loadWantedState({ uid: "u", getItem: async () => { throw new Error("io"); } }));
});
test("saveDraftLocked never writes while an intent is frozen; withAccountLock serialises", async () => {
  const m = mk(); const key = pendingKey(m.owner.id);
  m.store.set(key, JSON.stringify(m.payload));
  await saveDraftLocked(m.deps, "{\"x\":1}");
  assert.equal(m.store.has(draftKey(m.owner.id)), false);
  const order: number[] = [];
  await Promise.all([withAccountLock("u", async () => { await new Promise(r => setTimeout(r, 10)); order.push(1); }), withAccountLock("u", async () => { order.push(2); })]);
  assert.deepEqual(order, [1, 2]);
});

test("no network dispatch after the account or screen changed during the durable persist", async () => {
  const m = mk(); let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  m.deps.setItem = async (k: string, v: string) => { await gate; m.store.set(k, v); };
  const run = submitWanted(m.deps);
  m.setCurrent(false); release();
  assert.equal((await run).kind, "stale");
  assert.equal(m.posts.length, 0);
  assert.equal(parsePending(m.store.get(pendingKey(m.owner.id)) ?? null)?.requestId, m.payload.requestId);
});
test("verifyCreated also compares category and search source", () => {
  const m = mk(); const base = { ...noReq(m.payload), id: "44444444-4444-4444-8444-444444444444", owner: m.owner, createdAt: "2026-11-28T10:00:00.000Z" };
  assert.ok(verifyCreated(base, m.payload, m.owner.id));
  assert.equal(verifyCreated({ ...base, category: "tools" }, m.payload, m.owner.id), null);
  assert.equal(verifyCreated({ ...base, searchSource: "ai-search" }, m.payload, m.owner.id), null);
  const { searchSource: _s, ...noSrc } = base; assert.equal(verifyCreated(noSrc, m.payload, m.owner.id), null);
});

test("About states simulator-only payments, 20% commission, OpenAI bounds and marks per section", () => {
  const text = (id: string) => ABOUT_SECTIONS.find(x => x.id === id)!;
  const pay = text("payments"), ai = text("ai");
  assert.equal(pay.provider, "swish"); assert.equal(ai.provider, "openai");
  const payText = pay.paragraphs.join(" "), aiText = ai.paragraphs.join(" ");
  assert.match(payText, /Merchant Swish Simulator/); assert.match(payText, /20%/); assert.match(payText, /not escrow/i); assert.match(payText, /local only/);
  assert.match(aiText, /explicitly press/); assert.match(aiText, /50 attempts/); assert.match(aiText, /20 per UTC day/); assert.match(aiText, /5 per account/); assert.match(aiText, /cached/);
  for (const sec of [pay, ai]) { assert.ok(sec.links!.length >= 2); for (const l of sec.links!) assert.ok(isAllowedAboutUrl(l.url)); }
  assert.doesNotMatch(ABOUT_SECTIONS.map(x => x.paragraphs.join(" ")).join(" "), /website-only/i);
  assert.match(text("tests").paragraphs.join(" "), /Test steps/);
});
