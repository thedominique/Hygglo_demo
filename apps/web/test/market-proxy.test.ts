import assert from "node:assert/strict";
import { test } from "node:test";
import { handleMarketProxy, marketOriginAllowed, marketPathAllowed } from "../lib/market-proxy";
const origin = "https://demo.example";
const deps = { baseUrl: "https://api.example", publicOrigin: origin };
const id = "1450b79c-66a4-42a7-9a7c-e31abc4be123";
function req(path: string, method = "GET", body?: string, headers: Record<string, string> = {}) {
  return new Request(origin + "/api/market" + path, { method, ...(body === undefined ? {} : { body }), headers: { Origin: origin, "Content-Type": "application/json", ...headers } });
}

test("origin validation pins the exact public origin without trusting proxy headers", () => {
  const internal = "http://internal.invalid:3000/api/market/auth/login";
  const request = (value?: string) => new Request(internal, { headers: {
    ...(value === undefined ? {} : { Origin: value }),
    Host: "attacker.example", "X-Forwarded-Host": "attacker.example", "X-Forwarded-Proto": "https",
  } });
  assert.equal(marketOriginAllowed(request(origin), origin), true);
  assert.equal(marketOriginAllowed(request("http://127.0.0.1:4335"), "http://127.0.0.1:4335"), true);
  for (const value of [undefined, "null", "https://attacker.example", origin + ".attacker.example", origin + "/", "http://demo.example", "https://demo.example:444"]) {
    assert.equal(marketOriginAllowed(request(value), origin), false, String(value));
  }
  for (const config of ["*", "", origin + "/path", origin + "/", "https://user:pass@demo.example", "null"]) {
    assert.equal(marketOriginAllowed(request(origin), config), false, config);
  }
  assert.equal(marketOriginAllowed(request("http://internal.invalid:3000")), true);
  assert.equal(marketOriginAllowed(request("https://attacker.example")), false);
  assert.equal(marketOriginAllowed(request(origin)), false);
});

