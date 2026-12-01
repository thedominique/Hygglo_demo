import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { categoriesResponseSchema, errorResponseSchema, listingSchema, listingsResponseSchema } from "@demo/contracts";
import type { Listing } from "@demo/contracts";
import { createApp } from "../../src/app.ts";
import type { ListingFilter, Repository } from "../../src/repository.ts";
import { escapeLike } from "../../src/pgRepository.ts";
import { loadConfig } from "../../src/config.ts";

const listing: Listing = {
  id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001",
  title: "Borrmaskin",
  description: "Demo",
  category: "tools",
  city: "Stockholm",
  dailyPriceSek: 150,
};

function fakeRepo(over: Partial<Repository> = {}) {
  const calls: ListingFilter[] = [];
  const repo: Repository = {
    listCategories: async () => [{ slug: "tools", name: "Verktyg" }],
    searchListings: async (f) => {
      calls.push(f);
      return { items: [listing], total: 1 };
    },
    getListing: async (id) => (id === listing.id ? listing : null),
    ping: async () => {},
    ...over,
  };
  return { repo, calls };
}
const quiet = () => {};

test("recommendations are mounted privately and never query the database without a session", async () => {
  const pool = { query: async () => assert.fail("Unauthenticated database query"), connect: async () => assert.fail("Unauthenticated connection") } as never;
  const app = createApp({ repository: fakeRepo().repo, marketplace: { pool } });
  const response = await request(app).get("/v1/recommendations");
  assert.equal(response.status, 401);
  assert.equal(response.headers["cache-control"], "private, no-store");
  assert.match(response.headers.vary ?? "", /Cookie/);
  assert.equal((await request(app).post("/v1/recommendations").send({})).status, 404);
});

test("healthz", async () => {
  const res = await request(createApp({ repository: fakeRepo().repo })).get("/healthz");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: "ok", service: "api" });
});

test("public search assistant is mounted without a marketplace session", async () => {
  const app = createApp({ repository: fakeRepo().repo });
  const config = await request(app).get("/v1/search/config");
  assert.equal(config.status, 200);
  assert.equal(typeof config.body.aiAvailable, "boolean");
  const result = await request(app).post("/v1/search/assist").send({ message: "borrmaskin Stockholm valfria datum" });
  assert.equal(result.status, 200);
  assert.equal(result.headers["cache-control"], "no-store");
  assert.equal(result.body.filters.q, "borrmaskin");
  assert.equal(result.body.filters.city, "Stockholm");
  assert.deepEqual(result.body.missing, []);
});

test("GET /v1/listings/:id returns direct listing, 400 malformed, 404 unknown, generic 500", async () => {
  const app = createApp({ repository: fakeRepo().repo, logError: quiet });
  const ok = await request(app).get(`/v1/listings/${listing.id}`);
  assert.equal(ok.status, 200);
  assert.deepEqual(listingSchema.parse(ok.body), listing);
  assert.equal("item" in ok.body, false);
  for (const bad of ["abc", "1234", "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a000"]) {
    const res = await request(app).get(`/v1/listings/${bad}`);
    assert.equal(res.status, 400, bad);
    errorResponseSchema.parse(res.body);
  }
  const nf = await request(app).get("/v1/listings/7b1f3a52-0c1e-4a57-9a6e-1d1c0b2affff");
  assert.equal(nf.status, 404);
  errorResponseSchema.parse(nf.body);
  const boom = fakeRepo({ getListing: async () => { throw new Error("password=secret"); } });
  const res = await request(createApp({ repository: boom.repo, logError: quiet })).get(`/v1/listings/${listing.id}`);
  assert.equal(res.status, 500);
  errorResponseSchema.parse(res.body);
  assert.doesNotMatch(JSON.stringify(res.body), /secret/);
});

test("readyz 200 and 503 without leaking internals", async () => {
  const ok = await request(createApp({ repository: fakeRepo().repo })).get("/readyz");
  assert.equal(ok.status, 200);
  const bad = fakeRepo({ ping: async () => { throw new Error("password=secret host=db"); } });
  const res = await request(createApp({ repository: bad.repo, logError: quiet })).get("/readyz");
  assert.equal(res.status, 503);
  errorResponseSchema.parse(res.body);
  assert.doesNotMatch(JSON.stringify(res.body), /secret|host/);
});

test("readyz 503 on hanging db", async () => {
  const hang = fakeRepo({ ping: () => new Promise(() => {}) });
  const res = await request(createApp({ repository: hang.repo, readyTimeoutMs: 20, logError: quiet })).get("/readyz");
  assert.equal(res.status, 503);
});

test("listings returns contract shape and passes filters", async () => {
  const { repo, calls } = fakeRepo();
  const app = createApp({ repository: repo });
  const res = await request(app).get("/v1/listings").query({ q: " bor ", category: "tools" });
  assert.equal(res.status, 200);
  listingsResponseSchema.parse(res.body);
  assert.deepEqual(calls[0], { q: "bor", category: "tools" });
  await request(app).get("/v1/listings?q=&category=");
  assert.deepEqual(calls[1], { q: undefined, category: undefined });
});

