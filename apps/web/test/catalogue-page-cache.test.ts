import { test } from "node:test";
import assert from "node:assert/strict";
import type { CatalogueResponse } from "@demo/contracts";
import { CATALOGUE_CACHE_ENTRIES, CATALOGUE_CACHE_ITEMS, cachedCatalogueQueries, claimCatalogueIdentity, clearCataloguePages, noteHistoryTraversal, restoreCataloguePages, saveCataloguePages } from "../lib/catalogue-page-cache";

const page = (n: number) => ({ items: Array.from({ length: n }, (_, i) => ({ id: String(i) })), total: n, offset: 0, limit: 12 }) as unknown as CatalogueResponse;

test("restores only during history traversal", () => {
  clearCataloguePages(); claimCatalogueIdentity("anna");
  saveCataloguePages("anna", "q=a", page(36));
  noteHistoryTraversal(false);
  assert.equal(restoreCataloguePages("anna", "q=a"), null, "fresh navigation fetches");
  noteHistoryTraversal(true);
  assert.equal(restoreCataloguePages("anna", "q=a")?.items.length, 36);
  noteHistoryTraversal(false);
});

test("identity switch empties the cache and ignores late writes for the old identity", () => {
  clearCataloguePages(); claimCatalogueIdentity("anna");
  saveCataloguePages("anna", "q=a", page(24));
  claimCatalogueIdentity("bo");
  saveCataloguePages("anna", "q=a", page(24)); // late response for the previous account
  noteHistoryTraversal(true);
  assert.equal(restoreCataloguePages("bo", "q=a"), null);
  assert.deepEqual(cachedCatalogueQueries(), []);
  noteHistoryTraversal(true);
  claimCatalogueIdentity("anna");
  assert.equal(restoreCataloguePages("anna", "q=a"), null, "switching back does not resurrect old pages");
  noteHistoryTraversal(false);
});

test("bounded by entries and items", () => {
  clearCataloguePages(); claimCatalogueIdentity("anonymous");
  for (let i = 0; i < CATALOGUE_CACHE_ENTRIES + 2; i++) saveCataloguePages("anonymous", `q=${i}`, page(12));
  assert.equal(cachedCatalogueQueries().length, CATALOGUE_CACHE_ENTRIES);
  assert.ok(!cachedCatalogueQueries().includes("q=0"), "oldest evicted");
  saveCataloguePages("anonymous", "big", page(CATALOGUE_CACHE_ITEMS + 1));
  assert.ok(!cachedCatalogueQueries().includes("big"));
});