test("explicit local preview origin reaches the API without forwarding browser Origin", async () => {
  const local = "http://127.0.0.1:4335";
  const request = new Request("http://internal.invalid:3000/api/market/auth/login", {
    method: "POST", headers: { Origin: local, "Content-Type": "application/json" }, body: "{}",
  });
  const cookie = `demo_session=${"b".repeat(64)}; Path=/; HttpOnly; Secure; SameSite=Lax`;
  const response = await handleMarketProxy(request, ["auth", "login"], { ...deps, publicOrigin: local, fetcher: async (_url, init) => {
    assert.equal(new Headers(init?.headers).has("Origin"), false);
    assert.equal(new Headers(init?.headers).get("Content-Type"), "application/json");
    return Response.json({ user: { id, name: "Erik", email: "erik@demo.example" } }, { headers: { "Set-Cookie": cookie } });
  } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Set-Cookie"), cookie);
});

test("market proxy restricts the route and method surface", () => {
  assert.equal(marketPathAllowed(["auth", "login"], "POST"), true);
  assert.equal(marketPathAllowed(["conversations", id, "read"], "POST"), false);
  assert.equal(marketPathAllowed(["conversations", id, "read"], "GET"), false);
  assert.equal(marketPathAllowed(["conversations", "bad-id", "read"], "POST"), false);
  assert.equal(marketPathAllowed(["bookings", id, "complete"], "POST"), true);
  assert.equal(marketPathAllowed(["bookings", id, "complete"], "GET"), false);
  assert.equal(marketPathAllowed(["bookings", "bad-id", "complete"], "POST"), false);
  assert.equal(marketPathAllowed(["listings", id, "availability"], "GET"), true);
  assert.equal(marketPathAllowed(["listings", id, "edit"], "GET"), true);
  assert.equal(marketPathAllowed(["listings", id, "edit"], "PUT"), true);
  for (const method of ["POST", "DELETE", "PATCH"]) assert.equal(marketPathAllowed(["listings", id, "edit"], method), false);
  assert.equal(marketPathAllowed(["listings", "bad-id", "edit"], "PUT"), false);
  for (const path of [["swish", "transactions"], ["..", "secrets"], ["listings", id], ["auth", "other"]]) assert.equal(marketPathAllowed(path, "POST"), false);
});

test("private recommendations are read-only, session-scoped and strictly validated", async () => {
  const payload = { items: [{ listingId: id, score: 0.75 }], source: "collaborative" };
  const response = await handleMarketProxy(req("/recommendations", "GET", undefined, { Cookie: `ignored=value; demo_session=${"a".repeat(64)}` }), ["recommendations"], { ...deps, fetcher: async (url, init) => {
    assert.equal(String(url), "https://api.example/v1/recommendations");
    assert.equal(new Headers(init?.headers).get("Cookie"), `demo_session=${"a".repeat(64)}`);
    assert.equal(init?.cache, "no-store");
    return Response.json(payload);
  } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(response.headers.get("Vary")!, /Cookie/);
  assert.deepEqual(await response.json(), payload);
  for (const method of ["POST", "PUT", "DELETE", "HEAD"]) assert.equal(marketPathAllowed(["recommendations"], method), false);
  assert.equal(marketPathAllowed(["recommendations", id], "GET"), false);
  const badQuery = await handleMarketProxy(req(`/recommendations?userId=${id}`), ["recommendations"], { ...deps, fetcher: async () => { assert.fail("No arbitrary account query"); } });
  assert.equal(badQuery.status, 400);
  for (const body of [{ ...payload, peers: [id] }, { items: [{ listingId: id, score: 2 }], source: "collaborative" }, { items: [], source: "collaborative" }, { items: payload.items, source: "none" }]) {
    const invalid = await handleMarketProxy(req("/recommendations"), ["recommendations"], { ...deps, fetcher: async () => Response.json(body) });
    assert.equal(invalid.status, 502);
  }
});

test("recommendation impressions and private statistics use exact methods and schemas", async () => {
  const routes = ["recommendation-impressions", "recommendation-stats"];
  const identityHeaders = { "X-Demo-Expected-User-Id": id.toUpperCase() };
  const outcomeRequest = (path: string, method: string, body?: string) => req(path, method, body, identityHeaders);
  for (const path of routes) {
    const method = path === "recommendation-impressions" ? "POST" : "GET";
    assert.equal(marketPathAllowed([path], method), true);
    for (const other of ["GET", "POST", "PUT", "DELETE"].filter(value => value !== method)) assert.equal(marketPathAllowed([path], other), false);
    assert.equal(marketPathAllowed([path, id], method), false);
    const payload = path === "recommendation-impressions" ? { recorded: 1, ignored: 0 } : { algorithmVersion: "recommended-v2-popularity", attributionWindowDays: 7, shownListings: 1, impressions: 1, attributedRentals: 0, attributedListings: 0, completedRentals: 0, conversionRate: 0, label: "descriptive" };
    const body = method === "POST" ? JSON.stringify({ rankingSource: "hybrid", listingIds: [id] }) : undefined;
    const response = await handleMarketProxy(outcomeRequest(`/${path}`, method, body), [path], { ...deps, fetcher: async (_url, init) => {
      assert.equal(init?.cache, "no-store");
      assert.equal(new Headers(init?.headers).get("X-Demo-Expected-User-Id"), id);
      return Response.json(payload);
    } });
    assert.equal(response.status, 200); assert.equal(response.headers.get("Cache-Control"), "no-store"); assert.deepEqual(await response.json(), payload);
    const bad = await handleMarketProxy(outcomeRequest(`/${path}`, method, body), [path], { ...deps, fetcher: async () => Response.json({ ...payload, users: [id] }) });
    assert.equal(bad.status, 502);
    const query = await handleMarketProxy(outcomeRequest(`/${path}?userId=${id}`, method, body), [path], { ...deps, fetcher: async () => { assert.fail("No user-supplied account"); } });
    assert.equal(query.status, 400);
    for (const headers of [{} as Record<string, string>, { "X-Demo-Expected-User-Id": "invalid" }]) {
      const missing = await handleMarketProxy(req(`/${path}`, method, body, headers), [path], { ...deps, fetcher: async () => { assert.fail("Missing identity never forwards"); } });
      assert.equal(missing.status, 400);
    }
    const switched = await handleMarketProxy(outcomeRequest(`/${path}`, method, body), [path], { ...deps, fetcher: async () => Response.json({ error: { code: "account_changed", message: "Refresh the current account." } }, { status: 409 }) });
    assert.equal(switched.status, 409);
  }
  for (const body of [{ rankingSource: "hybrid", listingIds: [id, id] }, { rankingSource: "hybrid", listingIds: [id], userId: id }]) {
    const result = await handleMarketProxy(outcomeRequest("/recommendation-impressions", "POST", JSON.stringify(body)), ["recommendation-impressions"], { ...deps, fetcher: async () => { assert.fail("Invalid impression never forwards"); } });
    assert.equal(result.status, 400);
  }
});

test("public availability stays accessible without a session and is never cached", async () => {
  const result = await handleMarketProxy(req(`/listings/${id}/availability`), ["listings", id, "availability"], { ...deps, fetcher: async (url, init) => {
    assert.equal(String(url), `https://api.example/v1/listings/${id}/availability`);
    assert.equal(new Headers(init?.headers).has("Cookie"), false);
    assert.equal(init?.cache, "no-store");
    return Response.json({ listingId: id, owner: { id, name: "Anna" }, blocked: [], today: "2026-12-01", maxDate: "2027-12-01", checkoutAvailable: true, checkoutMaxTotalSek: 1000 });
  } });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("Cache-Control"), "no-store");
});

test("sign-in forwards only a session cookie and relays an HttpOnly cookie", async () => {
  const cookie = `demo_session=${"a".repeat(64)}; Path=/; HttpOnly; Secure; SameSite=Lax`;
  const result = await handleMarketProxy(req("/auth/login", "POST", JSON.stringify({ email: "anna@demo.example", password: "demo" }), { Cookie: `unrelated=private; demo_session=${"a".repeat(64)}` }), ["auth", "login"], { ...deps, fetcher: async (_url, init) => {
    assert.equal(new Headers(init?.headers).get("Cookie"), `demo_session=${"a".repeat(64)}`);
    assert.equal(new Headers(init?.headers).has("Origin"), false);
    return Response.json({ user: { id, name: "Anna", email: "anna@demo.example", passwordHash: "must be stripped" } }, { headers: { "Set-Cookie": cookie } });
  } });
  assert.equal(result.headers.get("Set-Cookie"), cookie);
  assert.equal((await result.json()).user.passwordHash, undefined);
});

test("cross-origin and malformed writes never reach the backend", async () => {
  const never = async () => { assert.fail("must not forward invalid writes"); };
  for (const [request, status] of [[req("/auth/login", "POST", "{}", { Origin: "https://elsewhere.example" }), 403], [req("/auth/login", "POST", "not-json"), 400], [req("/auth/login", "POST", "\"" + "x".repeat(8200) + "\""), 413]] as const) {
    assert.equal((await handleMarketProxy(request, ["auth", "login"], { ...deps, fetcher: never })).status, status);
  }
});

test("a lost mutation response remains uncertain instead of successful", async () => {
  const result = await handleMarketProxy(req("/bookings", "POST", "{}"), ["bookings"], { ...deps, fetcher: async () => { throw new Error("private details"); } });
  assert.equal(result.status, 504);
  assert.equal((await result.json()).error.code, "request_uncertain");
});

test("new marketplace operations have explicit methods and bounded queries", async () => {
  for (const [path, method] of [[["listings"], "POST"], [["listings", "suggestions"], "POST"], [["listings", id, "photos", "4"], "GET"], [["wallet"], "GET"], [["wallet", "payouts"], "POST"], [["bookings", id], "GET"], [["bookings", id, "approve"], "POST"], [["notifications", id, "read"], "POST"]] as const) assert.equal(marketPathAllowed([...path], method), true);
  assert.equal(marketPathAllowed(["bookings", id, "pay"], "POST"), false);
  assert.equal(marketPathAllowed(["listings", id, "photos", "5"], "GET"), false);
  const result = await handleMarketProxy(req("/rental-requests?q=bike&city=Stockholm"), ["rental-requests"], { ...deps, fetcher: async (url) => {
    assert.equal(new URL(String(url)).search, "?q=bike&city=Stockholm"); return Response.json({ items: [] });
  } });
  assert.equal(result.status, 200);
  for (const query of ["?q=a&q=b", "?url=https://elsewhere.example", "?q=" + "x".repeat(101)]) {
    const response = await handleMarketProxy(req("/rental-requests" + query), ["rental-requests"], { ...deps, fetcher: async () => { assert.fail("invalid query must not forward"); } });
    assert.equal(response.status, 400);
  }
});

test("photo proxy preserves bounded sanitized JPEG bytes without sending cookies", async () => {
  const bytes = new Uint8Array([255, 216, 255, 224, 12, 34, 255, 217]);
  const response = await handleMarketProxy(req(`/listings/${id}/photos/0`, "GET", undefined, { Cookie: `demo_session=${"a".repeat(64)}` }), ["listings", id, "photos", "0"], { ...deps, fetcher: async (_url, init) => {
    assert.equal(new Headers(init?.headers).has("Cookie"), false);
    return new Response(bytes, { headers: { "Content-Type": "image/jpeg" } });
  } });
  assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});

test("only listing writes accept photo-sized bodies; suggestions strip unexpected fields", async () => {
  const body = JSON.stringify({ title: "Drill", photoDataUrls: ["x".repeat(10000)] });
  const result = await handleMarketProxy(req("/listings/suggestions", "POST", body), ["listings", "suggestions"], { ...deps, fetcher: async () => Response.json({ description: "Demo drill", category: "tools", dailyPriceSek: 150, source: "title", privateField: "removed" }) });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).privateField, undefined);
  assert.equal((await handleMarketProxy(req("/bookings", "POST", body), ["bookings"], { ...deps, fetcher: async () => { assert.fail("oversized text must not forward"); } })).status, 413);
});

test("search assistance is public, bounded to exact routes and validates shared response shapes", async () => {
  assert.equal(marketPathAllowed(["search", "assist"], "POST"), true);
  assert.equal(marketPathAllowed(["search", "config"], "GET"), true);
  for (const [path, method] of [[["search", "assist"], "GET"], [["search", "config"], "POST"], [["search", "other"], "POST"], [["search", "assist", "extra"], "POST"]] as const) assert.equal(marketPathAllowed([...path], method), false);
  const payload = { mode: "rules", message: "Vilka datum?", filters: { q: "tält", category: "", city: "Stockholm", startDate: "", endDate: "" }, missing: ["dates"], notice: "Rule-based, not AI" };
  const response = await handleMarketProxy(req("/search/assist", "POST", JSON.stringify({ message: "a tent in Stockholm" }), { Cookie: `demo_session=${"a".repeat(64)}` }), ["search", "assist"], { ...deps, fetcher: async (url, init) => {
    assert.equal(String(url), "https://api.example/v1/search/assist");
    assert.equal(new Headers(init?.headers).has("Cookie"), false);
    assert.equal(init?.cache, "no-store");
    return Response.json(payload);
  } });
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), payload);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const config = await handleMarketProxy(req("/search/config"), ["search", "config"], { ...deps, fetcher: async () => Response.json({ aiAvailable: false }) });
  assert.equal(config.status, 200); assert.deepEqual(await config.json(), { aiAvailable: false });
  for (const [path, method, body, reply] of [["assist", "POST", "{}", { ...payload, mode: "invented" }], ["config", "GET", undefined, { aiAvailable: "false" }]] as const) {
    const invalid = await handleMarketProxy(req(`/search/${path}`, method, body), ["search", path], { ...deps, fetcher: async () => Response.json(reply) });
    assert.equal(invalid.status, 502);
  }
});

