import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { demandResponseSchema, type DemandGroup, type DemandResponse, type DemandSignalRequest, type ProfileLocation } from "@demo/contracts";
import { DemandSignalCapture, reconcileIntent, searchIntentKey, searchSourceFor, MAX_CONSECUTIVE_FAILURES, MAX_SIGNALS_PER_PAGE, createSignalLedger, demandCandidate, demandPath, sourceSummary, suggestionCards, type SearchObservation, type Timers } from "../lib/local-demand";
import { emptyFilters } from "../lib/catalogue-search";

registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  if (url.endsWith("/session-provider.tsx")) return { format: "module", shortCircuit: true, source: "export function useSession() { return { user: null, loading: true }; }" };
  if (url.endsWith("/profile-location.tsx")) return { format: "module", shortCircuit: true, source: "export function useProfileLocation() { return { location: null, loading: true }; }" };
  return nextLoad(url, context);
} });
const { LocalDemandPanelView } = await import("../components/local-demand-panel");
const { DemandBoardView, Methodology } = await import("../components/local-demand-board");
const { profileCity, profileCityText } = await import("../components/local-demand-card");

const userA = "00000000-0000-4000-8000-00000000000a";
const userB = "00000000-0000-4000-8000-00000000000b";
const kayak = { ...emptyFilters, q: "kayak", city: "Karlstad" };
const explicit = (filters: typeof kayak = kayak, source: "traditional" | "ai-search" = "traditional", seq = 1) => ({ intentKey: searchIntentKey(filters), fromKey: searchIntentKey(filters), source, seq });
const observation = (patch: Partial<SearchObservation> = {}): SearchObservation => {
  const queryKey = patch.queryKey ?? "q=kayak";
  const filters = patch.filters ?? kayak;
  return { userId: userA, filters, queryKey, pageKey: queryKey, total: 0, loading: false, error: false, enabled: true, intent: explicit(filters), ...patch };
};
const group = (n: number, patch: Partial<DemandGroup> = {}): DemandGroup => ({
  intentId: `intent-${n}`, label: `Item ${n}`, category: "outdoor", city: "Karlstad", distinctAccounts: 3 + n,
  searchAccounts: 2, wantedAccounts: 1, lastSeenAt: "2026-11-27T10:00:00.000Z", score: 10 - n, promotable: true, explanation: "Grouped by rules-v1.", ...patch,
});
const response = (suggestions: DemandGroup[], items: DemandGroup[] = suggestions, patch: Partial<DemandResponse> = {}): DemandResponse => demandResponseSchema.parse({
  items, suggestions, total: items.length, nextOffset: null, scope: "city", city: "Karlstad",
  diagnostics: { searches: [{ source: "ai-search", outcome: "missing", count: 2 }, { source: "traditional", outcome: "date_unavailable", count: 1 }] },
  methodology: { version: "rules-v1", windowDays: 30, minimumDistinctAccounts: 3, signedInOnly: true, sharedDemoAccounts: true, description: "Rules only." },
  ...patch,
});
const location = (patch: Partial<ProfileLocation> = {}): ProfileLocation => ({ manualCity: null, deviceCity: null, city: "Karlstad", source: "listings", confidence: "medium", evidenceCount: 2, mismatch: false, cities: ["Karlstad"], ...patch });

class FakeTimers implements Timers {
  now = 0; private next = 1; private queue = new Map<number, { at: number; callback: () => void }>();
  set = (callback: () => void, ms: number) => { const id = this.next++; this.queue.set(id, { at: this.now + ms, callback }); return id; };
  clear = (handle: unknown) => { this.queue.delete(handle as number); };
  advance(ms: number) { this.now += ms; for (const [id, entry] of [...this.queue]) if (entry.at <= this.now) { this.queue.delete(id); entry.callback(); } }
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
function harness(fail = false) {
  const timers = new FakeTimers();
  const calls: { request: DemandSignalRequest; user: string; signal: AbortSignal }[] = [];
  const pending: (() => void)[] = [];
  const capture = new DemandSignalCapture((request, user, signal) => { calls.push({ request, user, signal }); return fail ? Promise.reject(new Error("down")) : new Promise((resolve, reject) => { pending.push(() => resolve(undefined)); signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))); }); }, 250, timers, createSignalLedger());
  capture.setIdentity(userA);
  return { timers, calls, capture, release: () => pending.splice(0).forEach((fn) => fn()) };
}

