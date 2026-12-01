import assert from "node:assert/strict";
import { test } from "node:test";
import { handleMarketProxy, marketPathAllowed } from "../lib/market-proxy";
const id = "1450b79c-66a4-42a7-9a7c-e31abc4be123";
const origin = "https://demo.example";
const cookie = `demo_session=${"a".repeat(64)}`;
const deps = { baseUrl: "https://api.example", publicOrigin: origin };
const profile = { manualCity: "Lund", deviceCity: null, city: "Lund", source: "manual", confidence: "explicit", evidenceCount: 0, mismatch: false, cities: ["Lund"] };
const summary = { mock: 142, user: 2, manual: 1, ai: 1, ai_edited: 0, unknown: 142 };
const demand = { items: [], suggestions: [], total: 0, nextOffset: null, scope: "city", city: "Lund", diagnostics: { searches: [] }, methodology: { version: "rules-v1", windowDays: 30, minimumDistinctAccounts: 3, signedInOnly: true, sharedDemoAccounts: true, description: "Daily deduplicated observations, not raw searches." } };
const request = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => new Request(origin + "/api/market/" + path, { method, headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

test("demand, profile and provenance have exact routes and private validated responses", async () => {
  for (const [path, method, body, payload, header] of [
    ["demand?city=Lund&limit=3", "GET", undefined, demand, undefined],
    ["demand-signals", "POST", { query: { q: "jack", city: "Lund" }, source: "ai-search" }, { recorded: true, reason: "recorded" }, "X-Demo-Expected-User-Id"],
    ["profile-location", "GET", undefined, profile, "X-Demo-Expected-User"],
    ["profile-location", "PUT", { manualCity: "Lund" }, profile, "X-Demo-Expected-User"],
    ["listing-provenance-summary", "GET", undefined, summary, "X-Demo-Expected-User-Id"],
  ] as const) {
    const route = path.split("?")[0]!;
    const response = await handleMarketProxy(request(path, method, body, header ? { [header]: id.toUpperCase() } : {}), [route], { ...deps, fetcher: async (url, init) => {
      assert.equal(new URL(String(url)).pathname, `/v1/${route}`);
      assert.equal(init?.method, method);
      assert.equal(init?.cache, "no-store");
      const h = new Headers(init?.headers);
      assert.equal(h.get("Cookie"), cookie);
      if (header) assert.equal(h.get(header), id);
      if (route === "demand") assert.equal(new URL(String(url)).searchParams.get("city"), "Lund");
      return Response.json(payload, { headers: { "Set-Cookie": "demo_session=wrong" } });
    } });
    assert.equal(response.status, 200, route);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Set-Cookie"), null);
    assert.deepEqual(await response.json(), payload);
    assert.equal(marketPathAllowed([route, id], method), false);
  }
  for (const [route, method] of [["demand", "POST"], ["demand-signals", "GET"], ["profile-location", "DELETE"], ["profile-location", "POST"], ["listing-provenance-summary", "PUT"]]) assert.equal(marketPathAllowed([route!], method!), false);
});

test("new routes refuse malformed identity, query and body without contacting upstream", async () => {
  const fetcher = async () => { assert.fail("Invalid input must not be forwarded"); };
  for (const path of ["demand?city=Lund&city=Stockholm", "demand?userId=" + id, "demand?limit=25", "demand?city=59.3,18.0", "profile-location?city=Lund", "listing-provenance-summary?userId=" + id]) {
    assert.equal((await handleMarketProxy(request(path), [path.split("?")[0]!], { ...deps, fetcher })).status, 400);
  }
  for (const [route, method, body] of [["profile-location", "GET", undefined], ["profile-location", "PUT", { manualCity: null }], ["listing-provenance-summary", "GET", undefined], ["demand-signals", "POST", { query: {}, source: "traditional" }]] as const) {
    assert.equal((await handleMarketProxy(request(route, method, body), [route], { ...deps, fetcher })).status, 400);
  }
  const h = { "X-Demo-Expected-User": id, "X-Demo-Expected-User-Id": id };
  for (const [route, body] of [["profile-location", { latitude: 59, longitude: 18 }], ["profile-location", {}], ["demand-signals", { query: {}, source: "invented" }]] as const) {
    assert.equal((await handleMarketProxy(request(route, route === "profile-location" ? "PUT" : "POST", body, h), [route], { ...deps, fetcher })).status, 400);
  }
  assert.equal((await handleMarketProxy(request("demand-signals", "POST", { query: {}, source: "traditional", junk: "x".repeat(4100) }, h), ["demand-signals"], { ...deps, fetcher })).status, 413);
  assert.equal((await handleMarketProxy(request("profile-location", "PUT", { manualCity: "Lund" }, { ...h, Origin: "https://elsewhere.example" }), ["profile-location"], { ...deps, fetcher })).status, 403);
});

test("upstream extras cannot expose profile evidence and provenance counts must be valid", async () => {
  for (const [route, payload, header] of [["profile-location", { ...profile, coordinates: [59, 18] }, "X-Demo-Expected-User"], ["listing-provenance-summary", { ...summary, ai: -1 }, "X-Demo-Expected-User-Id"], ["demand", { ...demand, rawQueries: ["private"] }, "X-Demo-Expected-User-Id"]] as const) {
    assert.equal((await handleMarketProxy(request(route, "GET", undefined, { [header]: id }), [route], { ...deps, fetcher: async () => Response.json(payload) })).status, 502);
  }
});

test("suggestion receipts survive the proxy and malformed receipts fail closed", async () => {
  const draft = { description: "Drill available for household drilling.", category: "tools", dailyPriceSek: 150, source: "vision", suggestionReceipt: id };
  const call = (payload: unknown) => handleMarketProxy(request("listings/suggestions", "POST", {}), ["listings", "suggestions"], { ...deps, fetcher: async () => Response.json(payload) });
  assert.deepEqual(await (await call(draft)).json(), draft);
  assert.equal((await call({ ...draft, suggestionReceipt: "not-a-uuid" })).status, 502);
});