test("catalogue pages validate every filter, retain the viewer cookie and never cache private results", async () => {
  const page = { items: [], total: 0, nextOffset: null, cities: ["Stockholm"], nextAvailable: {}, ranking: { source: "none", completedRentals: 0 } };
  for (const route of ["catalogue", "my-listings"]) {
    assert.equal(marketPathAllowed([route], "GET"), true);
    assert.equal(marketPathAllowed([route], "POST"), false);
    const cookie = `demo_session=${"a".repeat(64)}`;
    const response = await handleMarketProxy(req(`/${route}?q=drill&limit=12&offset=24&sort=created-desc`, "GET", undefined, { Cookie: cookie }), [route], { ...deps, fetcher: async (url, init) => {
      const target = new URL(String(url));
      assert.equal(target.pathname, `/v1/${route}`); assert.equal(target.searchParams.get("q"), "drill");
      assert.equal(target.searchParams.get("offset"), "24"); assert.equal(target.searchParams.get("limit"), "12");
      assert.equal(new Headers(init?.headers).get("Cookie"), cookie); assert.equal(init?.cache, "no-store");
      return Response.json(page);
    } });
    assert.equal(response.status, 200); assert.deepEqual(await response.json(), page);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    for (const query of ["?userId=" + id, "?q=a&q=b", "?limit=1000", "?latitude=59", "?sort=unknown", "?offset=-1", "?startDate=2030-01-01"]) {
      assert.equal((await handleMarketProxy(req(`/${route}${query}`), [route], { ...deps, fetcher: async () => { assert.fail("Invalid catalogue query must not forward"); } })).status, 400);
    }
    assert.equal((await handleMarketProxy(req(`/${route}`), [route], { ...deps, fetcher: async () => Response.json({ ...page, nextOffset: 999 }) })).status, 502);
  }
});

