import assert from "node:assert/strict";
import { test } from "node:test";
import { loginHref, safeReturnTo, marketRequest, MarketApiError } from "../lib/market-client";
import { calendarDateSchema } from "@demo/contracts";

test("sign-in only returns to a local path and preserves a booking's query", () => {
  assert.equal(safeReturnTo("/listings/abc?start=2026-12-01#booking"), "/listings/abc?start=2026-12-01#booking");
  for (const value of ["https://elsewhere.example", "//elsewhere.example", "/\\elsewhere.example", "/login", "/\n/elsewhere.example", ""]) assert.equal(safeReturnTo(value), "/account");
  assert.equal(loginHref("/account"), "/login?next=%2Faccount");
});

test("calendar contracts reject impossible dates", () => {
  assert.equal(calendarDateSchema.safeParse("2026-02-30").success, false);
  assert.equal(calendarDateSchema.safeParse("2026-13-01").success, false);
  assert.equal(calendarDateSchema.safeParse("2028-02-29").success, true);
});

test("market client sends same-origin uncached JSON and preserves caller headers", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.equal(input, "/api/market/bookings");
    assert.equal(init?.credentials, "same-origin");
    assert.equal(init?.cache, "no-store");
    assert.equal(new Headers(init?.headers).get("Content-Type"), "application/json");
    assert.equal(new Headers(init?.headers).get("X-Test"), "yes");
    assert.ok(init?.signal instanceof AbortSignal);
    return Response.json({ ok: true });
  };
  try { assert.deepEqual(await marketRequest("/bookings", { method: "POST", body: "{}", headers: { "X-Test": "yes" } }), { ok: true }); }
  finally { globalThis.fetch = original; }
});

test("market client exposes typed API errors without inventing success", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ error: { code: "date_conflict", message: "Dates unavailable." } }, { status: 409 });
  try { await assert.rejects(marketRequest("/bookings", { method: "POST", body: "{}" }), (error: unknown) => error instanceof MarketApiError && error.status === 409 && error.code === "date_conflict"); }
  finally { globalThis.fetch = original; }
});