test("only an explicit, signed-in, settled, non-empty search on its own page is a candidate", () => {
  assert.ok(demandCandidate(observation()));
  for (const patch of [{ intent: null }, { intent: explicit({ ...kayak, q: "kaya" }) }, { userId: null }, { loading: true }, { error: true }, { enabled: false }, { total: null }, { pageKey: null }, { pageKey: "q=kaya" }, { filters: { ...emptyFilters, q: "  " } }, { filters: { ...emptyFilters, q: "k" } }, { filters: { ...emptyFilters, q: "kayak", startDate: "2026-12-01" } }] satisfies Partial<SearchObservation>[]) {
    assert.equal(demandCandidate(observation(patch)), null, JSON.stringify(patch));
  }
  const candidate = demandCandidate(observation({ total: 5, intent: explicit(kayak, "ai-search") }))!;
  assert.deepEqual(candidate.request, { query: { q: "kayak", category: "", city: "Karlstad", occasion: "", startDate: "", endDate: "", sort: "recommended", nearCity: "", offset: 0, limit: 12 }, source: "ai-search" });
  assert.equal(demandCandidate(observation({ filters: { ...emptyFilters, q: " Kayak  ", city: "Karlstad" } }))!.key, demandCandidate(observation())!.key);
});

test("typing pauses, URL restores and filter loading never send; an explicit search sends once", async () => {
  const h = harness();
  // Typing with long pauses: every prefix settles, none has an explicit intent.
  for (const q of ["ka", "kay", "kaya", "kayak"]) { h.capture.observe(demandCandidate(observation({ filters: { ...emptyFilters, q }, queryKey: q, intent: null }))); h.timers.advance(5000); }
  // A restored /?q= page or a default city change settles without intent too.
  h.capture.observe(demandCandidate(observation({ intent: null }))); h.timers.advance(5000);
  assert.equal(h.calls.length, 0);
  // Enter while the page is still loading: nothing until it settles for exactly that query.
  h.capture.observe(demandCandidate(observation({ loading: true, pageKey: null }))); h.timers.advance(5000);
  assert.equal(h.calls.length, 0);
  h.capture.observe(demandCandidate(observation())); h.timers.advance(250);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0]!.request.source, "traditional");
  // The same query searched explicitly again is recorded once.
  h.capture.observe(null); h.capture.observe(demandCandidate(observation({ intent: explicit(kayak, "traditional", 2) }))); h.timers.advance(5000);
  assert.equal(h.calls.length, 1);
  // An AI apply is its own source.
  h.capture.observe(demandCandidate(observation({ intent: explicit(kayak, "ai-search") }))); h.timers.advance(250);
  assert.deepEqual(h.calls.map((call) => call.request.source), ["traditional", "ai-search"]);
});

test("the explicit event owns source and intent across sort changes; a manual return never revives AI", () => {
  const before = { ...emptyFilters, q: "camping" }, tent = { ...emptyFilters, q: "tent", city: "Malmö" };
  const apply = { intentKey: searchIntentKey(tent), fromKey: searchIntentKey(before), source: "ai-search" as const, seq: 1 };
  assert.equal(reconcileIntent(apply, before), apply, "apply in flight keeps the intent");
  const landed = reconcileIntent(apply, tent)!;
  assert.equal(landed.fromKey, landed.intentKey, "origin dropped once applied");
  assert.equal(searchSourceFor(landed, { ...tent, sort: "price-asc" }), "ai-search", "sort is not part of the intent");
  assert.equal(reconcileIntent(landed, { ...tent, sort: "price-asc" }), landed);
  const edited = reconcileIntent(landed, { ...tent, q: "tents" });
  assert.equal(edited, null, "editing drops it");
  assert.equal(reconcileIntent(reconcileIntent(landed, before), tent), null, "going back to the old filters drops it too");
  assert.equal(searchSourceFor(edited, tent), "traditional", "typing the AI query again by hand is traditional");
  assert.equal(searchSourceFor(null, tent), "traditional");
  assert.equal(demandCandidate(observation({ filters: tent, queryKey: "q=tent", intent: edited })), null, "and is not recorded until Enter");
  assert.equal(demandCandidate(observation({ filters: tent, queryKey: "q=tent&sort=price-asc", intent: landed }))!.request.source, "ai-search");
});

