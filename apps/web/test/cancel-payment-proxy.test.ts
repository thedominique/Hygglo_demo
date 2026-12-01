import assert from "node:assert/strict";
import test from "node:test";
import { handleMarketProxy, marketPathAllowed } from "../lib/market-proxy";
const origin = "https://demo.example", id = "10000000-0000-4000-8000-000000000001", userId = "10000000-0000-4000-8000-000000000002";
const path = ["bookings", id, "cancel-payment"];
function request(body = "{}", expected: string | null = userId, headers: Record<string, string> = {}, query = "") { return new Request(`${origin}/api/market/bookings/${id}/cancel-payment${query}`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", ...(expected ? { "X-Demo-Expected-User": expected } : {}), Cookie: `demo_session=${"a".repeat(64)}; __Host-demo_bankid=${"b".repeat(64)}`, ...headers }, body }); }
test("cancel-payment is exact UUID POST only, requires expected renter and empty JSON object", async () => {
  assert.equal(marketPathAllowed(path, "POST"), true);
  for (const method of ["GET", "HEAD", "PUT", "DELETE", "PATCH"]) assert.equal(marketPathAllowed(path, method), false);
  for (const route of [["bookings", "bad", "cancel-payment"], [...path, "extra"]]) assert.equal(marketPathAllowed(route, "POST"), false);
  const deps = { baseUrl: "https://api.example", publicOrigin: origin, fetcher: async () => { assert.fail("invalid request must not forward"); } };
  for (const body of ['{"scenario":"success"}', '[]', 'null', '""', '{', '']) assert.equal((await handleMarketProxy(request(body), path, deps)).status, 400);
  for (const expected of [null, "invalid"]) assert.equal((await handleMarketProxy(request("{}", expected), path, deps)).status, 400);
  assert.equal((await handleMarketProxy(request("{}", userId, {}, "?token=bad"), path, deps)).status, 400);
  assert.equal((await handleMarketProxy(request("{}", userId, { Origin: "https://evil.example" }), path, deps)).status, 403);
});
test("cancel-payment forwards only normal session auth and expected user, retaining guarded conflict", async () => {
  const response = await handleMarketProxy(request("{}", userId.toUpperCase()), path, { baseUrl: "https://api.example", publicOrigin: origin, fetcher: async (url, init) => {
    assert.equal(String(url), `https://api.example/v1/bookings/${id}/cancel-payment`);
    assert.equal(init?.body, "{}"); assert.equal(init?.method, "POST");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Cookie"), `demo_session=${"a".repeat(64)}`);
    assert.equal(headers.get("X-Demo-Expected-User"), userId);
    assert.equal(headers.has("X-Demo-BankID-Client-IP"), false);
    return Response.json({ error: { code: "payment_in_progress", message: "A payment has already started. Check status." } }, { status: 409 });
  } });
  assert.equal(response.status, 409); assert.equal((await response.json()).error.code, "payment_in_progress"); assert.equal(response.headers.get("Cache-Control"), "no-store");
});
