import assert from "node:assert/strict";
import { test } from "node:test";
import { handleMarketProxy, marketPathAllowed } from "../lib/market-proxy";
const origin = "https://demo.example", id = "10000000-0000-4000-8000-000000000001", userId = "10000000-0000-4000-8000-000000000002";
const path = ["bookings", id, "replace"];
function req(method = "POST", expected: string | null = userId, query = "") { return new Request(`${origin}/api/market/bookings/${id}/replace${query}`, { method, headers: { Origin: origin, "Content-Type": "application/json", ...(expected ? { "X-Demo-Expected-User": expected } : {}), Cookie: `demo_session=${"a".repeat(64)}; untrusted=no` }, ...(method === "GET" ? {} : { body: '{"request":{"note":"exact payload"},"expectedTotalOre":10000}' }) }); }
test("replacement proxy enumerates exact POST + UUID, not public listing reads or arbitrary nested paths", () => {
  assert.equal(marketPathAllowed(path, "POST"), true);
  for (const method of ["GET", "HEAD", "PUT", "DELETE", "PATCH"]) assert.equal(marketPathAllowed(path, method), false);
  for (const bad of [["bookings", "bad", "replace"], [...path, "extra"], ["bookings", id, "replacement"], ["listings", id]]) assert.equal(marketPathAllowed(bad, bad[0] === "listings" ? "GET" : "POST"), false);
});
test("replacement requires valid expected identity and forbids queries without forwarding", async () => {
  const deps = { baseUrl: "https://api.example", publicOrigin: origin, fetcher: async () => { assert.fail("must not forward"); } };
  assert.equal((await handleMarketProxy(req("POST", null), path, deps)).status, 400);
  assert.equal((await handleMarketProxy(req("POST", "bad"), path, deps)).status, 400);
  assert.equal((await handleMarketProxy(req("POST", userId, "?anything=x"), path, deps)).status, 400);
});
test("replacement forwards exact payload, one cookie and expected identity, retains conflict code", async () => {
  const response = await handleMarketProxy(req(), path, { baseUrl: "https://api.example", publicOrigin: origin, fetcher: async (url, init) => {
    assert.equal(String(url), `https://api.example/v1/bookings/${id}/replace`);
    assert.equal(init?.method, "POST");
    assert.equal(init?.body, '{"request":{"note":"exact payload"},"expectedTotalOre":10000}');
    assert.equal(new Headers(init?.headers).get("X-Demo-Expected-User"), userId);
    assert.equal(new Headers(init?.headers).get("Cookie"), `demo_session=${"a".repeat(64)}`);
    return Response.json({ error: { code: "price_quote_changed", message: "Review changed price" } }, { status: 409 });
  } });
  assert.equal(response.status, 409); assert.equal((await response.json()).error.code, "price_quote_changed"); assert.equal(response.headers.get("Cache-Control"), "no-store");
});
test("optional expected identity on legacy cancel is forwarded, malformed identity is refused", async () => {
  const cancel = ["bookings", id, "cancel"];
  const response = await handleMarketProxy(req(), cancel, { baseUrl: "https://api.example", publicOrigin: origin, fetcher: async (_url, init) => {
    assert.equal(new Headers(init?.headers).get("X-Demo-Expected-User"), userId);
    return Response.json({ error: { code: "identity_changed", message: "Sign in again" } }, { status: 409 });
  } });
  assert.equal(response.status, 409);
  assert.equal((await handleMarketProxy(req("POST", "bad"), cancel, { baseUrl: "https://api.example", fetcher: async () => { assert.fail(); } })).status, 400);
});
