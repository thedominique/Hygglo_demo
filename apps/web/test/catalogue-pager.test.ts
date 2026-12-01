import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogueQuerySchema, type CatalogueResponse, type Listing } from "@demo/contracts";
import { allowAutomaticCatalogueLoad, cataloguePageParams, CataloguePager, nearestCatalogueCity } from "../lib/catalogue-pager";
import { emptyFilters } from "../lib/catalogue-search";
import { fetchCataloguePage } from "../lib/catalogue-page-request";

const item = (number: number): Listing => ({ id: `1450b79c-66a4-42a7-9a7c-${String(number).padStart(12, "0")}`, title: `Item ${number}`, description: "Fictional listing", category: "outdoor", city: "Stockholm", dailyPriceSek: number });
const page = (ids: number[], nextOffset: number | null, total = 36): CatalogueResponse => ({ items: ids.map(item), nextOffset, total, cities: ["Stockholm", "Göteborg"], nextAvailable: Object.fromEntries(ids.map((id) => [item(id).id, null])), ranking: { source: "none", completedRentals: 0 } });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

test("pager serializes calls, deduplicates IDs, keeps full total and server offset", async () => {
  const request = deferred<CatalogueResponse>();
  const offsets: number[] = [];
  const pager = new CataloguePager(async (offset) => { offsets.push(offset); return request.promise; }, page([1, 2], 12));
  const first = pager.load();
  await pager.load();
  assert.deepEqual(offsets, [12]);
  request.resolve(page([2, 3], 24, 108));
  await first;
  assert.deepEqual(pager.snapshot().page?.items.map((value) => value.id), [1, 2, 3].map((id) => item(id).id));
  assert.equal(pager.snapshot().page?.nextOffset, 24);
  assert.equal(pager.snapshot().page?.total, 108);
});

test("failure retries exactly the missing page and keeps the prior cards", async () => {
  const offsets: number[] = [];
  const pager = new CataloguePager(async (offset) => { offsets.push(offset); if (offsets.length === 1) throw new Error("offline"); return page([13], null); }, page([1], 12));
  await pager.load();
  assert.ok(pager.snapshot().error);
  assert.equal(pager.snapshot().page?.items.length, 1);
  await pager.load();
  assert.deepEqual(offsets, [12, 12]);
  assert.equal(pager.snapshot().error, null);
  assert.equal(pager.snapshot().page?.items.length, 2);
  await pager.load();
  assert.deepEqual(offsets, [12, 12]);
});

test("filter/account switch cancels transport and ignores even a late success", async () => {
  const oldRequest = deferred<CatalogueResponse>();
  let signal!: AbortSignal;
  const oldPager = new CataloguePager(async (_, nextSignal) => { signal = nextSignal; return oldRequest.promise; }, page([1], 12));
  const loading = oldPager.load();
  oldPager.cancel();
  assert.equal(signal.aborted, true);
  const newPager = new CataloguePager(async () => page([5], null, 1));
  await newPager.load();
  oldRequest.resolve(page([2], null));
  await loading;
  assert.deepEqual(oldPager.snapshot().page?.items.map((value) => value.id), [item(1).id]);
  assert.deepEqual(newPager.snapshot().page?.items.map((value) => value.id), [item(5).id]);
});

test("cancel/retry generation rejects obsolete failures and allows a clean replacement request", async () => {
  const oldRequest = deferred<CatalogueResponse>();
  const pager = new CataloguePager(async () => oldRequest.promise);
  const oldLoading = pager.load();
  pager.cancel();
  oldRequest.reject(new Error("late failure"));
  await oldLoading;
  assert.equal(pager.snapshot().loading, false);
  assert.equal(pager.snapshot().error, null);
});

test("bad non-advancing cursors fail without dropping the retry offset", async () => {
  const pager = new CataloguePager(async () => page([2], 12), page([1], 12));
  await pager.load();
  assert.ok(pager.snapshot().error);
  assert.equal(pager.snapshot().page?.nextOffset, 12);
});

test("coarse nearest city is the only location parameter; saving data disables auto load", () => {
  const nearCity = nearestCatalogueCity({ latitude: 57.71, longitude: 11.97 });
  assert.equal(nearCity, "Göteborg");
  assert.equal(nearestCatalogueCity({ latitude: NaN, longitude: 1 }), undefined);
  const params = cataloguePageParams({ ...emptyFilters, sort: "nearest", q: "tent & camera" }, 12, nearCity);
  assert.equal(params.get("nearCity"), "Göteborg");
  assert.equal(params.get("limit"), "12");
  assert.equal(params.get("offset"), "12");
  assert.ok(!params.toString().includes("latitude"));
  assert.equal(cataloguePageParams(emptyFilters, 0, nearCity).get("nearCity"), null);
  assert.equal(allowAutomaticCatalogueLoad(), true);
  assert.equal(allowAutomaticCatalogueLoad({ saveData: true }), false);
  assert.equal(allowAutomaticCatalogueLoad({ effectiveType: "2g" }), false);
});

test("SSR first page is session-aware, uncached, bounded and validates the payload", async () => {
  const result = await fetchCataloguePage("http://127.0.0.1:4000/prefix", catalogueQuerySchema.parse({ limit: 12, offset: 0, sort: "recommended", q: "tent" }), "server-only-cookie", async (url, options) => {
    assert.equal(url.pathname, "/prefix/v1/catalogue");
    assert.equal(url.searchParams.get("limit"), "12");
    assert.equal(url.searchParams.get("q"), "tent");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    assert.equal(new Headers(options.headers).get("Cookie"), "demo_session=server-only-cookie");
    return Response.json(page([1], null, 1));
  });
  assert.equal(result.total, 1);
  await assert.rejects(fetchCataloguePage("http://127.0.0.1:4000", catalogueQuerySchema.parse({ limit: 12, offset: 0, sort: "recommended" }), undefined, async () => Response.json({ items: [] })), /temporarily unavailable/);
});
