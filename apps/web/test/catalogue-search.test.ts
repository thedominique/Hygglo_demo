import assert from "node:assert/strict";
import { test } from "node:test";
import type { Availability, Listing } from "@demo/contracts";
import { candidateListings, excludeOwnListings, cityCentres, dateRangeError, distanceKm, emptyFilters, fetchCandidateAvailability, filtersFromUrl, filtersUrl, isCalendarDate, listingDistance, nextAvailableDay, parseCatalogueFilters, rangeAvailable, searchListings, sortedCities, validCoordinates } from "../lib/catalogue-search";

const items: Listing[] = [
  { id: "one", title: "Tent", description: "Room for two", category: "outdoor", city: "Stockholm", dailyPriceSek: 150 },
  { id: "two", title: "Camera", description: "A fictional camera", category: "photo", city: "Göteborg", dailyPriceSek: 250 },
  { id: "three", title: "Drill", description: "For your tent pegs", category: "tools", city: "Malmö", dailyPriceSek: 50 },
];
const available = (blocked: Availability["blocked"] = []): Availability => ({ listingId: "one", owner: { id: "owner", name: "Fictional" }, today: "2026-11-27", maxDate: "2027-02-27", blocked, checkoutAvailable: true, checkoutMaxTotalSek: 1000 });
const ids = (values: Listing[]) => values.map((item) => item.id);

test("text covers title, description and city; category and city combine", () => {
  assert.deepEqual(ids(candidateListings(items, { ...emptyFilters, q: "TENT" })), ["one", "three"]);
  assert.deepEqual(ids(candidateListings(items, { ...emptyFilters, q: "göte" })), ["two"]);
  assert.deepEqual(ids(candidateListings(items, { ...emptyFilters, category: "outdoor", city: "Stockholm" })), ["one"]);
  assert.deepEqual(candidateListings(items, { ...emptyFilters, category: "outdoor", city: "Malmö" }), []);
});
test("price order is stable and does not mutate public input", () => {
  assert.deepEqual(ids(searchListings(items, { ...emptyFilters, sort: "price-asc" })), ["three", "one", "two"]);
  assert.deepEqual(ids(searchListings(items, { ...emptyFilters, sort: "price-desc" })), ["two", "one", "three"]);
  assert.deepEqual(ids(items), ["one", "two", "three"]);
});
test("bounded shared URL validation rejects duplicates, invalid sorts and excessive values", () => {
  assert.equal(parseCatalogueFilters({ q: ["a", "b"] }), null);
  for (const key of ["category", "city", "sort", "startDate", "endDate"]) assert.equal(parseCatalogueFilters({ [key]: ["x"] }), null);
  assert.equal(parseCatalogueFilters({ q: "x".repeat(101) }), null);
  assert.equal(parseCatalogueFilters({ city: "x".repeat(101) }), null);
  assert.equal(parseCatalogueFilters({ sort: "wrong" }), null);
  const filters = { ...emptyFilters, q: " tent & camera ", city: "Göteborg", sort: "nearest" as const };
  const url = filtersUrl(filters);
  assert.doesNotMatch(url, /latitude|longitude/);
  assert.deepEqual(filtersFromUrl(new URL(url, "http://demo").searchParams, "2026-11-27"), { ...filters, q: filters.q.trim() });
  assert.equal(filtersFromUrl(new URLSearchParams("city=a&city=b"), "2026-11-27"), null);
});
test("calendar and inclusive date range validation reject past, reversed, invalid and >30-day periods", () => {
  assert.equal(isCalendarDate("2026-02-29"), false);
  assert.equal(isCalendarDate("2028-02-29"), true);
  assert.equal(isCalendarDate("2026-13-01"), false);
  assert.equal(dateRangeError("", "", "2026-11-27"), null);
  for (const range of [["2026-11-26", "2026-11-27"], ["2026-11-28", "2026-11-27"], ["2026-11-27", "2026-12-27"], ["2026-11-27", ""]]) assert.ok(dateRangeError(range[0]!, range[1]!, "2026-11-27"));
  assert.equal(dateRangeError("2026-11-27", "2026-12-26", "2026-11-27"), null);
});
test("availability is inclusive, advances across adjacent blocks, and keeps unknowns out of date results", () => {
  const value = available([{ startDate: "2026-11-28", endDate: "2026-11-29" }, { startDate: "2026-11-27", endDate: "2026-11-27" }]);
  assert.equal(rangeAvailable(value, "2026-11-29", "2026-11-30"), false);
  assert.equal(rangeAvailable(value, "2026-11-30", "2026-12-01"), true);
  assert.equal(rangeAvailable(value, "2027-02-27", "2027-02-28"), false);
  assert.equal(nextAvailableDay(value), "2026-11-30");
  assert.equal(nextAvailableDay(available([{ startDate: "2026-11-27", endDate: "2027-02-27" }])), null);
  const map = { one: value, two: available() };
  assert.deepEqual(ids(searchListings(items, { ...emptyFilters, sort: "availability" }, map)), ["two", "one", "three"]);
  assert.deepEqual(ids(searchListings(items, { ...emptyFilters, startDate: "2026-11-27", endDate: "2026-11-28" }, map)), ["two"]);
});
test("Haversine and nearest use approximate city centres; no permission means stable order", () => {
  assert.equal(distanceKm(cityCentres.Stockholm!, cityCentres.Stockholm!), 0);
  const distance = distanceKm(cityCentres.Stockholm!, cityCentres.Göteborg!);
  assert.ok(distance > 390 && distance < 400);
  assert.deepEqual(ids(searchListings(items, { ...emptyFilters, sort: "nearest" })), ids(items));
  assert.deepEqual(ids(searchListings(items, { ...emptyFilters, sort: "nearest" }, {}, cityCentres.Malmö)), ["three", "two", "one"]);
  assert.equal(listingDistance({ ...items[0]!, city: "Unknown" }, cityCentres.Stockholm), undefined);
  assert.equal(validCoordinates({ latitude: NaN, longitude: 0 }), false);
  assert.equal(validCoordinates({ latitude: 91, longitude: 0 }), false);
  assert.equal(validCoordinates(cityCentres.Stockholm!), true);
});
test("calendar loading bounds concurrency to six, retains unknown failures, and stops scheduling on abort", async () => {
  const ids = Array.from({ length: 30 }, (_, index) => String(index));
  let active = 0;
  let peak = 0;
  const loaded = await fetchCandidateAvailability(ids, async (id) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active--;
    if (id === "4") throw new Error("Unavailable");
    return { ...available(), listingId: id };
  }, new AbortController().signal);
  assert.equal(peak, 6);
  assert.equal(Object.keys(loaded.items).length, 29);
  assert.deepEqual(loaded.failed, ["4"]);
  const controller = new AbortController();
  let calls = 0;
  await fetchCandidateAvailability(ids, async () => { calls++; controller.abort(); return available(); }, controller.signal);
  assert.equal(calls, 1);
});

