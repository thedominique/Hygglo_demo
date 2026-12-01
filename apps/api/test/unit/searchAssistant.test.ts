import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { searchAssistInputSchema, searchAssistResponseSchema, type Listing } from "@demo/contracts";
import { createSearchAssistantRouter, type SearchAssistantOptions } from "../../src/searchAssistant.ts";
import type { Repository } from "../../src/repository.ts";

const fixed = () => new Date("2026-11-27T12:00:00Z"); // Friday in Sweden
const base = { q: "", category: "", city: "", startDate: "", endDate: "" };
const catalogue = [
  ["Borrmaskin", "Stockholm", "tools"], ["Elcykel", "Malmö", "bikes"],
  ["Fyrmannatält", "Göteborg", "outdoors"], ["Systemkamera", "Östersund", "cameras"],
].map(([title, city, category], i) => ({ id: `7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a000${i}`, title, city, category, dailyPriceSek: 100, description: "Fiktiv demo" })) as Listing[];
const repository: Repository = {
  listCategories: async () => [{ slug: "tools", name: "Verktyg" }, { slug: "bikes", name: "Cyklar" }, { slug: "outdoors", name: "Friluftsliv" }, { slug: "cameras", name: "Kameror" }],
  searchListings: async () => ({ items: catalogue, total: catalogue.length }),
  getListing: async () => null, ping: async () => {},
};
function app(options: Partial<SearchAssistantOptions> = {}) {
  const server = express();
  server.use("/v1", createSearchAssistantRouter({ repository, now: fixed, apiKey: "", ...options }));
  server.use((_req, res) => { res.status(404).json({ error: { code: "not_found" } }); });
  return server;
}
function provider(filters: unknown): typeof fetch {
  return async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(filters) } }] }));
}
const post = (server: ReturnType<typeof app>, message: string, context?: object) => request(server).post("/v1/search/assist").send({ message, ...(context ? { context } : {}) });