test("account switch drops the pending search, aborts the old request and dedups per account", async () => {
  const h = harness();
  const canoe = observation({ filters: { ...emptyFilters, q: "canoe" }, queryKey: "canoe" });
  h.capture.observe(demandCandidate(observation()));
  h.timers.advance(250);
  h.release(); await flush();
  h.capture.observe(demandCandidate(canoe));
  h.timers.advance(250);
  assert.deepEqual(h.calls.map((call) => [call.user, call.request.query.q]), [[userA, "kayak"], [userA, "canoe"]]);
  h.capture.setIdentity(userB);
  await flush();
  assert.equal(h.calls[1]!.signal.aborted, true, "A's in-flight request aborted on switch");
  h.capture.observe(demandCandidate(observation({ filters: { ...emptyFilters, q: "tent" }, queryKey: "tent", pageKey: "tent" })));
  h.timers.advance(5000);
  assert.equal(h.calls.length, 2, "a stale render of A is not sent while B is signed in");
  h.capture.observe(demandCandidate(observation({ userId: userB })));
  h.timers.advance(100);
  h.capture.setIdentity(userA); // switch back before B settles
  h.timers.advance(5000);
  assert.equal(h.calls.length, 2, "pending search of the previous account is cancelled");
  h.capture.setIdentity(userB);
  h.capture.observe(demandCandidate(observation({ userId: userB })));
  h.timers.advance(250);
  assert.deepEqual(h.calls.slice(2).map((call) => [call.user, call.request.query.q, call.signal.aborted]), [[userB, "kayak", false]], "B's own zero-result search is its own event");
  h.release(); await flush();
  h.capture.setIdentity(userA);
  h.capture.observe(demandCandidate(observation()));
  h.timers.advance(250);
  assert.equal(h.calls.length, 3, "A's completed zero-result event stays deduplicated after switching back");
  h.capture.observe(demandCandidate(canoe));
  h.timers.advance(250);
  assert.equal(h.calls.length, 4, "A's aborted event may be sent once more");
  assert.equal(h.calls[3]!.request.query.q, "canoe");
});

test("failures are never retried and stop all tracking; hard cap per page", async () => {
  const h = harness(true);
  for (let i = 0; i < 5; i += 1) { h.capture.observe(demandCandidate(observation({ filters: { ...emptyFilters, q: `item ${i}` }, queryKey: `${i}`, pageKey: `${i}` }))); h.timers.advance(250); await flush(); }
  assert.equal(h.calls.length, MAX_CONSECUTIVE_FAILURES);
  const ok = harness();
  for (let i = 0; i < MAX_SIGNALS_PER_PAGE + 5; i += 1) { ok.capture.observe(demandCandidate(observation({ filters: { ...emptyFilters, q: `item ${i}` }, queryKey: `${i}`, pageKey: `${i}` }))); ok.timers.advance(250); ok.release(); await flush(); }
  assert.equal(ok.calls.length, MAX_SIGNALS_PER_PAGE);
});

