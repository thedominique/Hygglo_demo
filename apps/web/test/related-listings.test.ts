import assert from "node:assert/strict";
import { test } from "node:test";
import type { Listing } from "@demo/contracts";
import { relatedHeading, relatedListings } from "../lib/related-listings";

const mk = (n: number, category: string, owner?: string): Listing => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, title: `T${n}`, description: "d", category, city: "Stockholm", dailyPriceSek: 100,
  ...(owner ? { owner: { id: `10000000-0000-4000-8000-00000000000${owner}`, name: `Owner ${owner}` } } : {}),
});

test("prefers same owner, then category, excludes current, caps results", () => {
  const cur = mk(1, "tools", "1");
  const all = [cur, mk(2, "tools"), mk(3, "bikes", "1"), mk(4, "tools", "2"), mk(5, "tools"), mk(6, "tools"), mk(7, "camping")];
  const items = relatedListings(cur, all, 4);
  assert.deepEqual(items.map((i) => [i.listing.title, i.reason]), [["T3", "same-owner"], ["T2", "same-category"], ["T4", "same-category"], ["T5", "same-category"]]);
  assert.equal(relatedHeading(items, "Owner 1"), "More from this owner and similar items");
});

test("no match is empty; same-owner-only and category-only headings are honest", () => {
  const cur = mk(1, "tools");
  assert.deepEqual(relatedListings(cur, [cur, mk(2, "bikes")]), []);
  assert.equal(relatedHeading(relatedListings(cur, [mk(2, "tools")])), "Related items");
  const owned = mk(1, "tools", "1");
  assert.equal(relatedHeading(relatedListings(owned, [mk(3, "bikes", "1")]), "Owner 1"), "More from Owner 1");
});
