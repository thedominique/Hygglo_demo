import assert from "node:assert/strict";
import { test } from "node:test";
import type { Availability, Listing } from "@demo/contracts";
import { OCCASIONS, filterByOccasion, isOccasionId } from "../lib/catalogue-occasions";
import { candidateListings, emptyFilters, filtersFromUrl, filtersUrl, parseCatalogueFilters, searchListings } from "../lib/catalogue-search";

const l = (id: string, title: string, category: string, city = "Stockholm", description = "Fiktiv demoannons"): Listing => ({ id, title, description, category, city, dailyPriceSek: 100 });
const items: Listing[] = [
  l("skis", "Alpina skidor med pjäxor", "sports"), l("snow", "Snöskor med stavar", "outdoors"), l("sup", "Stand up paddle-bräda med pump", "sports"),
  l("ebike", "Elcykel med låg ram", "bikes"), l("drill", "Borrmaskin med slagfunktion", "tools", "Stockholm", "For your tent pegs"),
  l("tent", "Fyrmannatält med förtält", "outdoors"), l("bag", "Sovsäck för vinter", "outdoors"), l("kayak", "Uppblåsbar kajak", "outdoors"), l("stove", "Campingkök med två brännare", "outdoors"),
  l("grill", "Gasolgrill för större sällskap", "home", "Malmö"), l("table", "Fällbord och bänkset för fest", "home", "Malmö"), l("partytent", "Partytält 6x3 meter", "home", "Malmö"),
  l("pa", "PA-system med två högtalare", "audio", "Malmö"), l("mixer", "Mixerbord med 12 kanaler", "audio"), l("mic", "Trådlös mikrofon, set om två", "audio"), l("amp", "Gitarrförstärkare 50 watt", "audio"),
  l("glasses", "Glasuthyrning: 60 vinglas", "home"), l("lights", "Bubbelmaskin och ljusslinga för fest", "home"), l("proj", "Projektor med duk", "home"),
  l("mower", "Gräsklippare med uppsamlare", "garden"), l("cam", "Systemkamera", "cameras", "Uppsala", "för resor och evenemang"),
];
const ids = (values: Listing[]) => values.map((item) => item.id);

test("party finds related items across categories, not unrelated gear", () => {
  const found = ids(filterByOccasion(items, "party"));
  for (const id of ["pa", "mixer", "mic", "amp", "table", "partytent", "glasses", "lights", "proj"]) assert.ok(found.includes(id), id);
  for (const id of ["drill", "skis", "ebike", "mower", "cam", "kayak"]) assert.ok(!found.includes(id), id);
  assert.ok(new Set(filterByOccasion(items, "party").map((i) => i.category)).size >= 2);
});
test("ski trip is skis and snowshoes only; hiking is camp gear without kayak or drill", () => {
  assert.deepEqual(ids(filterByOccasion(items, "ski-trip")), ["skis", "snow"]);
  assert.deepEqual(ids(filterByOccasion(items, "hiking-trip")), ["tent", "bag", "stove"]);
});
test("garden barbecue takes grill, tables, party tent and speakers but not mixer", () => {
  assert.deepEqual(ids(filterByOccasion(items, "garden-barbecue")).sort(), ["grill", "pa", "partytent", "table", "lights"].sort());
});
test("birthday party matches without the guitar amplifier", () => {
  const found = ids(filterByOccasion(items, "birthday-party"));
  assert.ok(found.includes("mixer") && found.includes("proj") && !found.includes("amp"));
});
test("occasion is a hard filter ANDed with city and q, and availability runs on matches only", () => {
  assert.deepEqual(ids(candidateListings(items, { ...emptyFilters, occasion: "party", city: "Malmö" })).sort(), ["pa", "partytent", "table"].sort());
  assert.deepEqual(ids(candidateListings(items, { ...emptyFilters, occasion: "party", city: "Malmö", q: "tält" })), ["partytent"]);
  assert.deepEqual(ids(candidateListings(items, { ...emptyFilters, occasion: "party", category: "audio", city: "Stockholm" })).sort(), ["amp", "mic", "mixer"]);
  const seen: string[] = [];
  const open = { blocked: [] } as unknown as Availability;
  const result = searchListings(items, { ...emptyFilters, occasion: "ski-trip", startDate: "2026-12-01", endDate: "2026-12-02" }, new Proxy({}, { get: (_, id: string) => (seen.push(id), open) }));
  assert.ok(seen.every((id) => ["skis", "snow"].includes(id)));
  assert.ok(result.length <= 2);
});
test("unknown occasion ids are rejected and match nothing", () => {
  assert.equal(parseCatalogueFilters({ occasion: "wedding" }), null);
  assert.equal(parseCatalogueFilters({ occasion: ["party", "party"] }), null);
  assert.equal(isOccasionId("party"), true);
  assert.deepEqual(filterByOccasion(items, "nope"), []);
  assert.equal(OCCASIONS.length, 5);
});
test("URL round-trips occasion and stays unchanged without it", () => {
  const filters = { ...emptyFilters, occasion: "ski-trip", city: "Östersund" };
  const url = filtersUrl(filters);
  assert.equal(url, "/?city=%C3%96stersund&occasion=ski-trip#catalogue");
  assert.deepEqual(filtersFromUrl(new URLSearchParams(url.slice(2, url.indexOf("#"))), "2026-11-27"), filters);
  assert.equal(filtersUrl(emptyFilters), "/#catalogue");
  assert.equal(filtersUrl({ ...emptyFilters, occasion: undefined }), "/#catalogue");
  assert.equal(parseCatalogueFilters({})?.occasion, "");
});
