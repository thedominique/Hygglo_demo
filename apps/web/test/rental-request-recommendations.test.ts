import test from "node:test";
import assert from "node:assert/strict";
import type { Listing } from "@demo/contracts";
import { rentalRecommendations, rentalRequestPrefill } from "../lib/rental-request-recommendations";
const item = (n: number, title: string, city: string, category: string): Listing => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, title, city, category, description: `Fictional ${title} rental`, dailyPriceSek: 50 });
const items = [item(1, "City bicycle", "Stockholm", "transport"), item(2, "City bicycle", "Uppsala", "transport"), item(3, "City bicycle", "Malmö", "transport"), item(4, "Power drill", "Stockholm", "tools"), item(5, "Camping tent", "Stockholm", "outdoor")];
const filters = { q: "bike", category: "transport", city: "Stockholm", startDate: "", endDate: "" };
test("suggestions are deterministic, related, bounded and explicitly disclose relaxed text/city/category", () => {
  const result = rentalRecommendations(items, filters);
  assert.deepEqual(result, rentalRecommendations([...items].reverse(), filters));
  assert.equal(result.some((entry) => entry.item.title === "Power drill"), false);
  assert.match(result.find((entry) => entry.item.id === items[0]!.id)!.reasons.join(" "), /Broader text match/);
  const otherCity = result.find((entry) => entry.item.city === "Uppsala")!;
  assert.match(otherCity.reasons.join(" "), /Outside your city filter/); assert.match(otherCity.reasons.join(" "), /city centres/);
  assert.ok(otherCity.approximateDistanceKm! > 50 && otherCity.approximateDistanceKm! < 100);
  assert.ok(result.findIndex((entry) => entry.item.city === "Uppsala") < result.findIndex((entry) => entry.item.city === "Malmö"));
  assert.match(result.find((entry) => entry.item.category === "outdoor")!.reasons.join(" "), /Related category/);
  assert.equal(rentalRecommendations(items, filters, undefined, 1).length, 1);
});
test("no fabricated availability, no irrelevant fallback, no exact-match claim", () => {
  const dated = rentalRecommendations(items, { ...filters, q: "City bicycle", startDate: "2027-01-01", endDate: "2027-01-02" });
  assert.ok(dated.length > 0); for (const entry of dated) assert.match(entry.reasons.join(" "), /Availability.*not been checked/);
  assert.deepEqual(rentalRecommendations(items, { ...filters, q: "spaceship", category: "" }), []);
  assert.deepEqual(rentalRecommendations(items, { ...filters, q: "", category: "" }), []);
  assert.equal(rentalRecommendations([items[0]!], { ...filters, q: "City bicycle" }).length, 0);
  const cross = rentalRecommendations([items[4]!], { ...filters, q: "tent", category: "tools" });
  assert.match(cross[0]!.reasons.join(" "), /Outside your category filter/);
  const swedishBike = rentalRecommendations([item(10, "Elcykel med låg ram", "Stockholm", "bikes")], { ...filters, q: "bike", category: "" });
  assert.equal(swedishBike.length, 1); assert.match(swedishBike[0]!.reasons.join(" "), /Broader text match/);
  const relatedSports = rentalRecommendations([item(11, "Skidor", "Uppsala", "sports")], { ...filters, q: "", category: "outdoors" });
  assert.match(relatedSports[0]!.reasons.join(" "), /Related category/);
});
test("prefill is local and retains query, city and dates safely", () => {
  const href = rentalRequestPrefill({ query: "bike & helmet", city: "Malmö", startDate: "2027-01-01", endDate: "2027-01-02" });
  const url = new URL(href, "https://demo.example");
  assert.equal(url.pathname, "/requests/new"); assert.equal(url.searchParams.get("title"), "Looking for bike & helmet"); assert.equal(url.searchParams.get("city"), "Malmö"); assert.equal(url.searchParams.get("endDate"), "2027-01-02");
});
