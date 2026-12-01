import assert from "node:assert/strict";
import { test } from "node:test";
import type { Availability, Listing } from "@demo/contracts";
import { buildRentalPreferences, hybridScore, personaliseRecommended, type RentalHistoryEntry } from "../lib/catalogue-personalization";
import { anonymousCollaborative, hasCollaborativeSignal, loadCollaborative, parseRecommendations, visibleCollaborative, type CollaborativeState } from "../lib/collaborative-recommendations";
import { cityCentres, emptyFilters, excludeOwnListings, searchListings, sorts } from "../lib/catalogue-search";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me = uuid(1), other = uuid(2), nextUser = uuid(3);
const today = "2026-11-27";
const owner = { id: other, name: "Owner" };
const listings: Listing[] = [
  { id: uuid(10), title: "Drill", description: "Tools", category: "tools", city: "Stockholm", dailyPriceSek: 100, owner } as Listing,
  { id: uuid(11), title: "Camera", description: "Photo", category: "photo", city: "Malmö", dailyPriceSek: 150, owner } as Listing,
  { id: uuid(12), title: "Lens", description: "Photo", category: "photo", city: "Stockholm", dailyPriceSek: 50, owner } as Listing,
  { id: uuid(13), title: "Kayak", description: "Water", category: "outdoors", city: "Stockholm", dailyPriceSek: 200, owner } as Listing,
  { id: uuid(14), title: "Own camera", description: "Photo", category: "photo", city: "Stockholm", dailyPriceSek: 20, owner: { id: me, name: "Me" } } as Listing,
];
const ids = (items: Pick<Listing, "id">[]) => items.map((item) => Number(item.id.slice(-2)));
const rental = (listingId: string): RentalHistoryEntry => ({ id: `b-${listingId}`, listingId, renter: { id: me, name: "Me" }, owner, status: "confirmed", paymentStatus: "paid", endDate: "2026-11-26", financialPolicyVersion: "original-source-v1", ownerEarningsStatus: "available" } as RentalHistoryEntry);
const collab = (entries: [number, number][]) => parseRecommendations({ source: "collaborative", items: entries.map(([n, score]) => ({ listingId: uuid(n), score })) });
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("parser accepts the shared contract and rejects malformed, out-of-range or duplicate scores", () => {
  assert.equal(collab([[10, 0.5]]).scores.get(uuid(10)), 0.5);
  assert.equal(hasCollaborativeSignal(parseRecommendations({ source: "none", items: [] })), false);
  for (const bad of [null, {}, { source: "ai", items: [] }, { source: "collaborative", items: [{ listingId: "x", score: 0.2 }] },
    { source: "collaborative", items: [{ listingId: uuid(10), score: 1.5 }] }, { source: "collaborative", items: [{ listingId: uuid(10), score: Number.NaN }] },
    { source: "collaborative", items: [{ listingId: uuid(10), score: 0.1 }, { listingId: uuid(10), score: 0.2 }] },
    { source: "collaborative", items: [{ listingId: uuid(10), score: 0.1, neighbour: "anna" }] }]) {
    assert.throws(() => parseRecommendations(bad), JSON.stringify(bad));
  }
});

test("hybrid blends 60% own category with 40% collaborative, or uses whichever signal exists", () => {
  const profile = buildRentalPreferences([rental(uuid(11))], listings, me, today)!;
  const scores = collab([[10, 1], [13, 0.5]]);
  assert.equal(hybridScore(listings[1]!, profile, scores), 0.6);
  assert.equal(hybridScore(listings[0]!, profile, scores), 0.4);
  assert.equal(hybridScore(listings[3]!, profile, scores), 0.2);
  assert.equal(hybridScore(listings[0]!, null, scores), 1);
  assert.equal(hybridScore(listings[1]!, profile, null), 1);
  assert.equal(hybridScore(listings[0]!, null, null), null);
  const visible = excludeOwnListings(listings, me);
  // camera 0.6, lens 0.6 (tie keeps catalogue order), drill 0.4, kayak 0.2
  assert.deepEqual(ids(personaliseRecommended(visible, "recommended", profile, scores)), [11, 12, 10, 13]);
  // Collaborative only: drill 1, kayak .5, then the unscored ties in catalogue order.
  assert.deepEqual(ids(personaliseRecommended(visible, "recommended", null, scores)), [10, 13, 11, 12]);
  // Own only keeps existing behaviour.
  assert.deepEqual(ids(personaliseRecommended(visible, "recommended", profile, null)), [11, 12, 10, 13]);
});

test("no signal, source none or empty collaborative keeps stable catalogue order without mutating input", () => {
  const before = ids(listings);
  assert.equal(personaliseRecommended(listings, "recommended", null, null), listings);
  assert.equal(personaliseRecommended(listings, "recommended", null, parseRecommendations({ source: "none", items: [] })), listings);
  const allEqual = collab([[10, 0.3], [11, 0.3], [12, 0.3], [13, 0.3], [14, 0.3]]);
  assert.deepEqual(ids(personaliseRecommended(listings, "recommended", null, allEqual)), before);
  assert.deepEqual(ids(listings), before);
});

