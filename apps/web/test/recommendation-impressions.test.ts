import assert from "node:assert/strict";
import test from "node:test";
import { createImpressionTracker, impressionsEnabled, parseRecommendationStats, type ImpressionBatch } from "../lib/recommendation-impressions";
import { observeImpressions } from "../components/use-recommendation-impressions";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function timers() {
  const queue = new Map<number, () => void>(); let next = 1;
  return { queue, set: (fn: () => void) => { queue.set(next, fn); return next++; }, clear: (handle: unknown) => { queue.delete(handle as number); },
    run: () => { for (const [key, fn] of [...queue]) { queue.delete(key); fn(); } } };
}

test("only signed-in Recommended sort with a known ranking source reports", () => {
  assert.equal(impressionsEnabled("u", "recommended", "hybrid"), true);
  assert.equal(impressionsEnabled("u", "recommended", "none"), true);
  assert.equal(impressionsEnabled(null, "recommended", "hybrid"), false);
  assert.equal(impressionsEnabled("u", "price-asc", "hybrid"), false);
  assert.equal(impressionsEnabled("u", "recommended", undefined), false);
  assert.equal(impressionsEnabled("u", "recommended", "evil"), false);
});

test("tracker dedupes, batches to 24 and never throws when sending fails", async () => {
  const sent: ImpressionBatch[] = []; const clock = timers();
  const tracker = createImpressionTracker(async (batch) => { sent.push(batch); throw new Error("offline"); }, "history", clock);
  tracker.seen(id(1)); tracker.seen(id(1)); tracker.seen(id(1).toUpperCase()); tracker.seen("not-an-id");
  assert.equal(sent.length, 0);
  clock.run();
  assert.deepEqual(sent, [{ rankingSource: "history", listingIds: [id(1)] }]);
  tracker.seen(id(1)); clock.run();
  assert.equal(sent.length, 1, "already reported ids are not resent by repeated observer callbacks");
  for (let n = 2; n <= 26; n++) tracker.seen(id(n));
  assert.equal(sent.length, 2); assert.equal(sent[1]!.listingIds.length, 24);
  clock.run();
  assert.deepEqual(sent[2]!.listingIds, [id(26)]);
  await new Promise((resolve) => setImmediate(resolve)); // rejected sends were swallowed
  const throwing = createImpressionTracker(() => { throw new Error("sync"); }, "none", clock);
  throwing.seen(id(1)); assert.doesNotThrow(() => throwing.flush());
});

test("dispose drops pending ids so an account switch never sends them under the next account", () => {
  const sent: string[] = []; const clock = timers();
  const first = createImpressionTracker(async () => { sent.push("first"); }, "hybrid", clock);
  first.seen(id(1)); first.dispose(); clock.run(); first.seen(id(2)); first.flush();
  assert.equal(sent.length, 0);
  const second = createImpressionTracker(async (batch) => { sent.push(`second:${batch.listingIds.join()}`); }, "hybrid", clock);
  second.seen(id(1)); clock.run();
  assert.deepEqual(sent, [`second:${id(1)}`]);
});

test("observer reports only cards at least half visible, not rendered off-screen ones", () => {
  const seen: string[] = []; let callback: IntersectionObserverCallback | null = null; const observed: Element[] = []; let disconnected = false;
  class FakeObserver { constructor(cb: IntersectionObserverCallback) { callback = cb; } observe(element: Element) { observed.push(element); } disconnect() { disconnected = true; } }
  const card = (n: number) => ({ dataset: { listingId: id(n) } }) as unknown as Element;
  const cards = [card(1), card(2), card(3)];
  const stop = observeImpressions({ querySelectorAll: () => cards }, { seen: (value) => seen.push(value) }, FakeObserver);
  assert.equal(observed.length, 3);
  const entry = (target: Element, isIntersecting: boolean, intersectionRatio: number) => ({ target, isIntersecting, intersectionRatio }) as IntersectionObserverEntry;
  callback!([entry(cards[0]!, true, 0.6), entry(cards[1]!, true, 0.2), entry(cards[2]!, false, 0)], {} as IntersectionObserver);
  assert.deepEqual(seen, [id(1)]);
  stop(); assert.equal(disconnected, true);
  assert.doesNotThrow(() => observeImpressions({ querySelectorAll: () => cards }, { seen: () => undefined }, undefined)());
});

test("stats parser accepts only the exact descriptive shape", () => {
  const good = { algorithmVersion: "recommended-v2-popularity", attributionWindowDays: 7, impressions: 3, shownListings: 2, completedRentals: 1,
    attributedRentals: 1, attributedListings: 1, conversionRate: 0.5, label: "descriptive" };
  assert.deepEqual(parseRecommendationStats(good), good);
  assert.deepEqual(parseRecommendationStats({ ...good, conversionRate: null }), { ...good, conversionRate: null });
  for (const bad of [null, "x", { ...good, label: "causal" }, { ...good, impressions: -1 }, { ...good, conversionRate: 2 },
    { ...good, attributionWindowDays: 30 }, { ...good, extra: 1 }, { ...good, algorithmVersion: "x".repeat(81) }]) assert.equal(parseRecommendationStats(bad), null);
});