test("listings invalid queries are 400", async () => {
  const { repo, calls } = fakeRepo();
  const app = createApp({ repository: repo });
  const bad = [
    "q=" + "a".repeat(101),
    "category=" + "a".repeat(65),
    "q=a&q=b",
    "category=a&category=b",
    "q[x]=1",
    "q[]=1",
    "other=1",
    "q=a%00b",
  ];
  for (const qs of bad) {
    const res = await request(app).get(`/v1/listings?${qs}`);
    assert.equal(res.status, 400, qs);
    assert.equal(errorResponseSchema.parse(res.body).error.code, "invalid_query");
  }
  assert.equal(calls.length, 0);
  assert.equal((await request(app).get("/v1/listings?q=" + "a".repeat(100))).status, 200);
});

test("categories", async () => {
  const res = await request(createApp({ repository: fakeRepo().repo })).get("/v1/categories");
  assert.equal(res.status, 200);
  categoriesResponseSchema.parse(res.body);
});

test("db failure gives generic 500", async () => {
  const boom = new Error("relation listings does not exist");
  const { repo } = fakeRepo({ searchListings: async () => { throw boom; }, listCategories: async () => { throw boom; } });
  const app = createApp({ repository: repo, logError: quiet });
  for (const path of ["/v1/listings", "/v1/categories"]) {
    const res = await request(app).get(path);
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { error: { code: "internal_error", message: "Internal server error." } });
  }
});

test("missing routes and write methods are 404 JSON errors", async () => {
  const app = createApp({ repository: fakeRepo().repo });
  const a = await request(app).get("/nope");
  assert.equal(a.status, 404);
  errorResponseSchema.parse(a.body);
  assert.equal((await request(app).post("/v1/listings").send({})).status, 404);
});

test("cors only for configured origins; security headers present", async () => {
  const app = createApp({ repository: fakeRepo().repo, corsOrigins: ["https://web.example"] });
  const ok = await request(app).get("/healthz").set("Origin", "https://web.example");
  assert.equal(ok.headers["access-control-allow-origin"], "https://web.example");
  const other = await request(app).get("/healthz").set("Origin", "https://evil.example");
  assert.equal(other.headers["access-control-allow-origin"], undefined);
  assert.equal(ok.headers["x-content-type-options"], "nosniff");
  assert.equal(ok.headers["x-powered-by"], undefined);
});

test("escapeLike escapes wildcards", () => {
  assert.equal(escapeLike("100%_a\\b"), "100\\%\\_a\\\\b");
});

test("config validation", () => {
  assert.throws(() => loadConfig({}), /DATABASE_URL/);
  assert.throws(() => loadConfig({ DATABASE_URL: "mysql://x" }), /DATABASE_URL/);
  assert.throws(() => loadConfig({ DATABASE_URL: "postgres://x/y", PORT: "abc" }), /PORT/);
  const c = loadConfig({ DATABASE_URL: "postgres://x/y", WEB_ORIGIN: "https://a, https://b" });
  assert.equal(c.port, 4000);
  assert.deepEqual(c.corsOrigins, ["https://a", "https://b"]);
});

test("TEST_REPORT_KEY config accepts only bounded visible keys and never leaks", () => {
  const base = { DATABASE_URL: "postgres://x/y" };
  const key = "a1".repeat(32);
  assert.equal(loadConfig(base).testReportKey, undefined);
  assert.equal(loadConfig({ ...base, TEST_REPORT_KEY: "" }).testReportKey, undefined);
  assert.equal(loadConfig({ ...base, TEST_REPORT_KEY: "short" }).testReportKey, undefined);
  assert.equal(loadConfig({ ...base, TEST_REPORT_KEY: "a".repeat(257) }).testReportKey, undefined);
  assert.equal(loadConfig({ ...base, TEST_REPORT_KEY: `${key} ` }).testReportKey, undefined);
  assert.equal(loadConfig({ ...base, TEST_REPORT_KEY: key }).testReportKey, key);
  assert.throws(() => loadConfig({ DATABASE_URL: "mysql://x", TEST_REPORT_KEY: key }), (e: Error) => !e.message.includes(key));
});

test("test-runs: public GET works without a database row; POST never stores without a valid key", async () => {
  const queries: string[] = [];
  let connects = 0, releases = 0;
  const client = {
    query: async (q: string | { text: string }) => { queries.push(typeof q === "string" ? q : q.text); return { rows: [] }; },
    release: () => { releases++; },
  };
  const pool = { query: async (q: string) => { queries.push(q); return { rows: [] }; }, connect: async () => { connects++; return client; } };
  const key = "b2".repeat(32);
  const marketplace = { pool, secureCookies: false } as unknown as Parameters<typeof createApp>[0]["marketplace"];
  const get = await request(createApp({ repository: fakeRepo().repo, marketplace, testReportKey: key })).get("/v1/test-runs");
  assert.equal(get.status, 200);
  assert.equal(get.headers["cache-control"], "no-store");
  assert.equal(get.body.latest, null);
  assert.equal(connects, 1);
  assert.equal(releases, 1);
  for (const testReportKey of [undefined, "", "short", key]) {
    const app = createApp({ repository: fakeRepo().repo, marketplace, testReportKey });
    const bad = await request(app).post("/v1/test-runs").set("X-Test-Report-Key", "c3".repeat(32)).send({});
    assert.ok([401, 503].includes(bad.status));
    assert.ok(!JSON.stringify(bad.body).includes(key));
  }
  assert.equal(connects, 1, "rejected writes must not even acquire a connection");
  assert.equal(releases, connects);
  assert.equal(queries.some((q) => /insert|delete|update/i.test(q)), false);
});
