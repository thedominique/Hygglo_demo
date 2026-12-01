import assert from "node:assert/strict";
import { test } from "node:test";
import type { CatalogueResponse, Listing } from "@demo/contracts";
import {
  EMPTY_FILTERS, MAX_QUERY, activeFilterCount, alternativeCards, alternativeReason, appendPage, applyAssist, assistChips, assistErrorMessage, catalogueErrorMessage,
  cataloguePath, dateRangeError, describeRemovalError, expandLabel, filtersError, filtersKey, hasSearchFilters, normaliseFilters, parseCataloguePage, parseCategories,
  planAlternatives, catalogueSummary, removalSuccessText, sanitizeAssistFilters, SORT_OPTIONS, wantedRoute, type CatalogueFilters,
} from "../src/lib/catalogueSearch";

const id = (n: number) => `3f0c6a2e-1b7d-4c55-9a8e-${String(n).padStart(12, "0")}`;
const listing = (n: number, patch: Partial<Listing> = {}): Listing => ({ id: id(n), title: `Item ${n}`, description: "Fictional.", category: "tools", city: "Malmö", dailyPriceSek: 100 + n, ...patch });
const page = (items: Listing[], patch: Partial<CatalogueResponse> = {}): CatalogueResponse => ({ items, total: items.length, nextOffset: null, cities: ["Malmö"], nextAvailable: {}, ranking: { source: "none", completedRentals: 0 }, ...patch });
const f = (patch: Partial<CatalogueFilters> = {}): CatalogueFilters => ({ ...EMPTY_FILTERS, ...patch });
const today = "2026-11-28";

test("default catalogue request has no dates, recommended sort and the first bounded page", () => {
  assert.equal(cataloguePath(EMPTY_FILTERS), "/catalogue?sort=recommended&offset=0&limit=12");
  assert.equal(EMPTY_FILTERS.startDate, "");
  assert.equal(EMPTY_FILTERS.endDate, "");
});

test("search runs on the server with every filter encoded without URLSearchParams", () => {
  const path = cataloguePath(f({ q: "  tält  för   fjäll ", category: "outdoor", city: "Umeå", occasion: "ski-trip", startDate: "2026-12-01", endDate: "2026-12-03", sort: "price-asc" }), 24);
  assert.equal(path, "/catalogue?q=t%C3%A4lt%20f%C3%B6r%20fj%C3%A4ll&category=outdoor&city=Ume%C3%A5&occasion=ski-trip&startDate=2026-12-01&endDate=2026-12-03&sort=price-asc&offset=24&limit=12");
  assert.equal(cataloguePath(f({ q: "a&b=c" })), "/catalogue?q=a%26b%3Dc&sort=recommended&offset=0&limit=12");
});

test("half date ranges, unknown occasions and sorts are never sent", () => {
  assert.doesNotMatch(cataloguePath(f({ startDate: "2026-12-01" })), /Date/);
  assert.doesNotMatch(cataloguePath(f({ occasion: "wedding" })), /occasion/);
  assert.match(cataloguePath(f({ sort: "bogus" as never })), /sort=recommended/);
  assert.match(cataloguePath(f(), 0, 999), /limit=24$/);
  assert.equal(filtersKey(f({ q: "drill" })), filtersKey(normaliseFilters(f({ q: " drill " }))));
});

test("nearest sort measures from an explicitly chosen supported city, never sent otherwise", () => {
  assert.match(cataloguePath(f({ sort: "nearest", nearCity: "Malmö" })), /sort=nearest&nearCity=Malm%C3%B6&offset/);
  assert.doesNotMatch(cataloguePath(f({ sort: "price-asc", nearCity: "Malmö" })), /nearCity/);
  assert.doesNotMatch(cataloguePath(f({ sort: "nearest", nearCity: "Paris" })), /nearCity/);
  assert.notEqual(filtersKey(f({ sort: "nearest", nearCity: "Malmö" })), filtersKey(f({ sort: "nearest", nearCity: "Uppsala" })));
});