test("explicit sorts bypass every signal; hard filters and owner exclusion are never broadened", () => {
  const profile = buildRentalPreferences([rental(uuid(11))], listings, me, today)!;
  // A score for the user's own listing and for an out-of-filter item must not bring them back.
  const scores = collab([[14, 1], [13, 1], [10, 0.9]]);
  const visible = excludeOwnListings(listings, me);
  const availability = Object.fromEntries(listings.map((listing) => [listing.id, { listingId: listing.id, owner, today, maxDate: "2026-12-27", blocked: [], checkoutAvailable: true, checkoutMaxTotalSek: 1000 } satisfies Availability]));
  for (const sort of sorts.filter((value) => value !== "recommended")) {
    const result = searchListings(visible, { ...emptyFilters, sort }, availability, cityCentres.Stockholm);
    assert.equal(personaliseRecommended(result, sort, profile, scores), result, sort);
    assert.equal(personaliseRecommended(result, sort, null, scores), result, sort);
  }
  for (const filters of [{ ...emptyFilters, q: "lens" }, { ...emptyFilters, city: "Malmö" }, { ...emptyFilters, category: "photo" }, { ...emptyFilters, occasion: "party" }, { ...emptyFilters, startDate: today, endDate: today }]) {
    const before = searchListings(visible, filters, availability);
    const after = personaliseRecommended(before, filters.sort, profile, scores);
    assert.deepEqual(new Set(ids(after)), new Set(ids(before)));
    assert.equal(after.some((item) => item.id === uuid(14)), false);
  }
  assert.deepEqual(ids(personaliseRecommended(searchListings(visible, { ...emptyFilters, category: "photo" }), "recommended", null, scores)), [11, 12]);
});

test("one private no-store request per identity; stale account responses are ignored", async () => {
  const pending = new Map<string, (value: unknown) => void>();
  let calls = 0;
  let state: CollaborativeState = anonymousCollaborative;
  const publish = (update: (current: CollaborativeState) => CollaborativeState) => { state = update(state); };
  const request = (path: string, options: RequestInit) => {
    calls++;
    assert.equal(path, "/recommendations");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
    return new Promise<unknown>((resolve) => pending.set(calls === 1 ? me : nextUser, resolve));
  };
  const cancelMe = loadCollaborative(me, request, publish);
  assert.equal(visibleCollaborative(state, me).status, "loading");
  // Account switch: render gate hides before cleanup, then the old request is aborted.
  assert.equal(visibleCollaborative(state, nextUser).data, null);
  assert.equal(visibleCollaborative(state, null), anonymousCollaborative);
  cancelMe();
  loadCollaborative(nextUser, request, publish);
  pending.get(me)!({ source: "collaborative", items: [{ listingId: uuid(10), score: 1 }] });
  await flush();
  assert.equal(state.userId, nextUser);
  assert.equal(state.status, "loading");
  pending.get(nextUser)!({ source: "collaborative", items: [{ listingId: uuid(11), score: 0.7 }] });
  await flush();
  assert.equal(state.status, "ready");
  assert.equal(state.data!.scores.get(uuid(11)), 0.7);
  assert.equal(state.data!.scores.has(uuid(10)), false);
  // Even a ready state for another account is invisible to the current one.
  assert.equal(visibleCollaborative(state, me).data, null);
  assert.equal(calls, 2);
});

test("failures, timeouts and malformed responses fall back to own-category order", async () => {
  const profile = buildRentalPreferences([rental(uuid(11))], listings, me, today)!;
  const visible = excludeOwnListings(listings, me);
  for (const request of [async () => { throw new Error("offline"); }, async () => { throw new DOMException("timeout", "TimeoutError"); }, async () => ({ source: "collaborative", items: [{ listingId: uuid(10), score: 7 }] })]) {
    let state: CollaborativeState = anonymousCollaborative;
    loadCollaborative(me, request, (update) => { state = update(state); });
    await flush();
    assert.equal(state.status, "error");
    assert.equal(state.data, null);
    assert.deepEqual(ids(personaliseRecommended(visible, "recommended", profile, state.data)), [11, 12, 10, 13]);
  }
});

test("a keepPrevious refresh keeps previous scores for the same account until new ones land", async () => {
  let state: CollaborativeState = { userId: me, status: "ready", data: collab([[10, 1]]) };
  let resolve!: (value: unknown) => void;
  loadCollaborative(me, () => new Promise((done) => { resolve = done; }), (update) => { state = update(state); }, true);
  assert.equal(state.status, "ready");
  assert.equal(state.data!.scores.get(uuid(10)), 1);
  resolve({ source: "none", items: [] });
  await flush();
  assert.equal(hasCollaborativeSignal(state.data), false);
  // keepPrevious never carries another account's scores over.
  state = { userId: other, status: "ready", data: collab([[10, 1]]) };
  loadCollaborative(me, () => new Promise(() => {}), (update) => { state = update(state); }, true);
  assert.deepEqual([state.userId, state.status, state.data], [me, "loading", null]);
});
