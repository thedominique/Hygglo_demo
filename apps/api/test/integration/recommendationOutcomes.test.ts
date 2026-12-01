import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import pg from "pg";
import request from "supertest";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { hashToken } from "../../src/auth.ts";
import { createRecommendationOutcomesRouter, recommendationStatsSchema, RECOMMENDATION_ALGORITHM_VERSION } from "../../src/recommendationOutcomes.ts";

const url = process.env.TEST_DATABASE_URL;
const ORIGIN = "https://demo.example.test";
describe("recommendation outcome telemetry postgres", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_rec_outcomes_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool, pool: pg.Pool, app: express.Express, categoryId: number;
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); // Only this random schema; never shared demo data.
    categoryId = (await pool.query("INSERT INTO categories(slug,name) VALUES('fixtures','Fixtures') RETURNING id")).rows[0].id;
    app = express(); app.use("/v1", createRecommendationOutcomesRouter({ pool, corsOrigins: [ORIGIN] }));
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });

  async function fixture(listingCount = 6) {
    const users = Array.from({ length: 3 }, () => randomUUID());
    for (const id of users) await pool.query("INSERT INTO demo_users(id,name,email,password_hash) VALUES($1,'Fixture',$2,'not-a-password')", [id, `${id}@example.test`]);
    // Listing 0 belongs to user 0 (own); the rest to user 2.
    const listings = Array.from({ length: listingCount }, () => randomUUID());
    for (const [index, id] of listings.entries()) await pool.query(`INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id)
      VALUES($1,'Fixture item','Fictional test item',$2,'Fixture',1,$3)`, [id, categoryId, users[index === 0 ? 0 : 2]]);
    const cookies: string[] = [];
    for (const userId of users) {
      const token = randomBytes(32).toString("hex"); cookies.push(`demo_session=${token}`);
      await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), userId]);
    }
    const post = (user: number, listingIds: unknown[], extra: Record<string, unknown> = {}) => request(app).post("/v1/recommendation-impressions")
      .set("Cookie", cookies[user]!).set("x-demo-expected-user-id", users[user]!).set("Origin", ORIGIN).send({ rankingSource: "hybrid", listingIds, ...extra });
    const stats = (user: number) => request(app).get("/v1/recommendation-stats").set("Cookie", cookies[user]!).set("x-demo-expected-user-id", users[user]!);
    /** Impression at an explicit time (tests only; the endpoint always uses the server clock). */
    const shown = (user: number, item: number, ago: string) => pool.query(`INSERT INTO recommendation_impressions(user_id,listing_id,shown_hour,shown_at,ranking_source,algorithm_version)
      SELECT $1,$2,date_trunc('hour',t AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',t,'history','test-v0' FROM (SELECT now()-$3::interval AS t) x`, [users[user], listings[item], ago]);
    let day = 0;
    const booking = async (user: number, item: number, createdAgo: string, options: { status?: string; payment?: string; future?: boolean; owner?: number } = {}) => {
      const id = randomUUID();
      await pool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
        status,payment_status,financial_policy_version,created_at)
        VALUES($1,$2,$3,$4,$5,$6::date,$6::date,1,1,1,$7,$8,'legacy-v1',now()-$9::interval)`,
      [id, randomUUID(), listings[item], users[user], users[options.owner ?? (item === 0 ? 0 : 2)],
        new Date(Date.UTC(options.future ? 2099 : 2001, 0, ++day)).toISOString().slice(0, 10), options.status ?? "confirmed", options.payment ?? "paid", createdAgo]);
      return id;
    };
    return { users, listings, cookies, post, stats, shown, booking };
  }

  test("auth, origin, media type, payload shape and size limits", async () => {
    const f = await fixture();
    const base = () => request(app).post("/v1/recommendation-impressions").set("Origin", ORIGIN);
    for (const cookie of [undefined, "demo_session=bad", `demo_session=${"a".repeat(64)}`, `${f.cookies[0]}; ${f.cookies[1]}`]) {
      const req = base(); if (cookie) req.set("Cookie", cookie);
      const response = await req.send({ rankingSource: "none", listingIds: [f.listings[1]] });
      assert.equal(response.status, 401); assert.equal(response.headers["cache-control"], "private, no-store");
      const stats = request(app).get("/v1/recommendation-stats"); if (cookie) stats.set("Cookie", cookie);
      assert.equal((await stats).status, 401);
    }
    assert.equal((await base().set("Cookie", f.cookies[0]!).set("Origin", "https://evil.example").send({ rankingSource: "none", listingIds: [f.listings[1]] })).status, 403);
    assert.equal((await base().set("Cookie", f.cookies[0]!).set("Content-Type", "text/plain").send("x")).status, 415);
    for (const body of [{}, { rankingSource: "none", listingIds: [] }, { rankingSource: "other", listingIds: [f.listings[1]] },
      { rankingSource: "none", listingIds: ["not-a-uuid"] }, { rankingSource: "none", listingIds: [f.listings[1], f.listings[1]] },
      { rankingSource: "none", listingIds: [f.listings[1]], q: "secret query" }, { rankingSource: "none", listingIds: Array.from({ length: 25 }, () => randomUUID()) }]) {
      assert.equal((await f.post(0, [], {}).send(body)).status, 400, JSON.stringify(body).slice(0, 80));
    }
    assert.equal((await base().set("Cookie", f.cookies[0]!).set("Content-Type", "application/json").send("{bad")).status, 400);
    assert.equal((await base().set("Cookie", f.cookies[0]!).send({ rankingSource: "none", listingIds: [f.listings[1]], pad: "x".repeat(5000) })).status, 413);
    assert.equal((await request(app).get("/v1/recommendation-impressions").set("Cookie", f.cookies[0]!)).status, 405);
    assert.equal((await request(app).get(`/v1/recommendation-stats?userId=${f.users[1]}`).set("Cookie", f.cookies[0]!)).status, 400);
    assert.equal(Number((await pool.query("SELECT count(*) FROM recommendation_impressions WHERE user_id=$1", [f.users[0]])).rows[0].count), 0);
  });

  test("only active public non-own listings are stored; retries and parallel observer duplicates are idempotent", async () => {
    const f = await fixture();
    await pool.query("UPDATE listings SET removed_at=now() WHERE id=$1", [f.listings[2]]);
    const deletedOwner = randomUUID();
    await pool.query("INSERT INTO demo_users(id,name,email,password_hash,deleted_at) VALUES($1,'Gone',$2,'x',now())", [deletedOwner, `${deletedOwner}@example.test`]);
    await pool.query("UPDATE listings SET owner_id=$2 WHERE id=$1", [f.listings[3], deletedOwner]);
    const ids = [f.listings[0], f.listings[1], f.listings[2], f.listings[3], randomUUID(), f.listings[4]];
    const first = await f.post(0, ids);
    assert.equal(first.status, 200); assert.deepEqual(first.body, { recorded: 2, ignored: 4 });
    // Network retry and two observers firing at once.
    const again = await Promise.all([f.post(0, ids), f.post(0, ids), f.post(0, [f.listings[4]])]);
    for (const response of again) { assert.equal(response.status, 200); assert.equal(response.body.recorded, 0); }
    const rows = (await pool.query("SELECT * FROM recommendation_impressions WHERE user_id=$1 ORDER BY listing_id", [f.users[0]])).rows;
    assert.deepEqual(rows.map((row) => row.listing_id).sort(), [f.listings[1]!, f.listings[4]!].sort());
    assert.deepEqual(Object.keys(rows[0]).sort(), ["algorithm_version", "listing_id", "ranking_source", "shown_at", "shown_hour", "user_id"]);
    assert.ok(rows.every((row) => row.algorithm_version === RECOMMENDATION_ALGORITHM_VERSION && row.ranking_source === "hybrid"));
    // Account switch: the same ids under another session are that user's own rows only.
    // Listing 0 is user 0's own but a normal listing for user 1.
    assert.deepEqual((await f.post(1, ids)).body, { recorded: 3, ignored: 3 });
    assert.equal(Number((await pool.query("SELECT count(*) FROM recommendation_impressions WHERE user_id=$1", [f.users[1]])).rows[0].count), 3);
    // A deleted account's still-valid session is rejected.
    await pool.query("UPDATE demo_users SET deleted_at=now() WHERE id=$1", [f.users[1]]);
    assert.equal((await f.post(1, [f.listings[5]])).status, 401);
    assert.equal((await f.stats(1)).status, 401);
  });

  test("rolling per-user daily cap", async () => {
    const f = await fixture(29);
    // Distinct full-hour offsets stay inside 24h at every wall-clock minute.
    // 59-minute spacing sometimes put two rows in the same unique hour bucket.
    await pool.query(`INSERT INTO recommendation_impressions(user_id,listing_id,shown_hour,shown_at,ranking_source,algorithm_version)
      SELECT $1,l,date_trunc('hour',t AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',t,'none','test-v0'
      FROM unnest($2::uuid[]) l, generate_series(1,23) h, LATERAL (SELECT now()-make_interval(hours=>h) AS t) x
      ORDER BY l,h LIMIT 599`, [f.users[0], f.listings.slice(1, 28)]);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM recommendation_impressions WHERE user_id=$1 AND shown_at>now()-interval '24 hours'", [f.users[0]])).rows[0].n, 599);
    assert.deepEqual((await f.post(0, [f.listings[28]!, f.listings[1]!])).body, { recorded: 1, ignored: 1 });
    assert.deepEqual((await f.post(0, [f.listings[2]!])).body, { recorded: 0, ignored: 1 });
    assert.deepEqual((await f.post(1, [f.listings[2]!])).body, { recorded: 1, ignored: 0 });
  });

  test("stale render identity cannot report or read under a cookie switched in another tab", async () => {
    const f = await fixture();
    for (const expected of [f.users[0]!, ""]) {
      const post = await f.post(1, [f.listings[1]!]).set("x-demo-expected-user-id", expected);
      assert.equal(post.status, 409);
      assert.equal((await f.stats(1).set("x-demo-expected-user-id", expected)).status, 409);
    }
    assert.equal((await f.stats(1)).body.impressions, 0);
    assert.equal((await f.stats(0)).body.impressions, 0);
  });

  test("hourly duplicates do not consume the final daily slot before a new id", async () => {
    const f = await fixture(28);
    const sorted = f.listings.slice(1).sort();
    assert.equal((await f.post(0, [sorted[0]!])).body.recorded, 1);
    await pool.query(`INSERT INTO recommendation_impressions(user_id,listing_id,shown_hour,shown_at,ranking_source,algorithm_version)
      SELECT $1,l,date_trunc('hour',t AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',t,'none','test-v0'
      FROM unnest($2::uuid[]) l, generate_series(1,23) h, LATERAL (SELECT now()-make_interval(hours=>h) AS t) x
      ORDER BY l,h LIMIT 598`, [f.users[0], sorted]);
    assert.deepEqual((await f.post(0, [sorted[0]!, sorted[26]!])).body, { recorded: 1, ignored: 1 });
  });

  test("stats: read-only, at-most-once attribution to a prior impression within 7 days, private per user", async () => {
    const f = await fixture(9);
    // L1: shown 3d and 1d before booking (created now-1h) -> attributed once.
    await f.shown(0, 1, "3 days 2 hours"); await f.shown(0, 1, "1 day 2 hours");
    await f.booking(0, 1, "1 hour");
    // L1 again: a second qualified booking is its own booking, attributed once to the same last prior impression.
    await f.booking(0, 1, "30 minutes");
    // L2: impression 8 days before booking creation -> outside window.
    await f.shown(0, 2, "8 days 2 hours"); await f.booking(0, 2, "1 hour");
    // L3: impression only AFTER booking creation -> not attributed.
    await f.booking(0, 3, "2 days"); await f.shown(0, 3, "1 day");
    // L4: shown, but pending/unknown/cancelled/future-unpaid bookings never qualify.
    await f.shown(0, 4, "2 days");
    await f.booking(0, 4, "1 hour", { status: "pending_payment", payment: "pending" });
    await f.booking(0, 4, "1 hour", { payment: "unknown" });
    await f.booking(0, 4, "1 hour", { status: "cancelled" });
    await f.booking(0, 4, "1 hour", { future: true });
    // (Self rentals are rejected by the demo_bookings renter<>owner CHECK and also by the predicate.)
    // L5: only user 1 saw it; user 0 renting it is not attributed (no cross-user leak).
    await f.shown(1, 5, "2 days"); await f.booking(0, 5, "1 hour");
    // L6: shown to user 0 and completed by user 1 only.
    await f.shown(0, 6, "2 days"); await f.booking(1, 6, "1 hour");

    const snapshot = async () => (await pool.query(`SELECT (SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM demo_bookings b) AS bookings,
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY user_id,listing_id,shown_hour) FROM recommendation_impressions i) AS impressions`)).rows[0];
    const before = await snapshot();
    const response = await f.stats(0);
    assert.equal(response.status, 200); assert.equal(response.headers["cache-control"], "private, no-store");
    assert.equal(recommendationStatsSchema.safeParse(response.body).success, true);
    assert.deepEqual(response.body, {
      algorithmVersion: RECOMMENDATION_ALGORITHM_VERSION, attributionWindowDays: 7,
      impressions: 6, shownListings: 5, completedRentals: 5, attributedRentals: 2, attributedListings: 1,
      conversionRate: 1 / 5, label: "descriptive",
    });
    const other = await f.stats(1);
    assert.deepEqual({ ...other.body, algorithmVersion: undefined }, { algorithmVersion: undefined, attributionWindowDays: 7,
      impressions: 1, shownListings: 1, completedRentals: 1, attributedRentals: 0, attributedListings: 0, conversionRate: 0, label: "descriptive" });
    assert.deepEqual((await f.stats(2)).body.conversionRate, null);
    assert.deepEqual(await snapshot(), before);
    const triggers = await pool.query("SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE NOT t.tgisinternal AND c.relname='recommendation_impressions'");
    assert.equal(triggers.rows[0].n, 0);
  });

  test("database failure is a bounded 503, never a crash", async () => {
    const broken = createPool({ connectionString: url!, options: `-c search_path=${schema}_missing` });
    const f = await fixture();
    const brokenApp = express(); brokenApp.use("/v1", createRecommendationOutcomesRouter({ pool: broken, corsOrigins: [ORIGIN] }));
    const response = await request(brokenApp).post("/v1/recommendation-impressions").set("Cookie", f.cookies[0]!).set("Origin", ORIGIN).send({ rankingSource: "none", listingIds: [f.listings[1]] });
    assert.equal(response.status, 503);
    assert.equal((await request(brokenApp).get("/v1/recommendation-stats").set("Cookie", f.cookies[0]!)).status, 503);
    await broken.end();
  });
});
