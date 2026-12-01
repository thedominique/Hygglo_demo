import test from "node:test";
import assert from "node:assert/strict";
import { createMarketRequest, MarketError } from "../src/lib/market";

test("native auth uses cookie jar and expected user, never an exported credential", async () => {
  let seen: { url: string; options?: RequestInit } | undefined;
  const request = createMarketRequest(async (url, options) => { seen = { url, options }; return Response.json({ ok: true }); }, "https://demo.invalid");
  await request("/bookings?tab=history", { method: "POST", body: { fictional: true }, expectedUserId: "user-1" });
  assert.equal(seen?.url, "https://demo.invalid/v1/bookings?tab=history");
  assert.equal(seen?.options?.credentials, "include");
  assert.deepEqual(seen?.options?.headers, { Accept: "application/json", "Content-Type": "application/json", "X-Demo-Expected-User": "user-1", "X-Demo-Expected-User-Id": "user-1" });
  assert.equal(seen?.options?.body, '{"fictional":true}');
});
test("v1 prefix is accepted without doubling", async () => {
  const request = createMarketRequest(async url => { assert.equal(url, "https://demo.invalid/v1/auth/session"); return Response.json({ user: null }); }, "https://demo.invalid");
  assert.deepEqual(await request("/v1/auth/session"), { user: null });
});
test("rejects cross-origin and traversal paths before fetch", async () => {
  const request = createMarketRequest(async () => { assert.fail("fetch must not run"); });
  for (const path of ["https://evil.invalid", "//evil.invalid", "/\\evil", "/../auth", "/path#fragment"]) await assert.rejects(request(path), (e: unknown) => e instanceof MarketError && e.code === "invalid_path");
});
test("server internals never become native error copy", async () => {
  const request = createMarketRequest(async () => Response.json({ error: { code: "session_changed", message: "private database detail" } }, { status: 409 }));
  await assert.rejects(request("/bookings"), (e: unknown) => e instanceof MarketError && e.status === 409 && e.code === "session_changed" && !e.message.includes("private"));
});
test("network failures preserve uncertain outcomes", async () => {
  const request = createMarketRequest(async () => { throw new TypeError("private network detail"); });
  await assert.rejects(request("/bookings", { method: "POST" }), (e: unknown) => e instanceof MarketError && e.code === "network_error" && e.message.includes("check the result before retrying"));
});
test("unreadable success is not falsely reported successful", async () => {
  const request = createMarketRequest(async () => new Response("not json", { status: 200 }));
  await assert.rejects(request("/auth/session"), (e: unknown) => e instanceof MarketError && e.code === "invalid_response");
});
