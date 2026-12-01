import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { TEST_FEATURES, publicTestCaseName, testRunsResponseSchema } from "@demo/contracts";
import { handleMarketProxy, marketPathAllowed } from "../lib/market-proxy";

const origin = "https://demo.example";
const deps = { baseUrl: "https://api.example" };
const iso = "2026-11-28T12:00:00.000Z";
const run = () => ({
  id: randomUUID(), seq: 0, status: "running", gitCommit: "a".repeat(40), dirty: false, environment: "local",
  startedAt: iso, updatedAt: iso, finishedAt: null, stale: false,
  totals: { total: 1, queued: 1, running: 0, passed: 0, failed: 0, not_run: 0 },
  cases: [{ id: "booking_abcdef123456", feature: "bookings", featureLabel: TEST_FEATURES.bookings, level: "unit", name: publicTestCaseName("booking", 1), status: "queued", durationMs: null, error: null }],
});
const valid = () => ({ generatedAt: iso, latest: run(), lastFinished: null });
const req = (path = "test-runs", method = "GET", headers: Record<string, string> = {}) => new Request(`${origin}/api/market/${path}`, { method, headers });
const call = (r: Request, path: string[], fetcher: typeof fetch) => handleMarketProxy(r, path, { ...deps, fetcher });

test("only exact GET test-runs is allowed", () => {
  assert.equal(testRunsResponseSchema.safeParse(valid()).success, true);
  assert.equal(marketPathAllowed(["test-runs"], "GET"), true);
  for (const m of ["POST", "PUT", "DELETE", "HEAD"]) assert.equal(marketPathAllowed(["test-runs"], m), false);
  assert.equal(marketPathAllowed(["test-runs", "x"], "GET"), false);
  assert.equal(marketPathAllowed([], "GET"), false);
});

test("public read needs no identity, forwards no secrets or cookies, and ignores Set-Cookie", async () => {
  const payload = valid(); let seen: Headers | undefined; let url = "";
  const response = await call(req("test-runs", "GET", { Cookie: `demo_session=${"a".repeat(64)}`, "X-Test-Report-Key": "k".repeat(40), Authorization: "Bearer x", "X-Demo-Api-Key": "y" }), ["test-runs"], async (u, init) => {
    url = String(u); seen = new Headers(init?.headers); assert.equal(init?.method, "GET"); assert.equal(init?.cache, "no-store");
    return Response.json(payload, { headers: { "Set-Cookie": "demo_session=evil" } });
  });
  assert.equal(url, "https://api.example/v1/test-runs");
  for (const h of ["cookie", "x-test-report-key", "authorization", "x-demo-api-key"]) assert.equal(seen!.get(h), null, h);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Set-Cookie"), null);
  assert.deepEqual(await response.json(), payload);
});

test("POST, subpaths and any query never reach the API", async () => {
  const never: typeof fetch = async () => { throw new Error("must not fetch"); };
  assert.equal((await call(req("test-runs", "POST", { Origin: origin, "Content-Type": "application/json" }), ["test-runs"], never)).status, 404);
  assert.equal((await call(req("test-runs/abc"), ["test-runs", "abc"], never)).status, 404);
  for (const q of ["?a=1", "?limit=3", "?x=1&x=2"]) assert.equal((await call(req("test-runs" + q), ["test-runs"], never)).status, 400);
});

test("malformed, extra-field, oversized and failing upstream responses are generic errors", async () => {
  const bad: unknown[] = [{ nope: 1 }, { ...valid(), extra: 1 }, { ...valid(), latest: { ...run(), extra: 1 } }, "text"];
  for (const payload of bad) {
    const r = await call(req(), ["test-runs"], async () => Response.json(payload));
    assert.equal(r.status, 502);
    assert.equal(((await r.json()) as { error: { code: string } }).error.code, "invalid_response");
  }
  const huge = await call(req(), ["test-runs"], async () => new Response(JSON.stringify({ pad: "x".repeat(2 * 1024 * 1024 + 1) })));
  assert.equal(huge.status, 503);
  const down = await call(req(), ["test-runs"], async () => Response.json({ error: { code: "secret_code", message: "db host leaked" } }, { status: 503 }));
  assert.equal(down.status, 502);
  assert.ok(!JSON.stringify(await down.json()).includes("leaked"));
  const thrown = await call(req(), ["test-runs"], async () => { throw new Error("db password"); });
  assert.equal(thrown.status, 503);
  assert.ok(!JSON.stringify(await thrown.json()).includes("password"));
});

test("other paths keep the 512 KB response limit", async () => {
  const r = await call(req("catalogue"), ["catalogue"], async () => new Response(JSON.stringify({ pad: "x".repeat(600_000) })));
  assert.equal(r.status, 503);
});