test("date rules match the web filter", () => {
  assert.equal(dateRangeError("", "", today), null);
  assert.equal(dateRangeError("2026-12-01", "", today), "Choose a valid start and end date.");
  assert.equal(dateRangeError("2026-02-30", "2026-03-01", today), "Choose a valid start and end date.");
  assert.equal(dateRangeError("2026-11-27", "2026-11-29", today), "Choose today or a future start date.");
  assert.equal(dateRangeError("2026-12-05", "2026-12-01", today), "The end date must be on or after the start date.");
  assert.equal(dateRangeError("2026-12-01", "2026-12-30", today), null);
  assert.equal(dateRangeError("2026-12-01", "2026-12-31", today), "Choose a rental period of at most 30 days.");
  assert.equal(filtersError(f({ q: "x".repeat(MAX_QUERY + 1) }), today), "Use at most 100 characters.");
});

test("pages parse strictly and append without duplicates", () => {
  const first = parseCataloguePage(page([listing(1), listing(2)], { total: 3, nextOffset: 2, nextAvailable: { [id(1)]: "2026-12-01" } }));
  const second = page([listing(2), listing(3)], { total: 3, nextOffset: null, cities: ["Umeå"], nextAvailable: { [id(3)]: null } });
  const merged = appendPage(first, second);
  assert.deepEqual(merged.items.map((item) => item.id), [id(1), id(2), id(3)]);
  assert.equal(merged.nextOffset, null);
  assert.deepEqual(merged.cities, ["Malmö", "Umeå"]);
  assert.deepEqual(merged.nextAvailable, { [id(1)]: "2026-12-01", [id(3)]: null });
  assert.throws(() => parseCataloguePage({ items: [{ title: "bad" }] }), (error: unknown) => (error as { code?: string }).code === "invalid_response");
  assert.deepEqual(parseCategories({ items: [{ slug: "tools", name: "Tools" }] }), [{ slug: "tools", name: "Tools" }]);
  assert.deepEqual(parseCategories({ nope: true }), []);
});

test("filter counts and searching flags", () => {
  assert.equal(hasSearchFilters(EMPTY_FILTERS), false);
  assert.equal(hasSearchFilters(f({ city: "Malmö" })), true);
  assert.equal(activeFilterCount(f({ category: "tools", startDate: "2026-12-01", endDate: "2026-12-02", sort: "price-asc" })), 3);
  assert.ok(SORT_OPTIONS.some((option) => option.value === "nearest"));
});

test("catalogue errors are honest and keep the saved place", () => {
  assert.match(catalogueErrorMessage({ status: 0 }, false), /connection/);
  assert.match(catalogueErrorMessage({ status: 503 }, false), /temporarily unavailable/);
  assert.equal(catalogueErrorMessage({ status: 503 }, true), "We couldn’t load more items. Try again; your place is saved.");
  assert.match(catalogueErrorMessage({ status: 401 }, true), /Sign in again/);
});

test("alternatives are bounded, separate and explicit", () => {
  const filters = f({ q: "tent", city: "Umeå", startDate: "2026-12-01", endDate: "2026-12-02" });
  const plans = planAlternatives(filters, [{ category: "outdoor" }, { category: "outdoor" }, { category: "tools" }]);
  assert.deepEqual(plans.map((plan) => plan.kind), ["other-cities", "same-category"]);
  assert.equal(plans[0]!.filters.city, "");
  assert.equal(plans[0]!.filters.startDate, "2026-12-01");
  assert.deepEqual({ q: plans[1]!.filters.q, category: plans[1]!.filters.category, city: plans[1]!.filters.city }, { q: "", category: "outdoor", city: "Umeå" });
  assert.match(plans[1]!.path, /limit=8$/);
  assert.deepEqual(planAlternatives(f({ city: "Umeå" }), []), []);
  const cards = alternativeCards(plans, [[listing(1, { city: "Umeå" }), listing(2, { city: "Luleå" }), listing(9)], [listing(2, { category: "outdoor" }), listing(3, { category: "outdoor" }), listing(4, { category: "tools" })]], new Set([id(9)]));
  assert.deepEqual(cards.map((card) => [card.listing.id, card.kind]), [[id(2), "other-cities"], [id(3), "same-category"]]);
  const name = (slug: string) => (slug === "outdoor" ? "Outdoor" : slug);
  assert.equal(alternativeReason(cards[0]!, plans[0], name), "Same search, in Luleå — outside Umeå");
  assert.equal(alternativeReason(cards[1]!, plans[1], name), "Same category as your matches (Outdoor) — broader item search");
  assert.equal(expandLabel(plans[0]!, name), "Search all cities");
  assert.equal(expandLabel(plans[1]!, name), "Show all Outdoor in Umeå");
});

