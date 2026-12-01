import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import pg from "pg";
import request from "supertest";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { hashToken } from "../../src/auth.ts";
import { createLocalDemandRouter } from "../../src/localDemand.ts";
import { createRentalRequestsRouter } from "../../src/rentalRequests.ts";
import { demandResponseSchema } from "@demo/contracts";
import { listingCalendarBounds } from "../../src/listingAvailability.ts";
const url = process.env.TEST_DATABASE_URL;
describe("local demand isolated PostgreSQL", { skip: !url }, () => {
  const schema = `test_demand_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool, pool: pg.Pool, app: express.Express, users: string[], cookies: string[];
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` }); await runMigrations(pool);
    await pool.query("INSERT INTO categories(slug,name) VALUES('tools','Tools')");
    app = express(); app.set("query parser", "simple"); app.use("/v1", createLocalDemandRouter({ pool })); app.use("/v1", createRentalRequestsRouter({ pool }));
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  beforeEach(async () => {
    await pool.query("TRUNCATE listings,demo_users CASCADE"); users = []; cookies = [];
    for (let i = 0; i < 4; i++) {
      const id = randomUUID(), token = randomBytes(32).toString("hex"); users.push(id); cookies.push(`demo_session=${token}`);
      await pool.query("INSERT INTO demo_users(id,name,email,password_hash) VALUES($1,'Fixture',$2,'fake')", [id, `${id}@example.test`]);
      await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), id]);
    }
  });
  const post = (who = 0, query: object = { q: "domkraft", city: "Stockholm" }, source = "traditional") => request(app).post("/v1/demand-signals").set("Cookie", cookies[who]!).set("X-Demo-Expected-User-Id", users[who]!).send({ query, source });
  const get = (city?: string) => { const req = request(app).get("/v1/demand").set("Cookie", cookies[0]!); return city ? req.query({ city }) : req; };
  async function stock(from?: string, until?: string) { await pool.query("INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id,available_from,available_until) VALUES($1,'domkraft','Fictional car jack',(SELECT id FROM categories WHERE slug='tools'),'Stockholm',100,$2,$3,$4)", [randomUUID(), users[3], from ?? null, until ?? null]); }
  test("server-check retries, unique account threshold, no raw input persistence", async () => {
    const query = { q: "domkraft private@example.test", city: "Stockholm" };
    const first = await post(0, query); assert.equal(first.status, 200, JSON.stringify(first.body)); assert.equal(first.body.reason, "recorded");
    assert.equal((await post(0, query)).body.reason, "duplicate");
    await post(1, query, "ai-search"); let response = await get(); assert.equal(response.body.items[0].distinctAccounts, 2); assert.equal(response.body.suggestions.length, 0);
    await post(2, query); response = await get("Stockholm"); assert.equal(response.status, 200); assert.equal(demandResponseSchema.safeParse(response.body).success, true); assert.equal(response.body.suggestions.length, 1);
    const stored = JSON.stringify((await pool.query("SELECT * FROM demo_demand_searches")).rows); assert.ok(!stored.includes("private@example.test")); assert.ok(!JSON.stringify(response.body).includes(users[0]!));
  });
  test("successful prefix and typo searches use the catalogue matcher, never missing demand", async () => {
    await pool.query("INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id) VALUES($1,'Slagborrhammare för betong','Fictional drill',(SELECT id FROM categories WHERE slug='tools'),'Stockholm',100,$2)", [randomUUID(), users[3]]);
    for (const q of ["slagborr för bet", "slagborrhammare betnog"]) {
      await pool.query("DELETE FROM demo_demand_searches");
      const response = await post(0, { q, city: "Stockholm" });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.reason, "nonempty");
      assert.deepEqual((await pool.query("SELECT outcome FROM demo_demand_searches")).rows.map(r => r.outcome), ["matches"]);
      assert.equal((await get()).body.items.length, 0);
    }
  });
  test("nonempty is stats only; date shortages and filter mismatches never missing inventory", async () => {
    await stock(); assert.equal((await post()).body.reason, "nonempty"); assert.equal((await get()).body.items.length, 0);
    await pool.query("DELETE FROM demo_demand_searches");
    assert.equal((await post(0, { q: "domkraft", city: "Malmö" })).body.reason, "filter_mismatch");
    await pool.query("DELETE FROM demo_demand_searches");
    const today = listingCalendarBounds().today, tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
    await pool.query("UPDATE listings SET available_from=$1,available_until=$1", [tomorrow]);
    assert.equal((await post(0, { q: "domkraft", city: "Stockholm", startDate: today, endDate: today })).body.reason, "date_unavailable");
    assert.equal((await get()).body.items.length, 0);
  });
  test("strict identity, malformed query, deleted user, expiry and wanted cross-source dedup", async () => {
    assert.equal((await request(app).post("/v1/demand-signals").send({ query: {} })).status, 401);
    assert.equal((await post(0, { q: "domkraft", total: 0 })).status, 400);
    const wrong = await request(app).post("/v1/demand-signals").set("Cookie", cookies[0]!).set("X-Demo-Expected-User-Id", users[1]!).send({ query: {} }); assert.equal(wrong.status, 409);
    await post(0); await post(1);
    await pool.query("INSERT INTO demo_rental_requests(id,owner_id,request_id,title,description,city,start_date,end_date) VALUES($1,$2,$3,'Need domkraft','Fictional car jack wanted','Stockholm',CURRENT_DATE,CURRENT_DATE)", [randomUUID(), users[0], randomUUID()]);
    assert.equal((await get()).body.items[0].distinctAccounts, 2);
    await pool.query("UPDATE demo_users SET deleted_at=now() WHERE id=$1", [users[1]]); assert.equal((await get()).body.items[0].distinctAccounts, 1); assert.equal((await post(1)).status, 401);
    await pool.query("UPDATE demo_demand_searches SET created_at=now()-interval '31 days'"); await pool.query("UPDATE demo_rental_requests SET start_date=CURRENT_DATE-2,end_date=CURRENT_DATE-1"); assert.equal((await get()).body.items.length, 0);
  });
  test("concurrent retries are idempotent; daily admission and source diagnostics are bounded", async () => {
    const responses = await Promise.all([post(0), post(0)]); assert.ok(responses.every(r => r.status === 200));
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_demand_searches")).rows[0].n, 1);
    await pool.query("INSERT INTO demo_demand_searches(user_id,intent_id,city,source,outcome) SELECT $1,'fixture-'||n,'Stockholm','traditional','matches' FROM generate_series(1,19) n", [users[0]]);
    assert.equal((await post(0, { q: "tyres", city: "Stockholm" })).status, 429);
    assert.equal((await post(0)).body.reason, "duplicate");
    const unknown = await post(1, { q: "private person@example.test", city: "Stockholm" }, "ai-search"); assert.equal(unknown.body.reason, "unclassified");
    const diagnostics = (await get()).body.diagnostics.searches; assert.ok(diagnostics.some((r: { source: string; outcome: string }) => r.source === "ai-search" && r.outcome === "unclassified"));
    const malformed = await request(app).post("/v1/demand-signals").set("Content-Type", "application/json").send("{"); assert.equal(malformed.status, 400); assert.equal(malformed.body.error.code, "invalid_request");
  });
  test("wanted-post source persists and participates in idempotency without raw search text", async () => {
    const input = { requestId: randomUUID(), title: "Need domkraft", description: "A fictional car jack request", city: "Stockholm", startDate: listingCalendarBounds().today, endDate: listingCalendarBounds().today, searchSource: "ai-search" };
    const send = (body: object) => request(app).post("/v1/rental-requests").set("Cookie", cookies[0]!).send(body);
    const created = await send(input); assert.equal(created.status, 200, JSON.stringify(created.body)); assert.equal(created.body.searchSource, "ai-search");
    assert.equal((await send(input)).body.id, created.body.id);
    assert.equal((await send({ ...input, searchSource: "traditional" })).status, 409);
    assert.equal((await pool.query("SELECT search_source FROM demo_rental_requests")).rows[0].search_source, "ai-search");
  });
});
