import test from "node:test";
import assert from "node:assert/strict";
import { handleMarketProxy, marketPathAllowed } from "../lib/market-proxy";
const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", bookingId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", token = "a".repeat(64);
const status = { amountOre: 27000, expiresAt: "2030-01-01T00:00:00.000Z", status: "waiting", scenario: null };
const origin = "https://demo.example";
const req = (path: string[], body: unknown, headers: Record<string, string> = {}) => new Request(`${origin}/api/market/${path.join("/")}`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", Cookie: `demo_session=${"x".repeat(32)}`, ...headers }, body: JSON.stringify(body) });
test("challenge surface is exact POST-only and forbids query/path capabilities", async () => {
  for (const name of ["inspect", "resolve"]) {
    assert.equal(marketPathAllowed(["booking-payment-challenges", name], "POST"), true);
    assert.equal(marketPathAllowed(["booking-payment-challenges", name], "GET"), false);
    assert.equal(marketPathAllowed(["booking-payment-challenges", name, token], "POST"), false);
  }
  let calls = 0;
  const deps = { baseUrl: "https://api.example", fetcher: async () => { calls++; return Response.json(status); } };
  const path = ["booking-payment-challenges", "inspect"];
  for (const body of [{ token: "bad" }, { token, phone: "0701234567" }, { token, scenario: "success" }]) assert.equal((await handleMarketProxy(req(path, body), path, deps)).status, 400);
  const query = new Request(`${origin}/api/market/booking-payment-challenges/inspect?token=${token}`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
  assert.equal((await handleMarketProxy(query, path, deps)).status, 400);
  assert.equal(calls, 0);
});
test("anonymous inspect and resolve validate minimal schema, omit cookies and never expose upstream extras", async () => {
  for (const action of ["inspect", "resolve"]) {
    const path = ["booking-payment-challenges", action];
    const body = { token, ...(action === "resolve" ? { scenario: "error" } : {}) };
    const result = await handleMarketProxy(req(path, body), path, { baseUrl: "https://api.example", fetcher: async (url, options) => {
      assert.equal(new URL(String(url)).search, ""); assert.equal(String(url).includes(token), false);
      const h = new Headers(options?.headers); assert.equal(h.get("cookie"), null); assert.equal(h.get("origin"), null);
      assert.deepEqual(JSON.parse(String(options?.body)), body);
      return Response.json(status, { headers: { "Set-Cookie": "demo_session=never" } });
    } });
    assert.equal(result.status, 200); assert.equal(result.headers.get("set-cookie"), null); assert.equal(result.headers.get("cache-control"), "no-store"); assert.deepEqual(await result.json(), status);
    const invalid = await handleMarketProxy(req(path, body), path, { baseUrl: "https://api.example", fetcher: async () => Response.json({ ...status, name: "Private account" }) });
    assert.equal(invalid.status, 502); assert.equal((await invalid.text()).includes("Private account"), false);
  }
});
test("mint requires expected account identity and an empty body; anonymous errors cannot reflect token", async () => {
  const path = ["bookings", bookingId, "payment-challenge"];
  let calls = 0;
  const deps = { baseUrl: "https://api.example", fetcher: async (_url: URL | RequestInfo, options?: RequestInit) => { calls++; assert.equal(new Headers(options?.headers).get("x-demo-expected-user"), userId); return Response.json({ ...status, token }); } };
  assert.equal((await handleMarketProxy(req(path, {}), path, deps)).status, 400);
  assert.equal((await handleMarketProxy(req(path, { token }, { "X-Demo-Expected-User": userId }), path, deps)).status, 400);
  assert.equal(calls, 0);
  assert.equal((await handleMarketProxy(req(path, {}, { "X-Demo-Expected-User": userId }), path, deps)).status, 200);
  const anon = ["booking-payment-challenges", "inspect"];
  const error = await handleMarketProxy(req(anon, { token }), anon, { baseUrl: "https://api.example", fetcher: async () => Response.json({ error: { code: token, message: token } }, { status: 410 }) });
  assert.equal(error.status, 410); assert.equal((await error.text()).includes(token), false);
});