test("wallet and booking notifications stay available; retired chat routes never reach the backend", async () => {
  const wallet = await handleMarketProxy(req("/wallet"), ["wallet"], { ...deps, fetcher: async () => Response.json({ balanceOre: 10000, entries: [], payouts: [], payoutAvailable: true, maxPayoutOre: 100000, secret: "strip" }) });
  assert.equal(wallet.status, 200); assert.equal(wallet.headers.get("Cache-Control"), "no-store"); assert.equal((await wallet.json()).secret, undefined);
  const notification = await handleMarketProxy(req(`/notifications/${id}/read`, "POST", "{}"), ["notifications", id, "read"], { ...deps, fetcher: async () => Response.json({ ok: true, secret: "strip" }) });
  assert.deepEqual(await notification.json(), { ok: true });
  for (const path of [["conversations"], ["conversations", id, "messages"], ["conversations", id, "read"], ["rental-requests", id, "replies"], ["my-rental-requests"]]) {
    for (const method of ["GET", "POST"]) {
      const response = await handleMarketProxy(req("/" + path.join("/"), method, method === "POST" ? "{}" : undefined), path, { ...deps, fetcher: async () => { assert.fail("Retired chat must never forward"); } });
      assert.equal(response.status, 404);
    }
  }
});

test("listing removal and account deletion are exact bodiless DELETEs returning only {ok:true}", async () => {
  const listingPath = ["listings", id], accountPath = ["auth", "account"];
  for (const path of [listingPath, accountPath]) {
    assert.equal(marketPathAllowed(path, "DELETE"), true);
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH"]) assert.equal(marketPathAllowed(path, method), false, `${path.join("/")} ${method}`);
  }
  for (const path of [["listings", "not-a-uuid"], ["listings", id, "remove"], ["auth", "accounts"], ["auth", "account", id], ["account"]]) assert.equal(marketPathAllowed(path, "DELETE"), false, path.join("/"));

  const calls: { url: string; method?: string; body: unknown; type: string | null; cookie: string | null; expected: string | null }[] = [];
  const cleared = "demo_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax";
  const session = `demo_session=${"c".repeat(64)}`;
  const fetcher = async (url: URL | RequestInfo, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(url), method: init?.method, body: init?.body, type: headers.get("Content-Type"), cookie: headers.get("Cookie"), expected: headers.get("X-Demo-Expected-User") });
    return Response.json({ ok: true }, { headers: String(url).endsWith("/auth/account") ? { "Set-Cookie": cleared } : {} });
  };
  const expectedUser = id.toUpperCase();
  const bare = (path: string, headers: Record<string, string> = {}) => new Request(origin + "/api/market" + path, { method: "DELETE", headers: { Origin: origin, Cookie: session, "X-Demo-Expected-User": expectedUser, ...headers } });

  const listing = await handleMarketProxy(bare(`/listings/${id}`), listingPath, { ...deps, fetcher });
  assert.equal(listing.status, 200);
  assert.deepEqual(await listing.json(), { ok: true });
  assert.equal(listing.headers.get("Set-Cookie"), null);
  const account = await handleMarketProxy(bare("/auth/account"), accountPath, { ...deps, fetcher });
  assert.equal(account.status, 200);
  assert.deepEqual(await account.json(), { ok: true });
  assert.equal(account.headers.get("Set-Cookie"), null, "a (late) account-deletion answer never touches the browser cookie");
  assert.equal(account.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(calls, [
    { url: `https://api.example/v1/listings/${id}`, method: "DELETE", body: undefined, type: null, cookie: session, expected: null },
    { url: "https://api.example/v1/auth/account", method: "DELETE", body: undefined, type: null, cookie: session, expected: id },
  ]);

  // A JSON content type is tolerated, but any body, query or foreign origin is refused before the backend.
  calls.length = 0;
  assert.equal((await handleMarketProxy(bare("/auth/account", { "Content-Type": "application/json" }), accountPath, { ...deps, fetcher })).status, 200);
  assert.equal((await handleMarketProxy(new Request(origin + "/api/market/auth/account", { method: "DELETE", body: "{}", headers: { Origin: origin, "X-Demo-Expected-User": id } }), accountPath, { ...deps, fetcher })).status, 400);
  // The confirmed identity is mandatory and must be one UUID; it is never invented by the proxy.
  for (const value of [undefined, "", "not-a-uuid", `${id},${id}`, `${id}0`]) {
    const headers: Record<string, string> = { Origin: origin, Cookie: session };
    if (value !== undefined) headers["X-Demo-Expected-User"] = value;
    const response = await handleMarketProxy(new Request(origin + "/api/market/auth/account", { method: "DELETE", headers }), accountPath, { ...deps, fetcher });
    assert.equal(response.status, 400, String(value));
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "invalid_expected_user");
  }
  assert.equal((await handleMarketProxy(new Request(origin + `/api/market/listings/${id}?confirm=1`, { method: "DELETE", headers: { Origin: origin } }), listingPath, { ...deps, fetcher })).status, 400);
  assert.equal((await handleMarketProxy(bare("/auth/account", { Origin: "https://attacker.example" }), accountPath, { ...deps, fetcher })).status, 403);
  assert.equal(calls.length, 1);

  // Anything but exactly {ok:true} is not a confirmed removal.
  for (const payload of [{ ok: "true" }, { ok: true, user: { id } }, {}, [true], null]) {
    const response = await handleMarketProxy(bare(`/listings/${id}`), listingPath, { ...deps, fetcher: async () => Response.json(payload) });
    assert.equal(response.status, 502, JSON.stringify(payload));
  }
  // Blocking 409 reasons, 401 and 403 pass through; a lost response stays uncertain.
  for (const [status, code, message] of [[409, "account_changed", "This browser is signed in to a different account."], [409, "balance_remaining", "Your demo wallet still has available credit."], [409, "removal_retry", "Your listings changed. Retry deleting your account."], [401, "unauthorized", "Sign in first."], [403, "not_owner", "Only the owner can remove this listing."]] as const) {
    const response = await handleMarketProxy(bare("/auth/account"), accountPath, { ...deps, fetcher: async () => Response.json({ error: { code, message } }, { status, headers: { "Set-Cookie": cleared } }) });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: { code, message } });
    assert.equal(response.headers.get("Set-Cookie"), null, "errors never relay cookies");
  }
  const lost = await handleMarketProxy(bare(`/listings/${id}`), listingPath, { ...deps, fetcher: async () => { throw new Error("reset"); } });
  assert.equal(lost.status, 504);
  assert.equal(((await lost.json()) as { error: { code: string } }).error.code, "request_uncertain");
});