test("signed-in user's own listings are excluded before search, candidates and counts", () => {
  const owned: Listing[] = [
    { ...items[0]!, owner: { id: "00000000-0000-4000-8000-000000000001", name: "Me" } },
    { ...items[1]!, owner: { id: "00000000-0000-4000-8000-000000000002", name: "Other" } },
    items[2]!,
  ];
  const me = "00000000-0000-4000-8000-000000000001";
  assert.deepEqual(ids(excludeOwnListings(owned, null)), ["one", "two", "three"]);
  assert.deepEqual(ids(excludeOwnListings(owned, undefined)), ["one", "two", "three"]);
  const visible = excludeOwnListings(owned, me);
  assert.deepEqual(ids(visible), ["two", "three"]);
  assert.equal(searchListings(visible, emptyFilters).length, 2);
  assert.deepEqual(ids(searchListings(visible, { ...emptyFilters, q: "tent" })), ["three"]);
  assert.deepEqual(ids(candidateListings(visible, emptyFilters)), ["two", "three"]);
  assert.deepEqual(ids(excludeOwnListings(owned, "00000000-0000-4000-8000-000000000002")), ["one", "three"]);
});

test("city options use one explicit collation so SSR and browser hydrate the same order", () => {
  const cities = sortedCities(["Uppsala", "Östersund", "Malmö", "Stockholm", "Göteborg", "Karlstad", "Malmö"].map((city) => ({ city })));
  assert.deepEqual(cities, ["Göteborg", "Karlstad", "Malmö", "Stockholm", "Uppsala", "Östersund"]);
  const original = String.prototype.localeCompare;
  // Simulate a runtime whose default locale differs; the result must not change.
  String.prototype.localeCompare = function (this: string, that: string) { return original.call(this, that, "en"); } as typeof original;
  try { assert.deepEqual(sortedCities(cities.map((city) => ({ city }))), cities); } finally { String.prototype.localeCompare = original; }
});

test("newest/oldest sort uses real createdAt, keeps order for ties and puts undated last", () => {
  const mk = (id: string, createdAt?: string) => ({ ...(({ id, title: id, description: id, category: "c", city: "Stockholm", dailyPriceSek: 1 }) as Listing), ...(createdAt ? { createdAt } : {}) });
  const items = [mk("a", "2026-01-02T00:00:00Z"), mk("none1"), mk("b", "2026-03-01T10:00:00Z"), mk("c", "2026-01-02T00:00:00Z"), mk("bad", "nope")];
  const ids = (sort: "created-desc" | "created-asc") => searchListings(items, { ...emptyFilters, sort }).map((item) => item.id);
  assert.deepEqual(ids("created-desc"), ["b", "a", "c", "none1", "bad"]);
  assert.deepEqual(ids("created-asc"), ["a", "c", "b", "none1", "bad"]);
  assert.equal(parseCatalogueFilters({ sort: "created-asc" })?.sort, "created-asc");
  assert.equal(filtersUrl({ ...emptyFilters, sort: "created-desc" }), "/?sort=created-desc#catalogue");
});