test("assistant output is validated before an explicit apply", () => {
  const known = { categories: ["tools", "outdoor"], cities: ["Umeå", "Malmö"], today };
  const ok = sanitizeAssistFilters({ q: " tent ", category: "outdoor", city: "umeå", startDate: "", endDate: "" }, known);
  assert.deepEqual(ok, { filters: { q: "tent", category: "outdoor", city: "Umeå", startDate: "", endDate: "" }, issues: [] });
  const bad = sanitizeAssistFilters({ q: "", category: "boats", city: "Paris", startDate: "2026-01-01", endDate: "2026-01-02" }, known);
  assert.equal(bad.issues.length, 3);
  assert.deepEqual(bad.filters, { q: "", category: "", city: "", startDate: "", endDate: "" });
  assert.deepEqual(applyAssist(f({ occasion: "party", sort: "price-desc", q: "old" }), ok.filters), f({ q: "tent", category: "outdoor", city: "Umeå", sort: "price-desc" }));
  assert.deepEqual(assistChips(ok.filters, (slug) => slug.toUpperCase()).map((chip) => chip.label), ["Item: tent", "Category: OUTDOOR", "Near: Umeå"]);
  assert.match(assistErrorMessage({ status: 429 }), /Too many/);
});

test("wanted CTA carries only the committed search and its source", () => {
  assert.deepEqual(wantedRoute(null), { name: "wanted" });
  assert.deepEqual(wantedRoute({ filters: f({ q: " tent ", city: "Umeå", category: "outdoor", startDate: "2026-12-01", endDate: "2026-12-02" }), source: "ai-search" }),
    { name: "wanted", searchSource: "ai-search", query: "tent", city: "Umeå", category: "outdoor", startDate: "2026-12-01", endDate: "2026-12-02" });
  assert.deepEqual(wantedRoute({ filters: f({ startDate: "2026-12-01" }), source: "traditional" }), { name: "wanted", searchSource: "traditional" });
});

test("removal errors use the web wording and never claim success", () => {
  assert.equal(describeRemovalError(401, "", "").signIn, true);
  assert.equal(describeRemovalError(409, "payment_unresolved", "").text, "This listing can't be removed yet. A payment is still being resolved. Wait for its final status first.");
  assert.equal(describeRemovalError(409, "removal_retry", "").blocked, false);
  assert.match(describeRemovalError(0, "", "").text, /interrupted/);
  assert.equal(removalSuccessText("Drill"), "Drill was removed. Any pending requests were declined and their money returned to the renters.");
});

test("catalogue summary never exposes ranking, scores, history or neutral wording", () => {
  const forbidden = /histor|score|neutral|popular|ranking|similar renters|your rentals|rental interests|personali[sz]/i;
  const ranked = page([listing(1), listing(2)], { total: 40, ranking: { source: "hybrid", completedRentals: 7 } });
  for (const sort of SORT_OPTIONS.map((option) => option.value)) {
    for (const filters of [f({ sort }), f({ sort, q: "tent", startDate: "2026-12-01", endDate: "2026-12-02" })]) {
      const summary = catalogueSummary(ranked, 2, filters);
      for (const line of [summary.count, ...summary.notices]) assert.doesNotMatch(line, forbidden, line);
    }
  }
  assert.equal(catalogueSummary(ranked, 2, f()).count, "40 items · 2 shown");
  assert.match(catalogueSummary({ total: 1250 }, 12, f({ q: "x" })).count, /^1,250 items matching your filters · 12 shown$/);
});

test("no native catalogue or detail source renders ranking or history explanations", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const file of ["CatalogueScreen.tsx", "components.tsx", "ListingDetailScreen.tsx", "lib/catalogueSearch.ts"]) {
    const text = await readFile(new URL(`../src/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /Recommended order|new items start neutral|Item rental history|similar renters|item popularity|rental interests/i, file);
  }
});
