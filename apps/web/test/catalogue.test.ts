import assert from "node:assert/strict";
import { test } from "node:test";
import { API_TIMEOUT_MS, buildApiUrl, CatalogueUnavailableError, fetchCategories, fetchListing, fetchListings, ListingNotFoundError, parseSearchParams, type ApiFetch } from "../lib/catalogue";
import { GET } from "../app/healthz/route";

const listing = {
  id: "1450b79c-66a4-42a7-9a7c-e31abc4be123", title: "Weekend tent", description: "A fictional tent.",
  category: "outdoor", city: "Stockholm", dailyPriceSek: 150,
};
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });

test("encodes search and category as values, preserving the configured API prefix", () => {
  const url = buildApiUrl("http://127.0.0.1:4000/api/", "listings", { q: "  å & tent? / #  ", category: "tools & gear" });
  assert.equal(url.origin, "http://127.0.0.1:4000");
  assert.equal(url.pathname, "/api/v1/listings");
  assert.equal(url.searchParams.get("q"), "å & tent? / #");
  assert.equal(url.searchParams.get("category"), "tools & gear");
  assert.equal(url.hash, "");
  assert.equal(buildApiUrl("http://localhost:4000", "listings").search, "");
  assert.equal(buildApiUrl("http://localhost:4000", "categories", { q: "ignored" }).search, "");
});

test("query parsing trims input, retains unknown categories and rejects duplicate or excessive inputs", () => {
  assert.deepEqual(parseSearchParams({ q: " camera ", category: "unknown" }), { q: "camera", category: "unknown" });
  assert.deepEqual(parseSearchParams({ unrelated: "ignored" }), { q: undefined, category: undefined });
  assert.equal(parseSearchParams({ q: ["one", "two"] }), null);
  assert.equal(parseSearchParams({ category: ["tools"] }), null);
  assert.equal(parseSearchParams({ q: "x".repeat(101) }), null);
  assert.equal(parseSearchParams({ category: "x".repeat(65) }), null);
});

test("fetches validated listings without caching and with a bounded timeout", async () => {
  const fetcher: ApiFetch = async (url, options) => {
    assert.equal(url.pathname, "/v1/listings");
    assert.equal(url.searchParams.get("q"), "tent");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    assert.equal(new Headers(options.headers).get("Accept"), "application/json");
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted, false);
    return json({ items: [listing], total: 1 });
  };
  assert.equal(API_TIMEOUT_MS, 5_000);
  assert.deepEqual(await fetchListings("http://localhost:4000", { q: "tent" }, fetcher), { items: [listing], total: 1 });
});

test("accepts empty listings and validated categories", async () => {
  assert.deepEqual(await fetchListings("http://localhost:4000", {}, async () => json({ items: [], total: 0 })), { items: [], total: 0 });
  assert.deepEqual(await fetchCategories("http://localhost:4000", async (url) => {
    assert.equal(url.pathname, "/v1/categories");
    return json({ items: [{ slug: "outdoor", name: "Outdoors" }] });
  }), { items: [{ slug: "outdoor", name: "Outdoors" }] });
});

for (const [name, fetcher] of [
  ["HTTP errors", async () => new Response("private host information", { status: 503 })],
  ["invalid JSON", async () => new Response("not json")],
  ["invalid listing shape", async () => json({ items: [{ ...listing, dailyPriceSek: -1 }], total: 1 })],
  ["invalid total", async () => json({ items: [], total: "0" })],
  ["network errors", async () => { throw new Error("http://private-api.internal:4000"); }],
  ["timeouts", async () => { throw new DOMException("private timeout details", "TimeoutError"); }],
] satisfies [string, ApiFetch][]) {
  test(`sanitizes ${name}`, async () => {
    await assert.rejects(fetchListings("http://localhost:4000", {}, fetcher), (error: unknown) => {
      assert.ok(error instanceof CatalogueUnavailableError);
      assert.equal(error.message, "The demo catalogue is temporarily unavailable.");
      return true;
    });
  });
}

test("rejects malformed categories and invalid API configuration without fetching", async () => {
  await assert.rejects(fetchCategories("http://localhost:4000", async () => json({ items: [{ slug: "a" }] })), CatalogueUnavailableError);
  for (const base of ["not a url", "file:///tmp/data", "http://user:secret@localhost", "http://localhost/?key=secret"]) {
    await assert.rejects(fetchListings(base, {}, async () => { assert.fail("must not fetch"); }), CatalogueUnavailableError);
  }
});

test("web health is independent of the API and not cached", async () => {
  const response = GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { status: "ok", service: "web" });
});

test("fetches one validated listing by id from the API", async () => {
  const fetcher: ApiFetch = async (url, options) => {
    assert.equal(url.pathname, "/api/v1/listings/" + listing.id);
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    return json(listing);
  };
  assert.deepEqual(await fetchListing("http://localhost:4000/api", listing.id, fetcher), listing);
});

test("single listing distinguishes missing from outage and never fetches malformed ids", async () => {
  let calls = 0;
  const status = (code: number): ApiFetch => async () => { calls++; return new Response("{}", { status: code }); };
  await assert.rejects(fetchListing("http://localhost:4000", listing.id, status(404)), ListingNotFoundError);
  await assert.rejects(fetchListing("http://localhost:4000", listing.id, status(503)), CatalogueUnavailableError);
  await assert.rejects(fetchListing("http://localhost:4000", listing.id, status(200)), CatalogueUnavailableError);
  await assert.rejects(fetchListing("http://localhost:4000", listing.id, async () => { throw new Error("down"); }), CatalogueUnavailableError);
  await assert.rejects(fetchListing("http://localhost:4000", listing.id, async () => json({ item: listing })), CatalogueUnavailableError);
  const before = calls;
  await assert.rejects(fetchListing("http://localhost:4000", "../x", status(200)), ListingNotFoundError);
  assert.equal(calls, before);
});
