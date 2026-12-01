import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import express from "express";
import pg from "pg";
import request from "supertest";
import sharp from "sharp";
import { availabilitySchema, listingSchema } from "@demo/contracts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_USERS, SEED_LISTINGS } from "../../src/db/seed.ts";
import { hashToken } from "../../src/auth.ts";
import { createListingCreationRouter } from "../../src/listingCreation.ts";
import { calendarBounds, createMarketplaceRouter } from "../../src/marketplace.ts";
import { createPgRepository } from "../../src/pgRepository.ts";
import { sanitizeListingPhoto } from "../../src/listingCreationPhoto.ts";
import { BookingPayments, bookingTransaction } from "../../src/bookingPayments.ts";
import { postWalletEntry } from "../../src/wallet.ts";
import { createSwishRepository } from "../../src/swishRepository.ts";
import { SwishService } from "../../src/swish.ts";
import { configuration, created, paid } from "../swishFixtures.ts";

const url = process.env.TEST_DATABASE_URL;
const date = (n: number) => new Date(Date.parse(calendarBounds().today) + n * 86400000).toISOString().slice(0, 10);
describe("optional listing availability window (isolated PostgreSQL, fake MSS only)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_listing_window_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool; let pool: pg.Pool; let app: express.Express;
  let owner: string; let renter: string; let creates = 0; let gets = 0; let expiryCalls = 0; let reconcileCalls = 0;
  let input: { title: string; photoDataUrl: string; description: string; category: string; city: string; dailyPriceSek: number; requestId: string };
  let restrictedId: string;
  const publish = (patch: object = {}) => request(app).post("/v1/listings").set("Cookie", owner).send({ ...input, ...patch });
  const book = (start: number, end: number, extra: object = {}) => request(app).post("/v1/bookings").set("Cookie", renter).send({ listingId: restrictedId, startDate: date(start), endDate: date(end), requestId: randomUUID(), ...extra });
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); await seed(pool);
    const cookies: string[] = [];
    for (const user of SEED_USERS.slice(0, 2)) {
      const token = randomBytes(32).toString("hex"); cookies.push(`demo_session=${token}`);
      await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), user.id]);
    }
    [owner, renter] = cookies as [string, string];
    const bytes = await sharp({ create: { width: 40, height: 30, channels: 3, background: "red" } }).jpeg().toBuffer();
    input = { title: "Window drill", description: "Editable drill draft.", category: "tools", city: "Stockholm", dailyPriceSek: 100, requestId: randomUUID(), photoDataUrl: `data:image/jpeg;base64,${bytes.toString("base64")}` };
    const swish = new SwishService(configuration, createSwishRepository(pool), {
      create: async () => { creates++; return created; }, get: async () => { gets++; return paid; },
    });
    class TrackedPayments extends BookingPayments {
      override async expireHolds(listingId?: string) { expiryCalls++; return super.expireHolds(listingId); }
      override async reconcile(id: string) { reconcileCalls++; return super.reconcile(id); }
    }
    app = express();
    app.use("/v1", createListingCreationRouter({ pool, aiApiKey: "" }));
    app.use("/v1", createMarketplaceRouter({ pool, payments: new TrackedPayments(pool, swish) }));
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  test("legacy rows and no-window publish remain unrestricted and preserve original single/multi-photo hashes", async () => {
    const repository = createPgRepository(pool);
    const legacy = await repository.getListing(SEED_LISTINGS[0]!.id);
    assert.equal(legacy?.availableFrom, null); assert.equal(legacy?.availableUntil, null);
    for (const gallery of [false, true]) {
      const { photoDataUrl, ...details } = input;
      const body = gallery ? { ...details, photoDataUrl: undefined, photoDataUrls: [photoDataUrl, photoDataUrl], requestId: randomUUID() } : { ...input, requestId: randomUUID() };
      const response = await publish(body); assert.equal(response.status, 200, JSON.stringify(response.body));
      const listing = listingSchema.parse(response.body); assert.equal(listing.availableFrom, null); assert.equal(listing.availableUntil, null);
      const photo = await sanitizeListingPhoto(photoDataUrl);
      const hash = createHash("sha256").update(JSON.stringify({ title: input.title, description: input.description, category: input.category, city: input.city, dailyPriceSek: input.dailyPriceSek })).update(photo.bytes);
      if (gallery) hash.update(`\u0000photo:${photo.bytes.length}:`).update(photo.bytes);
      assert.equal((await pool.query("SELECT request_hash FROM listing_photos WHERE listing_id=$1", [listing.id])).rows[0].request_hash, hash.digest("hex"));
      assert.equal((await publish({ ...body, availableFrom: null, availableUntil: null })).body.id, listing.id);
      assert.equal((await publish({ ...body, availableFrom: date(10), availableUntil: date(20) })).status, 409);
    }
  });
  test("listing creation time is persisted UTC ISO metadata, not UUID order or query time", async () => {
    const repo = createPgRepository(pool);
    await pool.query("UPDATE listings SET created_at=$2 WHERE id=$1", [SEED_LISTINGS[0]!.id, "2025-02-03T08:05:06.123+02:00"]);
    await pool.query("UPDATE listings SET created_at=$2 WHERE id=$1", [SEED_LISTINGS[1]!.id, "2026-06-07T08:09:10.456Z"]);
    const first = listingSchema.parse(await repo.getListing(SEED_LISTINGS[0]!.id));
    const second = listingSchema.parse(await repo.getListing(SEED_LISTINGS[1]!.id));
    assert.equal(first.createdAt, "2025-02-03T06:05:06.123Z"); assert.equal(second.createdAt, "2026-06-07T08:09:10.456Z");
    const catalogue = await repo.searchListings({});
    assert.equal(catalogue.items.find((l) => l.id === first.id)?.createdAt, first.createdAt);
    assert.equal(catalogue.items.find((l) => l.id === second.id)?.createdAt, second.createdAt);
    assert.equal(listingSchema.safeParse({ ...first, createdAt: "yesterday" }).success, false);
    assert.equal(listingSchema.safeParse({ ...first, createdAt: new Date(first.createdAt!) }).success, false);
    const { createdAt: _time, ...legacy } = first;
    assert.equal(listingSchema.safeParse(legacy).success, true);
  });
  test("publish window persists atomically, reads through public/catalogue, and retries conflict on changed dates", async () => {
    const window = { availableFrom: date(10), availableUntil: date(80) };
    const requestId = randomUUID();
    const responses = await Promise.all([1, 2].map(() => publish({ ...window, requestId, photoDataUrl: undefined, photoDataUrls: [input.photoDataUrl, input.photoDataUrl] })));
    for (const response of responses) assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(responses[0]!.body, responses[1]!.body);
    restrictedId = responses[0]!.body.id;
    const repo = createPgRepository(pool);
    const createdAt = (await pool.query<{ created_at: Date }>("SELECT created_at FROM listings WHERE id=$1", [restrictedId])).rows[0]!.created_at.toISOString();
    for (const listing of [responses[0]!.body, await repo.getListing(restrictedId), (await repo.searchListings({ q: input.title })).items.find((l) => l.id === restrictedId)]) {
      assert.equal(listing?.availableFrom, window.availableFrom); assert.equal(listing?.availableUntil, window.availableUntil);
      assert.equal(listingSchema.parse(listing).createdAt, createdAt);
    }
    assert.equal((await publish({ ...window, requestId, photoDataUrl: undefined, photoDataUrls: [input.photoDataUrl, input.photoDataUrl], availableUntil: date(81) })).status, 409);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM listing_gallery_photos WHERE listing_id=$1", [restrictedId])).rows[0].n, 1);
  });
  test("partial, invalid, past, reversed and beyond-horizon inputs reject with no listing/photo insert", async () => {
    const before = (await pool.query("SELECT count(*)::int AS n FROM listings")).rows[0].n;
    for (const patch of [
      { availableFrom: date(1) }, { availableUntil: date(2) }, { availableFrom: null, availableUntil: date(2) },
      { availableFrom: date(1), availableUntil: "2027-02-30" }, { availableFrom: date(-1), availableUntil: date(2) },
      { availableFrom: date(2), availableUntil: date(1) }, { availableFrom: date(1), availableUntil: date(366) },
    ]) assert.equal((await publish({ ...patch, requestId: randomUUID() })).status, 400, JSON.stringify(patch));
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM listings")).rows[0].n, before);
  });
  test("DB constraints reject partial/reversed/infinite/overlong windows but allow old expired and legacy rows", async () => {
    for (const [from, until] of [[date(1), null], [null, date(1)], [date(2), date(1)], [date(0), date(366)], ["infinity", "infinity"]]) {
      await assert.rejects(pool.query("UPDATE listings SET available_from=$2,available_until=$3 WHERE id=$1", [restrictedId, from, until]), /listings_availability_window_check/);
    }
    await pool.query("UPDATE listings SET available_from='2020-01-01',available_until='2020-02-01' WHERE id=$1", [restrictedId]);
    const expired = availabilitySchema.parse((await request(app).get(`/v1/listings/${restrictedId}/availability`)).body);
    assert.deepEqual(expired.blocked, [{ startDate: date(0), endDate: date(365) }]);
    for (const [from, until, expected] of [
      [date(400), date(410), [{ startDate: date(0), endDate: date(365) }]],
      [date(365), date(365), [{ startDate: date(0), endDate: date(364) }]],
      [date(0), date(0), [{ startDate: date(1), endDate: date(365) }]],
      [null, null, []],
    ] as const) {
      await pool.query("UPDATE listings SET available_from=$2,available_until=$3 WHERE id=$1", [restrictedId, from, until]);
      const availability = availabilitySchema.parse((await request(app).get(`/v1/listings/${restrictedId}/availability`)).body);
      assert.deepEqual(availability.blocked, expected);
    }
    await pool.query("UPDATE listings SET available_from=$2,available_until=$3 WHERE id=$1", [restrictedId, date(10), date(80)]);
  });
  test("outside-window booking rejects before any wallet/reservation/notification/expiry/provider work; inclusive inside booking succeeds", async () => {
    await bookingTransaction(pool, (client) => postWalletEntry(client, { userId: SEED_USERS[1]!.id, amountOre: 100000, operationKey: `window-fixture:${randomUUID()}`, kind: "fixture" }));
    const snapshot = async () => (await pool.query(`SELECT
      (SELECT count(*) FROM demo_bookings) AS bookings,(SELECT count(*) FROM demo_notifications) AS notifications,
      (SELECT count(*) FROM demo_wallet_entries) AS entries,(SELECT count(*) FROM swish_transactions) AS swish,
      (SELECT balance_ore FROM demo_wallets WHERE user_id=$1) AS balance`, [SEED_USERS[1]!.id])).rows[0];
    const before = await snapshot(); const calls = { creates, gets, expiryCalls, reconcileCalls };
    for (const [start, end] of [[9, 10], [80, 81], [1, 1], [90, 90]]) {
      for (const extra of [{}, { useBalance: true, expectedWalletAppliedOre: (end! - start! + 1) * 10000 }]) {
        const response = await book(start!, end!, extra); assert.equal(response.status, 409, JSON.stringify(response.body)); assert.equal(response.body.error.code, "dates_unavailable");
      }
    }
    assert.deepEqual(await snapshot(), before); assert.deepEqual({ creates, gets, expiryCalls, reconcileCalls }, calls);
    for (const day of [10, 80]) {
      const response = await book(day, day, { useBalance: true, expectedWalletAppliedOre: 10000 });
      assert.equal(response.status, 200, JSON.stringify(response.body)); assert.equal(response.body.status, "pending_approval");
      assert.equal(response.body.paymentStatus, "paid"); assert.equal(response.body.swishAmountOre, 0);
      const approval = await request(app).post(`/v1/bookings/${response.body.id}/approve`).set("Cookie", owner).send({});
      assert.equal(approval.status, 200, JSON.stringify(approval.body)); assert.equal(approval.body.status, "confirmed");
    }
    assert.equal(creates, 0); assert.equal(gets, 0);
  });
  test("public blocked ranges combine real confirmed bookings with inclusive owner complement", async () => {
    const response = await request(app).get(`/v1/listings/${restrictedId}/availability`); assert.equal(response.status, 200);
    const availability = availabilitySchema.parse(response.body);
    assert.equal(availability.availableFrom, date(10)); assert.equal(availability.availableUntil, date(80));
    assert.deepEqual(availability.blocked, [
      { startDate: date(0), endDate: date(9) }, { startDate: date(10), endDate: date(10) },
      { startDate: date(80), endDate: date(80) }, { startDate: date(81), endDate: date(365) },
    ]);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_bookings WHERE listing_id=$1", [restrictedId])).rows[0].n, 2);
  });
});
