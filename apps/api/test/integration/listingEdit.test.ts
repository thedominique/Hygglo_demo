import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import pg from "pg";
import request from "supertest";
import sharp from "sharp";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_USERS, SEED_LISTINGS } from "../../src/db/seed.ts";
import { hashToken } from "../../src/auth.ts";
import { createListingEditRouter } from "../../src/listingEdit.ts";
import { createListingCreationRouter } from "../../src/listingCreation.ts";

const url = process.env.TEST_DATABASE_URL;
describe("owner listing edits postgres", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_listing_edit_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool; let pool: pg.Pool; let app: express.Express; let cookie: string; let otherCookie: string;
  let listingId: string; let photo: string;
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); await seed(pool);
    app = express(); app.use("/v1", createListingEditRouter({ pool, corsOrigins: ["https://demo.example"] }));
    const tokens = [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")];
    [cookie, otherCookie] = tokens.map((token) => `demo_session=${token}`) as [string, string];
    for (let i = 0; i < 2; i++) await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(tokens[i]!), SEED_USERS[i]!.id]);
    listingId = SEED_LISTINGS[0]!.id;
    await pool.query("UPDATE listings SET owner_id=$2 WHERE id=$1", [listingId, SEED_USERS[0]!.id]);
    const bytes = await sharp({ create: { width: 40, height: 30, channels: 3, background: "red" } }).withMetadata().jpeg().toBuffer();
    photo = `data:image/jpeg;base64,${bytes.toString("base64")}`;
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  const endpoint = () => `/v1/listings/${listingId}/edit`;
  const get = () => request(app).get(endpoint()).set("Cookie", cookie);
  const input = async (extra: Record<string, unknown> = {}) => {
    const current = (await get()).body;
    return { title: current.title, description: current.description, category: current.category, city: current.city, dailyPriceSek: current.dailyPriceSek, availableFrom: current.availableFrom, availableUntil: current.availableUntil, expectedRevision: current.revision, requestId: randomUUID(), ...extra };
  };
  const put = (body: object) => request(app).put(endpoint()).set("Cookie", cookie).send(body);
  test("private GET and PUT authenticate and enforce the stored owner before parsing", async () => {
    const before = (await pool.query("SELECT * FROM listings WHERE id=$1", [listingId])).rows;
    for (const method of ["get", "put"] as const) {
      assert.equal((await request(app)[method](endpoint())).status, 401);
      const wrong = await request(app)[method](endpoint()).set("Cookie", otherCookie).set("Content-Type", "application/json").send("{invalid");
      assert.equal(wrong.status, 403); assert.equal(wrong.headers["cache-control"], "no-store");
    }
    assert.equal((await request(app).put(endpoint()).set("Cookie", cookie).set("Origin", "https://evil.example").send({})).status, 403);
    assert.deepEqual((await pool.query("SELECT * FROM listings WHERE id=$1", [listingId])).rows, before);
    const expired = randomBytes(32).toString("hex");
    await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()-interval '1 minute')", [hashToken(expired), SEED_USERS[0]!.id]);
    assert.equal((await request(app).get(endpoint()).set("Cookie", `demo_session=${expired}`)).status, 401);
  });
  test("seed listing metadata is fresh and successful update is durable with safe concurrent retry", async () => {
    const read = await get(); assert.equal(read.status, 200); assert.equal(read.headers["cache-control"], "no-store");
    assert.equal(read.body.owner.id, SEED_USERS[0]!.id); assert.equal(read.body.revision, 1);
    const body = await input({ title: "Edited owner drill", description: "Updated description", city: "Uppsala", dailyPriceSek: 210 });
    const responses = await Promise.all([put(body), put(body)]);
    for (const response of responses) assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(responses[0]!.body, responses[1]!.body);
    assert.equal(responses[0]!.body.revision, 2); assert.equal((await get()).body.city, "Uppsala");
    assert.equal((await put({ ...body, title: "Different request content" })).status, 409);
    assert.equal((await put({ ...body, requestId: randomUUID() })).body.error.code, "stale_listing");
    assert.equal((await get()).body.title, "Edited owner drill");
  });
  test("validation is strict and failed photo decoding leaves metadata and photos unchanged", async () => {
    const body = await input(); const before = (await get()).body;
    for (const extra of [{ title: " " }, { description: "x".repeat(2001) }, { city: "" }, { dailyPriceSek: 0 }, { dailyPriceSek: 1.2 }, { category: "missing" }, { ownerId: SEED_USERS[1]!.id }, { expectedRevision: undefined }, { photoDataUrls: [] }, { photoDataUrls: Array(6).fill(photo) }, { availableFrom: "2026-02-30", availableUntil: "2026-03-01" }, { availableFrom: "2027-01-01", availableUntil: null }]) {
      const response = await put({ ...body, ...extra }); assert.equal(response.status, 400, JSON.stringify(extra));
    }
    const badPhoto = await put({ ...body, title: "Must not persist", photoDataUrls: [photo, "https://example.test/not-fetched.jpg"] });
    assert.equal(badPhoto.status, 400); assert.deepEqual((await get()).body, before);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM listing_photos WHERE listing_id=$1", [listingId])).rows[0].n, 0);
  });
  test("gallery replacement and metadata commit atomically; absent photos preserves all bytes", async () => {
    const saved = await put(await input({ photoDataUrls: [photo, photo] })); assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.photoCount, 2); assert.equal(saved.body.hasPhoto, true);
    const bytes = (await pool.query("SELECT photo FROM listing_photos WHERE listing_id=$1", [listingId])).rows[0].photo;
    assert.equal((await sharp(bytes).metadata()).exif, undefined);
    await put(await input({ title: "Photo unchanged" }));
    assert.deepEqual((await pool.query("SELECT photo FROM listing_photos WHERE listing_id=$1", [listingId])).rows[0].photo, bytes);
    assert.equal((await get()).body.photoCount, 2);
    // A database failure after metadata/cover updates must roll back the entire save.
    await pool.query(`CREATE FUNCTION reject_edit_gallery() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'isolated test failure'; END $$`);
    await pool.query("CREATE TRIGGER reject_edit_gallery BEFORE INSERT ON listing_gallery_photos FOR EACH ROW EXECUTE FUNCTION reject_edit_gallery()");
    const before = (await get()).body;
    assert.equal((await put(await input({ title: "Must roll back", photoDataUrls: [photo, photo] }))).status, 500);
    assert.deepEqual((await get()).body, before);
    assert.deepEqual((await pool.query("SELECT photo FROM listing_photos WHERE listing_id=$1", [listingId])).rows[0].photo, bytes);
    await pool.query("DROP TRIGGER reject_edit_gallery ON listing_gallery_photos");
  });
  test("window edits protect active bookings, and price edits never rewrite booking money", async () => {
    const date = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    // Existing seed bookings are historical fixtures, not active rental requests.
    await pool.query("UPDATE demo_bookings SET status='cancelled' WHERE listing_id=$1", [listingId]);
    const bookingIds: string[] = [];
    for (const status of ["pending_payment", "pending_approval", "confirmed"]) {
      const id = randomUUID(); bookingIds.push(id);
      await pool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,status,payment_status,hold_expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,2,123,246,$8,$9,clock_timestamp()+interval '15 minutes')`, [id, randomUUID(), listingId, SEED_USERS[1]!.id, SEED_USERS[0]!.id, date(5), date(6), status, status === "pending_payment" ? "pending" : "paid"]);
    }
    const money = (await pool.query("SELECT id,daily_price_sek,total_price_sek,wallet_applied_ore,swish_amount_ore,owner_service_fee_ore FROM demo_bookings WHERE id=ANY($1::uuid[]) ORDER BY id", [bookingIds])).rows;
    const before = (await get()).body;
    const excluded = await put(await input({ title: "Not committed", availableFrom: date(8), availableUntil: date(12) }));
    assert.equal(excluded.status, 409, JSON.stringify(excluded.body)); assert.equal(excluded.body.error.code, "booked_dates"); assert.deepEqual((await get()).body, before);
    // Check each protected state independently.
    for (const [index, id] of bookingIds.entries()) {
      await pool.query("UPDATE demo_bookings SET status='cancelled' WHERE id=ANY($1::uuid[]) AND id<>$2", [bookingIds, id]);
      await pool.query("UPDATE demo_bookings SET status=$2 WHERE id=$1", [id, ["pending_payment", "pending_approval", "confirmed"][index]]);
      assert.equal((await put(await input({ availableFrom: date(8), availableUntil: date(12) }))).status, 409);
    }
    const saved = await put(await input({ dailyPriceSek: 333, availableFrom: date(3), availableUntil: date(9) }));
    assert.equal(saved.status, 200, JSON.stringify(saved.body)); assert.equal(saved.body.availableFrom, date(3));
    assert.deepEqual((await pool.query("SELECT id,daily_price_sek,total_price_sek,wallet_applied_ore,swish_amount_ore,owner_service_fee_ore FROM demo_bookings WHERE id=ANY($1::uuid[]) ORDER BY id", [bookingIds])).rows, money);
    assert.equal((await put(await input({ availableFrom: null, availableUntil: null }))).status, 200);
  });
  test("created listings remain editable without breaking publish retry identity", async () => {
    const creationApp = express(); creationApp.use("/v1", createListingCreationRouter({ pool, aiApiKey: "" }));
    const publish = { title: "Published drill", description: "A fictional drill.", category: "tools", city: "Stockholm", dailyPriceSek: 180, requestId: randomUUID(), photoDataUrls: [photo] };
    const created = await request(creationApp).post("/v1/listings").set("Cookie", cookie).send(publish);
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const path = `/v1/listings/${created.body.id}/edit`;
    const first = (await request(app).get(path).set("Cookie", cookie)).body;
    const identity = (await pool.query("SELECT user_id,request_id,request_hash FROM listing_photos WHERE listing_id=$1", [first.id])).rows;
    const saved = await request(app).put(path).set("Cookie", cookie).send({ title: "Edited published drill", description: first.description, category: first.category, city: first.city, dailyPriceSek: 199, expectedRevision: first.revision, requestId: randomUUID(), photoDataUrls: [photo, photo] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body)); assert.equal(saved.body.photoCount, 2); assert.equal(saved.body.revision, 2);
    assert.deepEqual((await pool.query("SELECT user_id,request_id,request_hash FROM listing_photos WHERE listing_id=$1", [first.id])).rows, identity);
    const retried = await request(creationApp).post("/v1/listings").set("Cookie", cookie).send(publish);
    assert.equal(retried.status, 200); assert.equal(retried.body.id, first.id); assert.equal(retried.body.title, "Edited published drill");
  });
});