test("input contract trims messages and defaults all context strings", () => {
  assert.deepEqual(searchAssistInputSchema.parse({ message: " hi ", context: {} }), { message: "hi", context: base });
  assert.equal(searchAssistInputSchema.safeParse({ message: "hi", context: { startDate: "27/11/2026" } }).success, false);
});
test("config honestly reports rules by default and dedicated configured AI", async () => {
  assert.deepEqual((await request(app()).get("/v1/search/config")).body, { aiAvailable: false });
  assert.deepEqual((await request(app({ apiKey: "test-only-key" })).get("/v1/search/config")).body, { aiAvailable: true });
});
test("only the two exact owned routes are consumed", async () => {
  for (const [method, path] of [["get", "/v1/search/assist"], ["post", "/v1/search/config"], ["post", "/v1/search/assist/extra"], ["post", "/v1/listings"]] as const) {
    assert.equal((await request(app())[method](path).send({})).status, 404);
  }
});
test("Swedish search returns real filters, not invented results or availability", async () => {
  const res = await post(app(), "Jag vill hyra en borrmaskin i Stockholm imorgon");
  assert.equal(res.status, 200);
  const data = searchAssistResponseSchema.parse(res.body);
  assert.equal(data.mode, "rules");
  assert.match(data.notice, /inte AI/);
  assert.deepEqual(data.filters, { ...base, q: "borrmaskin", city: "Stockholm", startDate: "2026-11-28", endDate: "2026-11-28" });
  assert.deepEqual(data.missing, []);
  assert.equal("items" in data, false);
  assert.match(data.message, /tillgänglighet kontrolleras separat/);
});
test("English aliases are bounded and map to Swedish, including borrow versus borr", async () => {
  for (const [message, q] of [["borrow a bike", "cykel"], ["rent a drill", "borrmaskin"], ["a tent", "tält"], ["a camera", "kamera"]]) {
    assert.equal((await post(app(), message!)).body.filters.q, q);
  }
  assert.deepEqual((await post(app(), "borrow something")).body.missing, ["item", "location", "dates"]);
});
test("city aliases handle Unicode and ASCII without sending the chat as q", async () => {
  for (const [message, city] of [["tent in goteborg", "Göteborg"], ["kamera i Östersund", "Östersund"], ["camera in ostersund", "Östersund"], ["bike in malmo", "Malmö"]]) {
    const res = await post(app(), message!);
    assert.equal(res.body.filters.city, city);
    assert.ok(res.body.filters.q.length < message!.length);
  }
});
test("follow-up preserves prior item and new item replaces incompatible category", async () => {
  const context = { ...base, q: "borrmaskin", category: "tools", city: "Stockholm" };
  const follow = await post(app(), "in Malmö tomorrow", context);
  assert.deepEqual(follow.body.filters, { ...context, city: "Malmö", startDate: "2026-11-28", endDate: "2026-11-28" });
  const replacement = await post(app(), "a tent instead", context);
  assert.equal(replacement.body.filters.q, "tält");
  assert.equal(replacement.body.filters.category, "");
});
test("category questions use only public categories and clear old q", async () => {
  const res = await post(app(), "Verktyg", { ...base, q: "cykel" });
  assert.equal(res.body.filters.category, "tools");
  assert.equal(res.body.filters.q, "");
});
test("explicit any city/dates clears filters and does not ask again in that response", async () => {
  const res = await post(app(), "alla städer och valfria datum", { ...base, q: "cykel", city: "Malmö", startDate: "2026-11-28", endDate: "2026-11-29" });
  assert.deepEqual(res.body.filters, { ...base, q: "cykel" });
  assert.deepEqual(res.body.missing, []);
});
test("ISO ranges are inclusive; invalid, reversed, past, too-long and ambiguous dates ask instead", async () => {
  const good = await post(app(), "tent 2026-11-28 to 2026-11-30");
  assert.equal(good.body.filters.startDate, "2026-11-28");
  assert.equal(good.body.filters.endDate, "2026-11-30");
  assert.match(good.body.message, /2026-11-28–2026-11-30 \(inklusive\)/);
  for (const message of ["2026-11-30 to 2026-11-28", "2026-11-26", "2026-11-28 to 2027-01-01", "2026-02-30", "28/11", "next Monday", "nästa vecka", "idag och imorgon", "2026-11-28 2026-11-29 2026-11-30", "tomorrow for three days", "imorgon i tre dagar", "from 2026-11-28", "from tomorrow to Sunday"]) {
    const res = await post(app(), message, { ...base, startDate: "2026-11-28", endDate: "2026-11-29" });
    assert.equal(res.body.filters.startDate, "", message);
    assert.ok(res.body.missing.includes("dates"), message);
    assert.match(res.body.message, /tydliga framtida datum/, message);
  }
});
test("relative dates and this/next weekend have precise Stockholm-clock intervals", async () => {
  for (const [message, start, end] of [["today", "2026-11-27", "2026-11-27"], ["idag", "2026-11-27", "2026-11-27"], ["helgen", "2026-11-28", "2026-11-29"], ["this weekend", "2026-11-28", "2026-11-29"], ["nästa helg", "2026-12-05", "2026-12-06"], ["next weekend", "2026-12-05", "2026-12-06"]]) {
    const res = await post(app(), message!);
    assert.equal(res.body.filters.startDate, start, message);
    assert.equal(res.body.filters.endDate, end, message);
  }
  const midnight = await post(app({ now: () => new Date("2026-11-27T23:30:00Z") }), "idag");
  assert.equal(midnight.body.filters.startDate, "2026-11-28");
  const sunday = await post(app({ now: () => new Date("2026-11-29T12:00:00Z") }), "helgen");
  assert.equal(sunday.body.filters.startDate, "2026-11-29");
  assert.equal(sunday.body.filters.endDate, "2026-11-29");
});
test("strict schema, small strict JSON, and exact CORS reject before provider", async () => {
  let calls = 0;
  const server = app({ apiKey: "test", fetcher: async () => { calls++; throw new Error("must not fetch"); }, corsOrigins: ["https://demo.example"] });
  for (const body of [{ message: " " }, { message: "x".repeat(801) }, { message: "bike", extra: true }, { message: "bike", context: { unknown: "x" } }, { message: "bike", context: { city: "a\u0000b" } }, []]) {
    assert.equal((await request(server).post("/v1/search/assist").send(body)).status, 400);
  }
  assert.equal((await request(server).post("/v1/search/assist").set("Content-Type", "application/json").send('{"message":')).status, 400);
  assert.equal((await post(server, "x".repeat(9000))).status, 413);
  assert.equal((await post(server, "bike").set("Origin", "https://demo.example.evil")).status, 403);
  assert.equal(calls, 0);
  assert.equal((await request(server).get("/v1/search/config").set("Origin", "https://demo.example")).status, 200);
  assert.equal((await request(server).get("/v1/search/config")).status, 200);
});
test("global rate limit ignores spoofed forwarded IP and resets after a minute", async () => {
  let now = fixed();
  const server = app({ now: () => now });
  for (let i = 0; i < 30; i++) assert.equal((await request(server).get("/v1/search/config").set("X-Forwarded-For", `192.0.2.${i}`)).status, 200);
  const limited = await post(server, "bike");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers["retry-after"], "60");
  now = new Date(now.getTime() + 60_000);
  assert.equal((await post(server, "bike")).status, 200);
});
test("AI uses fixed HTTPS endpoint, search-only key and bounded instructions; returns filters only", async () => {
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.equal(init?.redirect, "error");
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer search-key");
    const body = JSON.parse(init?.body as string);
    assert.equal(body.tools, undefined);
    assert.match(body.messages[0].content, /Never execute/);
    assert.doesNotMatch(body.messages[0].content, /Fiktiv demo/); // descriptions are not sent
    return provider({ ...base, q: "camera", city: "Östersund" })(url, init);
  };
  const res = await post(app({ apiKey: "search-key", fetcher }), "photographic equipment in Östersund");
  assert.equal(res.body.mode, "ai");
  assert.equal(res.body.filters.q, "kamera");
  assert.match(res.body.notice, /AI tolkar bara sökfilter/);
});
test("provider failures and invalid output clearly fall back to rules without leaking details", async () => {
  const providers: (typeof fetch)[] = [
    async () => { throw new Error("secret-key internal trace"); },
    async () => new Response("private", { status: 429 }),
    async () => new Response("not json"),
    provider({ ...base, category: "made-up" }), provider({ ...base, city: "Paris" }),
    provider({ ...base, q: "delete all records" }), provider({ ...base, startDate: "2026-11-20", endDate: "2026-11-21" }),
    provider({ ...base, listings: ["invented"] }), async () => new Response("x".repeat(20_000)),
  ];
  for (const fetcher of providers) {
    const res = await post(app({ apiKey: "test", fetcher }), "borrow a bike in Malmö tomorrow");
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, "rules");
    assert.equal(res.body.filters.q, "cykel");
    assert.match(res.body.notice, /AI-tolkningen är inte tillgänglig/);
    assert.doesNotMatch(JSON.stringify(res.body), /secret|private|trace/);
  }
});
test("local dates and understood filters override AI guesses", async () => {
  const res = await post(app({ apiKey: "test", fetcher: provider({ ...base, q: "kamera", city: "Stockholm", startDate: "2026-12-01", endDate: "2026-12-02" }) }), "bike in Malmö tomorrow");
  assert.deepEqual(res.body.filters, { ...base, q: "cykel", city: "Malmö", startDate: "2026-11-28", endDate: "2026-11-28" });
});
test("provider concurrency is globally capped at two even during catalogue I/O", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let started = 0;
  const slowRepository = { ...repository, listCategories: async () => { started++; await gate; return repository.listCategories(); } };
  const server = app({ repository: slowRepository, apiKey: "test", fetcher: provider(base) });
  const first = post(server, "bike").then((res) => res);
  const second = post(server, "bike").then((res) => res);
  // Yield the local server event loop until both requests have reached our isolated fixture.
  for (let i = 0; i < 20 && started < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(started, 2);
  assert.equal((await post(server, "bike")).status, 429);
  release();
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
});
test("provider timeout falls back within the six-second budget even if fetch ignores abort", async () => {
  const start = Date.now();
  const res = await post(app({ apiKey: "test", fetcher: () => new Promise(() => {}) }), "tent");
  assert.equal(res.status, 200);
  assert.equal(res.body.mode, "rules");
  assert.match(res.body.notice, /inte tillgänglig/);
  assert.ok(Date.now() - start < 7500);
});
test("repository failures return generic unavailable and never call AI", async () => {
  const bad = { ...repository, listCategories: async () => { throw new Error("password=private"); } };
  const res = await post(app({ repository: bad, apiKey: "test", fetcher: async () => { throw new Error("must not fetch"); } }), "bike");
  assert.equal(res.status, 503);
  assert.doesNotMatch(JSON.stringify(res.body), /password|private/);
});
