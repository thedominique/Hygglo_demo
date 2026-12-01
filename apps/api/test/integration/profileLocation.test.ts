import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import pg from "pg";
import request from "supertest";
import { profileLocationSchema } from "@demo/contracts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { hashToken } from "../../src/auth.ts";
import { createProfileLocationRouter } from "../../src/profileLocation.ts";

const url = process.env.TEST_DATABASE_URL;
describe("private coarse profile city (isolated PostgreSQL only)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_profile_location_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool, pool: pg.Pool, app: express.Express, category: number;
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` }); await runMigrations(pool);
    category = (await pool.query("INSERT INTO categories(slug,name) VALUES('profile-fixtures','Profile fixtures') RETURNING id")).rows[0].id;
    app = express(); app.use("/v1", createProfileLocationRouter({ pool, corsOrigins: ["https://demo.example"] }));
    app.use(((error, _req, res, _next) => { res.status(500).json({ error: { message: String(error) } }); }) as express.ErrorRequestHandler);
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  async function person() {
    const id = randomUUID(), token = randomBytes(32).toString("hex");
    await pool.query("INSERT INTO demo_users(id,name,email,password_hash) VALUES($1,'Fictional city fixture',$2,'not-a-password')", [id, `${id}@example.test`]);
    await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), id]);
    return { id, cookie: `demo_session=${token}` };
  }
  type User = Awaited<ReturnType<typeof person>>;
  const get = (user: User) => request(app).get("/v1/profile-location").set("Cookie", user.cookie).set("X-Demo-Expected-User", user.id);
  const put = (user: User, body: object) => request(app).put("/v1/profile-location").set("Cookie", user.cookie).set("X-Demo-Expected-User", user.id).send(body);
  async function listing(user: User, city: string) {
    const id = randomUUID();
    await pool.query("INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id) VALUES($1,'City fixture','Fictional',$2,$3,1,$4)", [id, category, city, user.id]);
    return id;
  }
  let bookingDay = 0;
  async function booking(renter: User, owner: User, listingId: string, status = "confirmed", payment = "paid", future = false) {
    const id = randomUUID(), date = new Date(Date.UTC(future ? 2099 : 2000, 0, ++bookingDay)).toISOString().slice(0, 10);
    await pool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,status,payment_status,financial_policy_version)
      VALUES($1,$1,$2,$3,$4,$5,$5,1,1,1,$6,$7,'legacy-v1')`, [id, listingId, renter.id, owner.id, date, status, payment]);
  }
  test("session, expected identity, revoked/deleted accounts and no-store protections", async () => {
    const alice = await person(), bob = await person();
    assert.equal((await request(app).get("/v1/profile-location")).status, 401);
    assert.equal((await request(app).get("/v1/profile-location").set("Cookie", alice.cookie)).status, 400);
    for (const method of ["get", "put"] as const) {
      const response = await request(app)[method]("/v1/profile-location").set("Cookie", bob.cookie).set("X-Demo-Expected-User", alice.id).send(method === "put" ? { manualCity: "Stockholm" } : undefined);
      assert.equal(response.status, 409); assert.equal(response.headers["cache-control"], "private, no-store");
    }
    await pool.query("UPDATE demo_users SET deleted_at=now() WHERE id=$1", [alice.id]);
    assert.equal((await get(alice)).status, 401); assert.equal((await put(alice, { manualCity: null })).status, 401);
    await pool.query("DELETE FROM demo_sessions WHERE user_id=$1", [bob.id]);
    assert.equal((await get(bob)).status, 401);
  });
  test("persist partial preferences, clear precedence, infer actual catalogue city and live changes", async () => {
    const user = await person(), other = await person();
    const first = await listing(user, "Lund"), second = await listing(user, "Lund");
    await listing(other, "Malmö");
    const initial = await get(user); assert.equal(initial.status, 200); assert.equal(initial.body.city, "Lund"); assert.equal(initial.body.confidence, "high"); assert.ok(initial.body.cities.includes("Lund"));
    const manual = await put(user, { manualCity: "Lund" }); assert.equal(manual.status, 200);
    const device = await put(user, { deviceCity: "Malmö" }); assert.equal(device.body.city, "Lund"); assert.equal(device.body.mismatch, true);
    assert.equal((await get(user)).body.manualCity, "Lund");
    assert.equal((await put(user, { manualCity: null })).body.city, "Malmö");
    const clear = await put(user, { deviceCity: null }); assert.equal(clear.body.city, "Lund"); assert.equal(clear.body.source, "listings");
    await pool.query("UPDATE listings SET city='Göteborg' WHERE id=$1", [second]);
    assert.equal((await get(user)).body.confidence, "low");
    await pool.query("UPDATE listings SET removed_at=now() WHERE id=$1", [first]);
    const live = await get(user); assert.equal(live.body.city, "Göteborg"); assert.equal(live.body.evidenceCount, 1);
    assert.equal(profileLocationSchema.safeParse(live.body).success, true);
    assert.equal((await get(other)).body.manualCity, null);
    const stored = (await pool.query("SELECT manual_city,device_city FROM demo_profile_locations WHERE user_id=$1", [user.id])).rows[0];
    assert.deepEqual(stored, { manual_city: null, device_city: null });
  });
  test("only completed rentals qualify; active, unpaid, cancelled and others' histories do not", async () => {
    const renter = await person(), owner = await person(), stranger = await person();
    const completed = await listing(owner, "Malmö"), ignored = await listing(owner, "Stockholm");
    await booking(renter, owner, completed);
    await booking(renter, owner, ignored, "confirmed", "paid", true);
    await booking(renter, owner, ignored, "confirmed", "not_paid");
    await booking(renter, owner, ignored, "cancelled", "paid");
    await booking(stranger, owner, ignored);
    const value = await get(renter); assert.equal(value.status, 200); assert.equal(value.body.source, "rentals"); assert.equal(value.body.city, "Malmö"); assert.equal(value.body.evidenceCount, 1);
    await listing(renter, "Uppsala"); assert.equal((await get(renter)).body.city, "Uppsala");
  });
  test("session identity is rechecked after evidence reads and rolls back an old-account write", async () => {
    const alice = await person(), bob = await person();
    let changed = false;
    const guarded = { connect: async () => {
      const client = await pool.connect();
      return { query: async (sql: string, values?: unknown[]) => {
        if (!changed && sql.startsWith("SELECT DISTINCT l.city")) {
          changed = true;
          await pool.query("UPDATE demo_sessions SET user_id=$2 WHERE token_hash=$1", [hashToken(alice.cookie.slice("demo_session=".length)), bob.id]);
        }
        return client.query(sql, values);
      }, release: () => client.release() };
    } } as unknown as pg.Pool;
    const guardedApp = express(); guardedApp.use("/v1", createProfileLocationRouter({ pool: guarded }));
    const response = await request(guardedApp).put("/v1/profile-location").set("Cookie", alice.cookie).set("X-Demo-Expected-User", alice.id).send({ manualCity: "Stockholm" });
    assert.equal(response.status, 401); assert.equal(response.body.city, undefined);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_profile_locations WHERE user_id=ANY($1::uuid[])", [[alice.id, bob.id]])).rows[0].n, 0);
  });
  test("reject coordinates, arbitrary unsupported names, malformed requests, no-op and unsafe origin without writes", async () => {
    const user = await person();
    for (const body of [{}, { latitude: 59.3, longitude: 18.1 }, { manualCity: "59.3,18.1" }, { manualCity: "Madeup City" }, { manualCity: null, coords: {} }, { manualCity: "Main Street 123" }]) assert.equal((await put(user, body)).status, 400, JSON.stringify(body));
    assert.equal((await put(user, { manualCity: "Stockholm" }).set("Origin", "https://evil.example")).status, 403);
    assert.equal((await request(app).get("/v1/profile-location?userId=other").set("Cookie", user.cookie).set("X-Demo-Expected-User", user.id)).status, 400);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_profile_locations WHERE user_id=$1", [user.id])).rows[0].n, 0);
  });
});