test("suggestions: 0, 1 and 4 inputs give 0, 1 and at most 3; below threshold is hidden", () => {
  assert.equal(suggestionCards(null).length, 0);
  assert.equal(suggestionCards(response([])).length, 0);
  assert.equal(suggestionCards(response([group(1)])).length, 1);
  const four = { ...response([group(1), group(2), group(3)]), suggestions: [group(1), group(2), group(3), group(4)] };
  assert.equal(suggestionCards(four).length, 3);
  assert.deepEqual(suggestionCards(response([group(1, { promotable: false }), group(2, { distinctAccounts: 2 }), group(3)])).map((item) => item.intentId), ["intent-3"]);
  assert.match(sourceSummary(group(1)), /2 accounts searched and found nothing · 1 account posted a wanted request/);
  assert.equal(demandPath("Malmö", 24, 3), "/demand?city=Malm%C3%B6&offset=24&limit=3");
  assert.equal(demandPath(null), "/demand?offset=0&limit=24");
});

const view = (props: Partial<Parameters<typeof LocalDemandPanelView>[0]>) => renderToStaticMarkup(createElement(LocalDemandPanelView, {
  location: location(), city: "Karlstad", chosen: null, onCity: () => {}, demand: { data: null, loading: false, error: false }, ...props,
}));
const loaded = (value: DemandResponse) => ({ data: { scope: "x", first: value, items: value.items, nextOffset: value.nextOffset }, loading: false, error: false });

test("create panel: honest city, max three cards, threshold copy, fail-open", () => {
  const html = view({ demand: loaded({ ...response([group(1), group(2), group(3)]), suggestions: [group(1), group(2), group(3), group(4)] }) });
  assert.match(html, /People in your area are looking for…/);
  assert.match(html, /Karlstad, from where your listings are/);
  assert.equal((html.match(/data-demand-intent=/g) ?? []).length, 3);
  assert.match(html, /How demand is counted/);
  assert.doesNotMatch(html, /kayak|@|00000000/);
  assert.match(view({ demand: loaded(response([])) }), /Nothing in Karlstad has reached the threshold yet: 3 different accounts/);
  assert.equal(view({ demand: { data: null, loading: false, error: true } }), "");
  const none = view({ location: location({ city: null, source: "none", confidence: "none" }), city: null });
  assert.match(none, /won’t guess/);
  assert.match(none, /data-local-demand="choose-city"/);
  assert.doesNotMatch(none, /data-demand-intent/);
  assert.equal(profileCity(location({ source: "none", confidence: "none" })), null);
  assert.equal(profileCityText(location({ source: "manual", confidence: "explicit", city: "Malmö" })), "Malmö, from the city you chose in your account.");
  assert.match(view({ chosen: "Malmö", city: "Malmö", demand: loaded(response([])) }), /Showing Malmö, the city you picked here/);
});

test("board: all groups with threshold state, source outcomes and rule explanation", () => {
  const value = response([group(1)], [group(1), group(2, { promotable: false, distinctAccounts: 2, wantedAccounts: 0 })], { nextOffset: 2 });
  const html = renderToStaticMarkup(createElement(DemandBoardView, { city: "Karlstad", profileText: null, noProfileCity: false, onCity: () => {}, demand: { ...loaded(value), loadMore: () => {}, retry: () => {} } }));
  assert.match(html, /Demand in Karlstad/);
  assert.match(html, /Below threshold/);
  assert.match(html, /2 of 3 distinct accounts needed/);
  assert.match(html, /Shown on Create listing/);
  assert.match(html, /AI search<\/td><td>No matching item \(missing inventory\)<\/td><td>2/);
  assert.match(html, /Search bar<\/td><td>Items exist, but not free on the chosen dates/);
  assert.match(html, /Show more groups/);
  const method = renderToStaticMarkup(createElement(Methodology));
  for (const phrase of [/at least 3 different accounts/, /last 30 days/, /date unavailability/, /no AI/, /accounts, not people/, /Nothing is generated, published or charged/]) assert.match(method, phrase);
  const failed = renderToStaticMarkup(createElement(DemandBoardView, { city: null, profileText: null, noProfileCity: true, onCity: () => {}, demand: { data: null, loading: false, error: true, loadMore: () => {}, retry: () => {} } }));
  assert.match(failed, /Searching, booking and listing still work/);
});
