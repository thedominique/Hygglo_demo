import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import pg from "pg";
import request from "supertest";
import { catalogueQuerySchema, catalogueResponseSchema, type CatalogueResponse } from "@demo/contracts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { hashToken } from "../../src/auth.ts";
import { browse, createCatalogueBrowseRouter } from "../../src/catalogueBrowse.ts";
import { listingCalendarBounds } from "../../src/listingAvailability.ts";
import { rentalHistoryScoreSql } from "../../src/rentalHistory.ts";
import { createPgRepository } from "../../src/pgRepository.ts";

const url = process.env.TEST_DATABASE_URL;
const day = (offset: number) => new Date(Date.parse(listingCalendarBounds().today) + offset * 86400000).toISOString().slice(0, 10);
describe("SQL catalogue pages in isolated PostgreSQL", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_catalogue_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool, pool: pg.Pool, app: express.Express;
  let users: string[], cookies: string[];
  const categories = new Map<string, number>();
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool);
    for (const category of ["tools", "audio", "sports", "outdoors", "home", "garden"]) {
      categories.set(category, (await pool.query("INSERT INTO categories(slug,name) VALUES($1,$1) RETURNING id", [category])).rows[0].id);
    }
    app = express(); app.set("query parser", "simple"); app.use("/v1", createCatalogueBrowseRouter({ pool }));
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  beforeEach(async () => {
    await pool.query("TRUNCATE listings,demo_users CASCADE");
    users = Array.from({ length: 4 }, () => randomUUID()); cookies = [];
    for (const id of users) {
      await pool.query("INSERT INTO demo_users(id,name,email,password_hash) VALUES($1,'Fixture',$2,'not-a-password')", [id, `${id}@example.test`]);
      const token = randomBytes(32).toString("hex"); cookies.push(`demo_session=${token}`);
      await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), id]);
    }
  });
  async function listing(options: { owner?: number; category?: string; title?: string; description?: string; city?: string; price?: number; from?: string; until?: string; created?: string } = {}) {
    const id = randomUUID();
    await pool.query(`INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id,available_from,available_until,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10::timestamptz,now()))`,
    [id, options.title ?? "Fixture", options.description ?? "Fictional item", categories.get(options.category ?? "tools"), options.city ?? "Stockholm",
      options.price ?? 1, users[options.owner ?? 3], options.from ?? null, options.until ?? null, options.created ?? null]);
    return id;
  }
  async function booking(id: string, options: { renter?: number; owner?: number; start?: string; end?: string; payment?: string; status?: string; policy?: string; credited?: boolean } = {}) {
    const start = options.start ?? day(2), end = options.end ?? start;
    const days = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
    await pool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
      status,payment_status,financial_policy_version,owner_credited_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,1,$8,$9,$10,$11,CASE WHEN $12 THEN now() ELSE NULL END)`,
    [randomUUID(), randomUUID(), id, users[options.renter ?? 0], users[options.owner ?? 3], start, end, days, options.status ?? "confirmed", options.payment ?? "not_paid", options.policy ?? "legacy-v1", options.credited ?? false]);
  }
  const get = (query: Record<string, string | number> = {}, account?: number, path = "/v1/catalogue") => {
    const req = request(app).get(path).query(query); if (account !== undefined) req.set("Cookie", cookies[account]!); return req;
  };
  async function page(query: Record<string, string | number> = {}, account?: number, path?: string): Promise<CatalogueResponse> {
    const response = await get(query, account, path);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const parsed = catalogueResponseSchema.safeParse(response.body);
    assert.equal(parsed.success, true, JSON.stringify(parsed.error));
    assert.deepEqual(Object.keys(response.body.nextAvailable).sort(), response.body.items.map((item: { id: string }) => item.id).sort());
    return response.body;
  }
  test("requested Swedish prefixes, exact relevance ahead provenance, Unicode, typo bounds and explicit sorts", async () => {
    const prefix = await listing({ title: "Slagborrhammare för betong", price: 1, created: "2024-01-01T00:00:00Z" });
    const exact = await listing({ title: "Slagborr för bet", price: 50, created: "2020-01-01T00:00:00Z" });
    const words = await listing({ title: "Bet med slagborr", price: 20, created: "2022-01-01T00:00:00Z" });
    await pool.query("UPDATE listings SET listing_source='mock' WHERE id=$1", [exact]);
    await pool.query("UPDATE listings SET listing_source='user' WHERE id=ANY($1::uuid[])", [[prefix, words]]);
    await listing({ title: "Slagborrhammare för trä" });
    await listing({ title: "Betongblandare", description: "For walls" });
    const result = await page({ q: "slagborr för bet" });
    assert.equal(result.total, 3);
    assert.deepEqual(result.items.map(item => item.id), [exact, words, prefix]);
    assert.deepEqual((await page({ q: "SLAGBORR FÖR BET", sort: "price-asc" })).items.map(item => item.id), [prefix, words, exact]);
    assert.deepEqual((await page({ q: "slagborr för bet", sort: "created-desc" })).items.map(item => item.id), [prefix, words, exact]);
    assert.deepEqual((await page({ q: "slagborrhammare betnog" })).items.map(item => item.id), [prefix]);
    assert.deepEqual((await page({ q: "slagborrhammare betng" })).items.map(item => item.id), [prefix]);
    assert.deepEqual((await page({ q: "slagborrhammare bettong" })).items.map(item => item.id), [prefix]);
    assert.deepEqual((await page({ q: "slagborrhammare betang" })).items.map(item => item.id), [prefix]);
    assert.equal((await page({ q: "slagborrhammare zetong" })).total, 0); // first character must agree
    assert.equal((await page({ q: "slagborrhamamre betnog" })).total, 0); // at most one typo token
    assert.equal((await page({ q: "slagborrhammare bat" })).total, 0); // short prefixes are literal
    const unicode = await listing({ title: "HÖGTALARE för utomhus", city: "Göteborg" });
    assert.deepEqual((await page({ q: "högt för GO\u0308TE" })).items.map(item => item.id), [unicode]);
    assert.deepEqual((await page({ q: "högtalrae göteborg" })).items.map(item => item.id), [unicode]);
    assert.equal((await page({ q: "skruvdragare betong" })).total, 0);
    // A raw substring of a compound is not an exact word. Source boost cannot
    // promote it ahead of a true exact match, even for a single-token query.
    const exactWord = await listing({ title: "Skruvdragare", created: "2020-01-01T00:00:00Z" });
    const compound = await listing({ title: "Skruvdragarepaket", created: "2025-01-01T00:00:00Z" });
    await pool.query("UPDATE listings SET listing_source='user' WHERE id=$1", [compound]);
    assert.deepEqual((await page({ q: "skruvdragare" })).items.map(item => item.id), [exactWord, compound]);
  });
  test("fuzzy full-set counts, pages, hard filters, own/deleted exclusion and SQL metacharacters", async () => {
    const ids = await Promise.all(Array.from({ length: 137 }, (_, i) => listing({ title: `Slagborrhammare för betong ${i}`, price: i + 1, city: "Karlstad" })));
    await listing({ title: "Slagborrhammare för betong", owner: 0, city: "Karlstad" });
    const removed = await listing({ title: "Slagborrhammare för betong", city: "Karlstad" });
    await pool.query("UPDATE listings SET removed_at=now() WHERE id=$1", [removed]);
    await listing({ title: "Slagborrhammare för betong", owner: 1, city: "Karlstad" });
    await pool.query("UPDATE demo_users SET deleted_at=now() WHERE id=$1", [users[1]]);
    await listing({ title: "Slagborrhammare för betong", city: "Malmö" });
    const filters = { q: "slagborr för bet", city: "Karlstad", category: "tools", sort: "price-asc", limit: 24 };
    const seen: string[] = []; let offset: number | null = 0;
    while (offset !== null) {
      const result = await page({ ...filters, offset }, 0);
      assert.equal(result.total, 137); seen.push(...result.items.map(item => item.id)); offset = result.nextOffset;
    }
    assert.deepEqual(seen, ids);
    assert.equal((await page({ ...filters, offset: 999 }, 0)).total, 137);
    assert.equal((await page({ ...filters, occasion: "ski-trip" }, 0)).total, 0);
    await booking(ids[0]!, { start: day(2), end: day(3) });
    assert.equal((await page({ ...filters, startDate: day(2), endDate: day(2) }, 0)).total, 136);
    assert.equal((await page({ ...filters, category: "audio" }, 0)).total, 0);
    for (const q of ["%_\\", "') OR TRUE --", ".*|()[]{}^$", "slagborr') OR 1=1 --"]) {
      assert.equal((await page({ q }, 0)).total, 0, q);
    }
    const literal = await listing({ title: "100%_special\\name" });
    assert.deepEqual((await page({ q: "%_special\\" })).items.map(item => item.id), [literal]);
  });
  test("bounded SQL plans on 3000 rows, 100-character queries and connector-only/empty search", async (context) => {
    await pool.query(`INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id)
      SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'Slagborrhammare för betong '||n,
        repeat('Fictional tool equipment for renovation outdoors. ',8),$1,'Stockholm',10,$2 FROM generate_series(1,3000) n`, [categories.get("tools"), users[3]]);
    await pool.query("ANALYZE listings");
    const maxQuery = "abcdefghijklmnopqrstuvwx bcdefghijklmnopqrstuvwxy cdefghijklmnopqrstuvwxyz defghijklmnopqrstuvwxyza!";
    assert.equal(maxQuery.length, 100);
    for (const q of ["slagborr för bet", "slagborrhammare betnog", maxQuery]) {
      // Explain the actual production SQL, not a smaller stand-in. The HTTP query below
      // also exercises the unchanged 2s statement timeout and response contract.
      let statement = ""; let parameters: unknown[] | undefined;
      await browse((sql, values) => { statement = sql; parameters = values; return pool.query(sql, values); }, catalogueQuerySchema.parse({ q }), null);
      const plan = (await pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`, parameters)).rows[0]["QUERY PLAN"][0];
      context.diagnostic(`3000-row q=${q}: execution=${plan["Execution Time"]}ms, planning=${plan["Planning Time"]}ms`);
      assert.ok(plan["Execution Time"] < 2000, "SQL search exceeded the production timeout");
      assert.equal((await page({ q })).total, q === maxQuery ? 0 : 3000);
    }
    assert.equal((await page({ q: "" })).total, 3000);
    assert.equal((await page({ q: "för" })).total, 3000);
    assert.equal((await page({ q: "och" })).total, 0); // do not erase an all-connector query
    assert.equal((await page({ q: "for and" })).total, 0); // all retained tokens still required
  });
  test("all 137 rows remain reachable, exact totals beyond page 100, stable ties and empty deep page", async () => {
    const ids = await Promise.all(Array.from({ length: 137 }, () => listing()));
    const seen: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const result = await page({ offset, limit: 24, sort: "price-asc" });
      assert.equal(result.total, 137); seen.push(...result.items.map((item) => item.id)); offset = result.nextOffset;
    }
    assert.deepEqual(seen, ids.sort());
    assert.deepEqual((await page({ offset: 999 })).items, []);
    assert.equal((await page({ offset: 999 })).total, 137);
  });
  test("owner exclusion precedes counts, metadata and pages; identity switches and logout never share results", async () => {
    const a = await listing({ owner: 0, city: "Uppsala" }), b = await listing({ owner: 1, city: "Malmö" });
    await Promise.all(Array.from({ length: 25 }, () => listing()));
    const first = await page({ limit: 24 }, 0), switched = await page({ limit: 24 }, 1), anon = await page({ limit: 24 });
    assert.equal(first.total, 26); assert.equal(switched.total, 26); assert.equal(anon.total, 27);
    assert.ok(!first.items.some((item) => item.id === a)); assert.ok(!switched.items.some((item) => item.id === b));
    assert.ok(!first.cities.includes("Uppsala")); assert.ok(!switched.cities.includes("Malmö")); assert.ok(anon.cities.includes("Uppsala"));
    const own = await page({ sort: "created-desc" }, 0, "/v1/my-listings");
    assert.equal(own.total, 1); assert.deepEqual(own.items.map((item) => item.id), [a]); assert.equal(own.ranking.source, "none");
    assert.deepEqual((await page({}, 1, "/v1/my-listings")).items.map((item) => item.id), [b]);
    assert.equal((await get({}, undefined, "/v1/my-listings")).status, 401);
    for (const path of ["/v1/catalogue", "/v1/my-listings"]) {
      const response = await get({}, 0, path); assert.equal(response.headers["cache-control"], "private, no-store"); assert.match(response.headers.vary ?? "", /Cookie/);
      assert.equal((await get({ userId: users[1]! }, 0, path)).status, 400);
    }
    const response = await get(); assert.match(response.headers["cache-control"] ?? "", /^public/); assert.match(response.headers.vary ?? "", /Cookie/);
    for (const cookie of ["demo_session=bad", `demo_session=${"a".repeat(64)}`, `${cookies[0]}; ${cookies[1]}`]) {
      const response = await request(app).get("/v1/catalogue").set("Cookie", cookie);
      assert.equal(response.status, 401); assert.equal(response.headers["cache-control"], "private, no-store");
    }
    await pool.query("UPDATE demo_sessions SET expires_at=now()-interval '1 second' WHERE user_id=$1", [users[0]]);
    assert.equal((await get({}, 0)).status, 401);
  });
  test("hard filters operate across the full set, literal wildcard search and occasion category gates", async () => {
    await Promise.all(Array.from({ length: 120 }, (_, i) => listing({ title: `A filler ${i}` })));
    const ski = await listing({ category: "sports", title: "Z Skidor", city: "Östersund", price: 50 });
    await listing({ category: "tools", title: "Maskin ski drill", city: "Östersund" });
    await listing({ category: "sports", title: "Vattenskidor", city: "Östersund" });
    await listing({ category: "sports", title: "Maskin", city: "Östersund" });
    assert.deepEqual((await page({ occasion: "ski-trip", city: "Östersund", q: "skid", category: "sports" })).items.map((item) => item.id), [ski]);
    const exact = await listing({ title: "100%_special\\name" });
    assert.deepEqual((await page({ q: "%_special\\" })).items.map((item) => item.id), [exact]);
    const party = await listing({ category: "home", title: "Fällbord till fest" });
    assert.ok((await page({ occasion: "birthday-party" })).items.some((item) => item.id === party));
    const unicode = await listing({ category: "audio", title: "äDJ" });
    assert.ok((await page({ occasion: "party" })).items.some((item) => item.id === unicode));
    const nonWord = await listing({ category: "audio", title: "adjacent" });
    assert.ok(!(await page({ occasion: "party" })).items.some((item) => item.id === nonWord));
    assert.equal((await page({ category: "unknown" })).total, 0);
  });
  test("price/creation/nearest sorts are global, stable and deterministic", async () => {
    const old = await listing({ title: "Z", price: 9, city: "Malmö", created: "2020-01-01T00:00:00Z" });
    const newer = await listing({ title: "A", price: 3, city: "Uppsala", created: "2021-01-01T00:00:00Z" });
    const newest = await listing({ title: "B", price: 5, city: "Stockholm", created: "2022-01-01T00:00:00Z" });
    for (const [sort, expected] of [["price-asc", [newer, newest, old]], ["price-desc", [old, newest, newer]], ["created-asc", [old, newer, newest]], ["created-desc", [newest, newer, old]], ["nearest", [newest, newer, old]]] as const) {
      const result = await page({ sort, nearCity: "Stockholm", offset: 1, limit: 1 });
      assert.equal(result.total, 3); assert.equal(result.items[0]!.id, expected[1]);
    }
  });
  test("inclusive single-day and multi-day overlaps, owner window, cancelled bookings and next-free-day chains", async () => {
    const free = await listing(), booked = await listing(), window = await listing({ from: day(3), until: day(7) });
    const expired = await listing({ from: day(-10), until: day(-1) });
    const horizon = await listing({ from: day(365), until: day(365) });
    await booking(booked, { start: day(0), end: day(2) }); await booking(booked, { start: day(3), end: day(4), renter: 1 });
    await booking(free, { start: day(2), status: "cancelled" });
    assert.deepEqual((await page({ startDate: day(2), endDate: day(2) })).items.map((item) => item.id), [free]);
    const range = await page({ startDate: day(3), endDate: day(5) }); assert.equal(range.total, 2);
    assert.ok(range.items.some((item) => item.id === window)); assert.ok(!range.items.some((item) => item.id === booked));
    const result = await page({ sort: "availability" });
    assert.deepEqual(result.items.map((item) => item.id), [free, window, booked, horizon, expired]);
    assert.equal(result.nextAvailable[booked], day(5)); assert.equal(result.nextAvailable[window], day(3)); assert.equal(result.nextAvailable[expired], null);
    assert.deepEqual((await page({ startDate: day(365), endDate: day(365) })).items.map((item) => item.id).sort(), [free, booked, horizon].sort());
  });
  test("invalid/unknown/repeated/unbounded parameters are rejected, including identity and exact coordinates", async () => {
    for (const query of ["q=a&q=b", "limit=0", "limit=25", "offset=-1", "offset=100001", "limit=1e2", "offset=1.2", "sort=wrong", "unknown=x", "ownerId=x", "latitude=59", "nearCity=London", "q=" + "a".repeat(101), "startDate=2027-02-30&endDate=2027-03-01", `startDate=${day(1)}`, `startDate=${day(1)}&endDate=${day(31)}`, `startDate=${day(2)}&endDate=${day(1)}`, `startDate=${day(-1)}&endDate=${day(0)}`, `startDate=${day(366)}&endDate=${day(366)}`]) {
      assert.equal((await request(app).get(`/v1/catalogue?${query}`)).status, 400, query);
    }
  });
  test("whole-set category half-life and collaborative 60/40 ranking precede slicing; explicit sorts override", async () => {
    const history = await listing({ category: "audio", title: "Z history" });
    const old = await listing({ category: "sports", title: "A old" });
    await booking(history, { start: day(-1), payment: "paid" }); await booking(old, { start: day(-361), payment: "credited" });
    for (const renter of [1, 2]) for (const id of [history, old]) await booking(id, { renter, start: day(-renter - 1), payment: "paid" });
    await Promise.all(Array.from({ length: 122 }, (_, i) => listing({ title: `A filler ${i}` })));
    const peer = await listing({ title: "Z peer" });
    for (const renter of [1, 2]) await booking(peer, { renter, start: day(-renter - 1), payment: "paid" });
    const result = await page({ limit: 1 }, 0);
    assert.equal(result.total, 125); assert.equal(result.ranking.source, "hybrid"); assert.equal(result.ranking.completedRentals, 2);
    // Two half-lives older: recent category's 4/5 * .6 = .48 beats peer's .4.
    assert.equal(result.items[0]!.id, history);
    assert.equal((await page({ limit: 1, offset: 1 }, 0)).items[0]!.id, peer);
    assert.equal((await page({ category: "audio", limit: 1 }, 0)).items[0]!.id, history);
    assert.equal((await page({ sort: "created-desc", limit: 1 }, 0)).items[0]!.id, peer);
    assert.equal((await page({ limit: 1 }, 3)).total, 0); // Owner sees no own listings in catalogue.
    const snapshot = async () => (await pool.query(`SELECT (SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM demo_bookings b) AS bookings,
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY token_hash) FROM demo_sessions s) AS sessions`)).rows;
    const before = await snapshot(); await page({}, 0); assert.deepEqual(await snapshot(), before);
  });
  test("historical favorites do not personalize catalogue or supplement rental neighbors and are never read", async () => {
    const shared = [await listing({ category: "audio" }), await listing({ category: "audio" })];
    const candidate = await listing({ category: "sports" });
    for (const user of [0, 1, 2]) for (const id of shared) await pool.query("INSERT INTO demo_favorites(user_id,listing_id) VALUES($1,$2)", [users[user], id]);
    for (const user of [1, 2]) await pool.query("INSERT INTO demo_favorites(user_id,listing_id) VALUES($1,$2)", [users[user], candidate]);
    assert.deepEqual((await page({}, 0)).ranking, { source: "none", completedRentals: 0 });
    for (const id of shared) await booking(id, { start: day(-1), payment: "paid" });
    for (const id of [...shared, candidate]) await booking(id, { renter: 1, start: day(-2), payment: "paid" });
    assert.deepEqual((await page({}, 0)).ranking, { source: "history", completedRentals: 2 });
    for (const id of [...shared, candidate]) await booking(id, { renter: 2, start: day(-3), payment: "paid" });
    const before = await page({}, 0);
    assert.deepEqual(before.ranking, { source: "hybrid", completedRentals: 2 });
    await pool.query("INSERT INTO demo_favorites(user_id,listing_id) VALUES($1,$2)", [users[0], candidate]);
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("LOCK TABLE demo_favorites IN ACCESS EXCLUSIVE MODE");
      assert.deepEqual(await page({}, 0), before);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
  });
  test("unowned catalogue rows satisfy public Listing contract and cannot enter my-listings via route aliases", async () => {
    const id = await listing();
    await pool.query("UPDATE listings SET owner_id=NULL WHERE id=$1", [id]);
    const result = await page(); assert.equal(result.items[0]!.id, id); assert.equal(result.items[0]!.owner, undefined);
    assert.equal((await page({}, 0)).total, 1);
    assert.equal((await page({}, 0, "/v1/MY-LISTINGS/")).total, 0);
    assert.equal((await get({}, undefined, "/v1/my-listings/")).status, 401);
  });
  test("failed identity or ranking reads fail closed with private uncached errors, never public fallback", async () => {
    await listing({ owner: 0 }); await listing();
    for (const table of ["demo_sessions", "demo_bookings"]) {
      const blocker = await pool.connect();
      try {
        await blocker.query("BEGIN"); await blocker.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
        const start = Date.now(), response = await get({}, 0);
        assert.equal(response.status, 503); assert.ok(Date.now() - start < 3500);
        assert.equal(response.headers["cache-control"], "private, no-store"); assert.equal(response.body.items, undefined);
      } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    }
    assert.equal((await page({}, 0)).total, 1); assert.equal((await page()).total, 2);
  });
  test("my-listings filters and pagination count only the authenticated owner's full set", async () => {
    await Promise.all(Array.from({ length: 121 }, (_, i) => listing({ owner: 0, title: `My tool ${i}`, price: i + 1 })));
    await Promise.all(Array.from({ length: 25 }, () => listing({ owner: 1, title: "My tool other" })));
    const result = await page({ q: "My tool", sort: "price-desc", offset: 120, limit: 12 }, 0, "/v1/my-listings");
    assert.equal(result.total, 121); assert.equal(result.items.length, 1); assert.equal(result.items[0]!.dailyPriceSek, 1); assert.equal(result.nextOffset, null);
    assert.ok(result.items.every((item) => item.owner?.id === users[0]));
    assert.equal((await page({ q: "My tool" }, 1, "/v1/my-listings")).total, 25);
  });
  test("completed-rental popularity is one neutral bounded signal across all pages; explicit sorts override", async () => {
    const fresh = await listing({ created: "2025-01-01T00:00:00Z", price: 1 });
    const used = await listing({ created: "2020-01-01T00:00:00Z", price: 10 });
    for (const options of [
      { start: day(-1), payment: "paid" },
      { start: day(-2), payment: "credited" },
      { start: day(1), payment: "paid", policy: "original-source-v1", credited: true },
    ]) await booking(used, options);
    // Neither state labels nor credit markers alone are completion evidence.
    let past = -10;
    for (const payment of ["not_paid", "pending", "failed", "unknown", "refunded"]) await booking(used, { start: day(past--), payment });
    for (const status of ["pending_payment", "pending_approval", "payment_failed", "cancelled", "declined", "expired"]) await booking(used, { start: day(past--), payment: "paid", status });
    await booking(used, { start: day(2), payment: "paid" });
    await booking(used, { start: day(3), payment: "paid", policy: "legacy-v1", credited: true });
    // Self-rentals are rejected by the DB as well as excluded by the shared predicate.
    await assert.rejects(booking(used, { start: day(-3), payment: "paid", renter: 3 }), /check constraint/);
    await Promise.all(Array.from({ length: 121 }, () => listing({ created: "2021-01-01T00:00:00Z" })));
    const snapshot = async () => (await pool.query(`SELECT (SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM demo_bookings b) AS bookings,
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM demo_wallet_entries e) AS ledger,
      (SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) FROM demo_wallets w) AS wallets`)).rows;
    const before = await snapshot();
    const first = await page({ limit: 1 });
    assert.equal(first.total, 123); assert.equal(first.items[0]!.id, used);
    assert.deepEqual(first.items[0]!.rentalHistory, { completedRentals: 3, trustScore: 68.75 });
    assert.deepEqual((await createPgRepository(pool).getListing(used))!.rentalHistory, first.items[0]!.rentalHistory);
    const scores = (await pool.query<{ n: number; score: string }>(`SELECT n,${rentalHistoryScoreSql('n')} AS score FROM unnest(ARRAY[0,1,5,10000000]) n ORDER BY n`)).rows.map((row) => Number(row.score));
    assert.equal(scores[0], 50);
    for (let i = 1; i < scores.length; i++) assert.ok(scores[i]! > scores[i-1]! && scores[i]! < 100);
    const seen: string[] = []; let offset: number | null = 0;
    while (offset !== null) { const result = await page({ offset }); seen.push(...result.items.map((item) => item.id)); offset = result.nextOffset; }
    assert.equal(new Set(seen).size, 123); assert.equal(seen[0], used); assert.equal(seen[1], fresh);
    assert.deepEqual((await page({ sort: "created-desc", limit: 1 })).items[0]!.rentalHistory, { completedRentals: 0, trustScore: 50 });
    assert.equal((await page({ sort: "price-desc", limit: 1 })).items[0]!.id, used);
    await page({}, 0); assert.deepEqual(await snapshot(), before);
    await booking(used, { start: day(-4), payment: "paid" });
    const raised = (await page({ limit: 1 })).items[0]!.rentalHistory!;
    assert.equal(raised.completedRentals, 4); assert.ok(raised.trustScore > 68.75 && raised.trustScore < 100);
  });
  test("recommendation overflow becomes neutral without dropping catalogue rows or totals", async () => {
    const preferred = await listing({ category: "audio", title: "Z preferred" });
    await booking(preferred, { start: day(-1), payment: "paid" });
    await Promise.all(Array.from({ length: 501 }, (_, i) => listing({ title: `A filler ${i}` })));
    const result = await page({ limit: 24, offset: 480 }, 0);
    assert.equal(result.total, 502); assert.equal(result.items.length, 22); assert.equal(result.nextOffset, null);
    assert.deepEqual(result.ranking, { source: "none", completedRentals: 0 });
  });
});
