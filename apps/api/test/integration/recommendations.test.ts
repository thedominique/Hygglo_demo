import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import pg from "pg";
import request from "supertest";
import { recommendationsResponseSchema } from "@demo/contracts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { hashToken } from "../../src/auth.ts";
import { createRecommendationsRouter } from "../../src/recommendations.ts";

const url = process.env.TEST_DATABASE_URL;
describe("private read-only collaborative recommendations postgres", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_recommendations_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool, pool: pg.Pool, app: express.Express, categoryId: number;
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); // Only this new random schema; never seed or mutate shared demo data.
    categoryId = (await pool.query("INSERT INTO categories(slug,name) VALUES('fixtures','Fixtures') RETURNING id")).rows[0].id;
    app = express(); app.use("/v1", createRecommendationsRouter({ pool }));
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  async function fixture() {
    const users = Array.from({ length: 5 }, () => randomUUID());
    for (const id of users) await pool.query("INSERT INTO demo_users(id,name,email,password_hash) VALUES($1,'Fixture',$2,'not-a-password')", [id, `${id}@example.test`]);
    const listings = Array.from({ length: 7 }, () => randomUUID());
    for (const [index, id] of listings.entries()) await pool.query(`INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id)
      VALUES($1,'Fixture item','Fictional test item',$2,'Fixture',1,$3)`, [id, categoryId, users[index === 6 ? 0 : 4]]);
    const cookies: string[] = [];
    for (const userId of users) {
      const token = randomBytes(32).toString("hex"); cookies.push(`demo_session=${token}`);
      await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), userId]);
    }
    const favorite = async (user: number, item: number) => {
      await pool.query("INSERT INTO demo_favorites(user_id,listing_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [users[user], listings[item]]);
    };
    let bookingDate = 0;
    const booking = async (user: number, item: number, options: { status?: string; payment?: string; future?: boolean; policy?: string; available?: boolean } = {}) => {
      await pool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
        status,payment_status,financial_policy_version,owner_credited_at)
        VALUES($1,$2,$3,$4,$5,$6::date,$6::date,1,1,1,$7,$8,$9,CASE WHEN $10 THEN now() ELSE NULL END)`,
      [randomUUID(), randomUUID(), listings[item], users[user], users[item === 6 ? 0 : 4],
        new Date(Date.UTC(options.future ? 2099 : 2000, 0, ++bookingDate)).toISOString().slice(0, 10), options.status ?? "confirmed", options.payment ?? "paid", options.policy ?? "legacy-v1", options.available ?? false]);
    };
    const base = async () => { for (let user = 0; user < 3; user++) for (let item = 0; item < 2; item++) await booking(user, item); };
    const get = (user = 0) => request(app).get("/v1/recommendations").set("Cookie", cookies[user]!);
    return { users, listings, cookies, favorite, booking, base, get };
  }
  test("requires exactly one valid current session, rejects identity/query override; headers protect all responses", async () => {
    const f = await fixture();
    for (const cookie of [undefined, "demo_session=bad", `demo_session=${"a".repeat(64)}`, `${f.cookies[0]}; ${f.cookies[1]}`]) {
      const req = request(app).get("/v1/recommendations"); if (cookie) req.set("Cookie", cookie);
      const response = await req;
      assert.equal(response.status, 401); assert.equal(response.headers["cache-control"], "private, no-store");
      assert.match(response.headers.vary ?? "", /Cookie/i);
    }
    const expired = randomBytes(32).toString("hex");
    await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()-interval '1 second')", [hashToken(expired), f.users[0]]);
    assert.equal((await request(app).get("/v1/recommendations").set("Cookie", `demo_session=${expired}`)).status, 401);
    assert.equal((await request(app).get(`/v1/recommendations?userId=${f.users[1]}`).set("Cookie", f.cookies[0]!)).status, 400);
    assert.equal((await request(app).get("/v1/recommendations?limit=1").set("Cookie", f.cookies[0]!)).status, 400);
  });
  test("A/B/C completed rentals, ownership exclusion, two supporters; identity switch/logout cannot reuse hints; no row mutations", async () => {
    const f = await fixture(); await f.base();
    for (const user of [1, 2]) for (const item of [2, 3, 6]) await f.booking(user, item);
    await f.favorite(0, 6); // Own historical favorite is ignored.
    const snapshot = async () => (await pool.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(f) ORDER BY user_id,listing_id) FROM demo_favorites f) AS favorites,
      (SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM demo_bookings b) AS bookings,
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY token_hash) FROM demo_sessions s) AS sessions`)).rows;
    const before = await snapshot();
    const response = await f.get(); assert.equal(response.status, 200);
    assert.equal(response.headers["cache-control"], "private, no-store"); assert.match(response.headers.vary ?? "", /Cookie/i);
    assert.deepEqual(response.body.items, [f.listings[2], f.listings[3]].sort().map((listingId) => ({ listingId, score: 1 })));
    assert.equal(recommendationsResponseSchema.safeParse(response.body).success, true);
    assert.deepEqual(Object.keys(response.body).sort(), ["items", "source"]);
    assert.ok(response.body.items.every((item: object) => Object.keys(item).sort().join() === "listingId,score"));
    assert.deepEqual((await f.get(3)).body, { items: [], source: "none" });
    assert.deepEqual((await f.get(1)).body, { items: [], source: "none" });
    assert.equal((await request(app).get("/v1/recommendations")).status, 401);
    assert.deepEqual(await snapshot(), before);
    await pool.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken(f.cookies[0]!.split("=")[1]!)]);
    assert.equal((await f.get()).status, 401);
  });
  test("historical favorites neither admit neighbors nor alter completed-rental recommendations", async () => {
    const f = await fixture();
    for (const user of [0, 1, 2]) for (const item of [0, 1]) await f.favorite(user, item);
    for (const user of [1, 2]) await f.favorite(user, 2);
    assert.deepEqual((await f.get()).body, { items: [], source: "none" });
    // Favorite-only peers cannot supplement a single eligible completed-rental peer.
    for (const item of [0, 1]) await f.booking(0, item);
    for (const item of [0, 1, 2]) await f.booking(1, item);
    assert.deepEqual((await f.get()).body, { items: [], source: "none" });
    for (const item of [0, 1, 2]) await f.booking(2, item);
    const before = (await f.get()).body;
    assert.deepEqual(before, { items: [{ listingId: f.listings[2], score: 1 }], source: "collaborative" });
    for (const user of [0, 1, 2, 3]) for (const item of [3, 4, 5, 6]) await f.favorite(user, item);
    assert.deepEqual((await f.get()).body, before);
  });
  test("qualification matches confirmed paid/credited past-date or original-policy available earnings; duplicate rentals max2, historical favorites do not change scores", async () => {
    const f = await fixture(); await f.base();
    for (const user of [1, 2]) {
      await f.favorite(user, 2); await f.booking(user, 2); await f.booking(user, 2); // max2, not SUM
      await f.booking(user, 3, { payment: "credited" });
      await f.booking(user, 4, { future: true, policy: "original-source-v1", available: true });
      await f.booking(user, 5, { future: true }); // legacy credit cannot mark future rental complete
      await f.booking(user, 5, { future: true, available: true });
      await f.booking(user, 5, { future: true, policy: "original-source-v1" });
    }
    const response = await f.get();
    assert.equal(response.status, 200); assert.equal(response.body.source, "collaborative");
    assert.deepEqual(response.body.items, [f.listings[2], f.listings[3], f.listings[4]].sort().map((listingId) => ({ listingId, score: 1 })));
  });
  test("pending, failed, unpaid, unknown, refunded, cancelled/declined/expired rentals never count", async () => {
    const f = await fixture(); await f.base();
    for (const user of [1, 2]) {
      for (const payment of ["not_paid", "pending", "failed", "unknown", "refunded"]) await f.booking(user, 2, { payment });
      for (const status of ["pending_payment", "pending_approval", "payment_failed", "cancelled", "declined", "expired"]) await f.booking(user, 3, { status });
      await f.booking(user, 4, { future: true, payment: "not_paid", policy: "original-source-v1", available: true });
    }
    assert.deepEqual((await f.get()).body, { items: [], source: "none" });
  });
  test("one similar user and one overlap cannot produce recommendations", async () => {
    const f = await fixture(); await f.base(); await f.booking(1, 2);
    assert.deepEqual((await f.get()).body, { items: [], source: "none" });
    await pool.query("DELETE FROM demo_bookings WHERE renter_id=$1 AND listing_id=$2", [f.users[2], f.listings[1]]);
    await f.booking(2, 2);
    assert.deepEqual((await f.get()).body, { items: [], source: "none" });
  });
  test("oversized complete catalogue falls back, never silently truncates; timeout returns bounded none", async () => {
    const f = await fixture(); await f.base(); for (const user of [1, 2]) await f.booking(user, 2);
    const extra = Array.from({ length: 501 }, () => randomUUID());
    try {
      await pool.query(`INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id)
        SELECT id,'Bound fixture','Fictional fixture',$2,'Fixture',1,$3 FROM unnest($1::uuid[]) AS id`, [extra, categoryId, f.users[4]]);
      assert.deepEqual((await f.get()).body, { items: [], source: "none" });
    } finally { await pool.query("DELETE FROM listings WHERE id=ANY($1::uuid[])", [extra]); }
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("LOCK TABLE listings IN ACCESS EXCLUSIVE MODE");
      const start = Date.now(); const response = await f.get();
      assert.equal(response.status, 200); assert.deepEqual(response.body, { items: [], source: "none" });
      assert.ok(Date.now() - start < 4000, "statement timeout should bound the blocked recommendation read");
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    assert.equal((await f.get()).body.source, "collaborative");
  });
});
