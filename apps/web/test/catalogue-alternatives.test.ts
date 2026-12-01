import test from "node:test";
import assert from "node:assert/strict";
import type { Listing } from "@demo/contracts";
import { ALTERNATIVES_LIMIT, alternativeCards, alternativeReason, expandLabel, hasSearchFilters, matchedCategory, planAlternatives } from "../lib/catalogue-alternatives";
import { emptyFilters, type CatalogueFilters } from "../lib/catalogue-search";

const item = (n: number, title: string, city: string, category: string): Listing => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, title, city, category, description: `Fictional ${title}`, dailyPriceSek: 50 });
const f = (patch: Partial<CatalogueFilters>): CatalogueFilters => ({ ...emptyFilters, ...patch });
const params = (value: string) => Object.fromEntries(new URLSearchParams(value));
const name = (slug: string) => ({ tools: "Tools", photo: "Cameras" }[slug] ?? slug);

test("no alternatives for an unfiltered homepage or a search that names no item", () => {
  assert.equal(hasSearchFilters(emptyFilters), false);
  assert.equal(hasSearchFilters(f({ sort: "price-asc" })), false);
  assert.deepEqual(planAlternatives(emptyFilters, [item(1, "Drill", "Stockholm", "tools")]), []);
  assert.deepEqual(planAlternatives(f({ city: "Stockholm" }), [item(1, "Drill", "Stockholm", "tools")]), []);
  assert.deepEqual(planAlternatives(f({ city: "Stockholm", startDate: "2027-01-01", endDate: "2027-01-02" }), []), []);
  // Zero results, free text, no city or category: nothing to relate to, so no generic fallback.
  assert.deepEqual(planAlternatives(f({ q: "spaceship" }), []), []);
});

test("other cities keeps q, category, occasion, dates and sort; only the city goes", () => {
  const filters = f({ q: "drill", category: "tools", city: "Stockholm", startDate: "2027-01-01", endDate: "2027-01-03", sort: "price-asc" });
  const [other] = planAlternatives(filters, []);
  assert.equal(other!.kind, "other-cities");
  assert.deepEqual(other!.filters, { ...filters, city: "" });
  assert.deepEqual(params(other!.params), { q: "drill", category: "tools", startDate: "2027-01-01", endDate: "2027-01-03", sort: "price-asc", offset: "0", limit: String(ALTERNATIVES_LIMIT) });
  const occasion = planAlternatives(f({ occasion: "ski-trip", city: "Uppsala" }), []);
  assert.equal(params(occasion[0]!.params).occasion, "ski-trip");
});

test("same category uses the explicit category, else the genuine matches, never an invented one", () => {
  const explicit = planAlternatives(f({ q: "drill", category: "tools", city: "Stockholm" }), []);
  assert.equal(explicit.length, 2);
  assert.deepEqual(explicit[1]!.filters, f({ category: "tools", city: "Stockholm" }));
  assert.equal(explicit[1]!.explicitCategory, true);
  const matches = [item(1, "Camera", "Stockholm", "photo"), item(2, "Drill", "Stockholm", "tools"), item(3, "Lens", "Stockholm", "photo")];
  assert.equal(matchedCategory(matches), "photo");
  assert.equal(matchedCategory([item(2, "Drill", "x", "tools"), item(1, "Camera", "x", "photo")]), "tools", "ties go to the first shown");
  const derived = planAlternatives(f({ q: "camera", startDate: "2027-01-01", endDate: "2027-01-02" }), matches);
  assert.equal(derived.length, 1);
  assert.deepEqual(params(derived[0]!.params), { category: "photo", startDate: "2027-01-01", endDate: "2027-01-02", sort: "recommended", offset: "0", limit: "8" });
  assert.equal(derived[0]!.explicitCategory, false);
  // A category-only search would just repeat itself.
  assert.deepEqual(planAlternatives(f({ category: "tools" }), matches), []);
  assert.ok(planAlternatives(f({ q: "a", category: "b", city: "c" }), matches).length <= 2);
});

test("cards drop main results, the chosen city, other categories and duplicates; reasons differ per kind", () => {
  const filters = f({ q: "drill", category: "tools", city: "Stockholm" });
  const plans = planAlternatives(filters, []);
  const main = item(1, "Drill", "Stockholm", "tools");
  const elsewhere = item(2, "Drill", "Uppsala", "tools");
  const local = item(3, "Drill 2", "stockholm ", "tools");
  const saw = item(4, "Saw", "Stockholm", "tools");
  const camera = item(5, "Camera", "Stockholm", "photo");
  const cards = alternativeCards(plans, [[main, elsewhere, local], [main, elsewhere, saw, camera]], new Set([main.id]));
  assert.deepEqual(cards.map((card) => [card.listing.id, card.kind]), [[elsewhere.id, "other-cities"], [saw.id, "same-category"]]);
  assert.equal(alternativeReason(cards[0]!, plans[0], name), "Same search, in Uppsala — outside Stockholm");
  assert.equal(alternativeReason(cards[1]!, plans[1], name), "Same category (Tools) — broader item search");
  const derived = planAlternatives(f({ q: "camera" }), [camera]);
  assert.equal(alternativeReason({ listing: camera, kind: "same-category" }, derived[0], name), "Same category as your matches (Cameras) — broader item search");
  const occasion = planAlternatives(f({ occasion: "ski-trip" }), [camera]);
  assert.deepEqual(occasion[0]!.filters, f({ category: "photo" }));
  assert.equal(alternativeReason({ listing: camera, kind: "same-category" }, occasion[0], name), "Same category as your matches (Cameras) — broader item search, occasion filter removed");
  for (const reason of [alternativeReason(cards[1]!, plans[1], name), alternativeReason({ listing: camera, kind: "same-category" }, occasion[0], name)]) assert.doesNotMatch(reason, /different item|not a text match|not a match/i);
  assert.equal(expandLabel(plans[0]!, name), "Search all cities");
  assert.equal(expandLabel(plans[1]!, name), "Show all Tools in Stockholm");
  assert.equal(expandLabel(derived[0]!, name), "Show all Cameras");
});
