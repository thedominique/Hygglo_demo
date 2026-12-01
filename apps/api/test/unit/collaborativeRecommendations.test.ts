import assert from "node:assert/strict";
import { test } from "node:test";
import { collaborativeRecommendations as recommend, RECOMMENDATION_LIMITS, type PositiveInteraction } from "../../src/collaborativeRecommendations.ts";

const listings = ["a", "b", "c", "d", "owned"].map((id) => ({ id, ownerId: id === "owned" ? "A" : "owner" }));
const signals = (userId: string, ids: string[], weight: 2 = 2): PositiveInteraction[] => ids.map((listingId) => ({ userId, listingId, weight }));
const abc = [...signals("A", ["a", "b"]), ...signals("B", ["a", "b", "c", "d", "owned"]), ...signals("C", ["a", "b", "c", "d", "owned"])];

test("A/B/C: two overlaps and two supporters; cosine weighted by max signal with stable ID ties", () => {
  const result = recommend("A", listings, abc);
  assert.equal(result.source, "collaborative");
  assert.deepEqual(result.items, [{ listingId: "c", score: 1 }, { listingId: "d", score: 1 }]);
  assert.deepEqual(recommend("A", listings, [...abc].reverse()), result);
});
test("one neighbor, one shared item, cold start and private single-support candidates fall back", () => {
  assert.deepEqual(recommend("A", listings, abc.filter((s) => s.userId !== "C")), { items: [], source: "none" });
  assert.equal(recommend("A", listings, abc.filter((s) => s.listingId !== "b")).source, "none");
  assert.equal(recommend("new", listings, abc).source, "none");
  const partial = abc.filter((s) => !(s.userId === "C" && s.listingId === "c"));
  assert.deepEqual(recommend("A", listings, partial).items.map((item) => item.listingId), ["d"]);
});
test("duplicate completed rentals never add weight; obsolete favorite weight1 is ignored", () => {
  assert.deepEqual(recommend("A", listings, [...abc, ...abc, ...abc]), recommend("A", listings, abc));
  const favorites = abc.map((action) => ({ ...action, weight: 1 })) as unknown as PositiveInteraction[];
  assert.deepEqual(recommend("A", listings, favorites), { items: [], source: "none" });
  assert.deepEqual(recommend("A", listings, [...abc, ...favorites]), recommend("A", listings, abc));
});
test("current positive items, all own-item signals, and missing catalogue IDs are excluded", () => {
  const additions = [...signals("A", ["owned", "missing"]), ...signals("B", ["missing"]), ...signals("C", ["missing"])];
  assert.deepEqual(recommend("A", listings, [...abc, ...additions]), recommend("A", listings, abc));
  const selfOwned = listings.map((l) => ({ ...l, ownerId: l.id === "a" ? "B" : l.ownerId }));
  assert.equal(recommend("A", selfOwned, abc).source, "none");
  assert.deepEqual(recommend("A", listings, [...abc, ...signals("A", ["c"])]).items.map((i) => i.listingId), ["d"]);
});
test("weighted cosine uses full profiles, normalized support includes all eligible neighbors", () => {
  const actions = [...signals("A", ["a", "b"], 2), ...signals("B", ["a", "b", "c"], 2),
    ...signals("C", ["a", "b", "c"]), ...signals("D", ["a", "b"])];
  const sim = 2 / Math.sqrt(6);
  const expected = (sim + sim) / (sim + sim + 1);
  assert.ok(Math.abs(recommend("A", listings, actions).items[0]!.score - expected) < 1e-12);
});
test("snapshot overflow returns none rather than partial profiles", () => {
  const tooMany = Array.from({ length: RECOMMENDATION_LIMITS.listings + 1 }, (_, i) => ({ id: `${i}`, ownerId: null }));
  assert.equal(recommend("A", tooMany, abc).source, "none");
});
