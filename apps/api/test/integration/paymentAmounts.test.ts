import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import request from "supertest";
import { BOOKING_MAX_TOTAL_SEK, SWISH_MAX_AMOUNT_ORE, SWISH_PROVIDER_MAX_AMOUNT_ORE, bookingSchema, swishCreateSchema, walletPayoutCreateSchema, type SwishCreate } from "@demo/contracts";
import { createApp } from "../../src/app.ts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_LISTINGS, SEED_USERS } from "../../src/db/seed.ts";
import { createPgRepository } from "../../src/pgRepository.ts";
import { hashToken } from "../../src/auth.ts";
import { BookingPayments, bookingTransaction } from "../../src/bookingPayments.ts";
import { postWalletEntry } from "../../src/wallet.ts";
import { createSwishRepository } from "../../src/swishRepository.ts";
import { SwishService } from "../../src/swish.ts";
import { configuration, created, paid } from "../swishFixtures.ts";

const requestId = () => randomUUID();
test("payment bounds are technical storage safety, not the old 1000 SEK demo policy", () => {
  assert.equal(SWISH_PROVIDER_MAX_AMOUNT_ORE, 99999999999999);
  assert.equal(SWISH_MAX_AMOUNT_ORE, 2147483647);
  assert.equal(BOOKING_MAX_TOTAL_SEK, 21474836);
  const payment = (amountOre: number) => ({ requestId: requestId(), kind: "payment", scenario: "success", amountOre });
  for (const amount of [100001, 250000, SWISH_MAX_AMOUNT_ORE]) assert.equal(swishCreateSchema.safeParse(payment(amount)).success, true);
  for (const amount of [0, -1, 1.5, SWISH_MAX_AMOUNT_ORE + 1, SWISH_PROVIDER_MAX_AMOUNT_ORE, Number.MAX_SAFE_INTEGER + 1, Infinity]) assert.equal(swishCreateSchema.safeParse(payment(amount)).success, false);
  assert.equal(walletPayoutCreateSchema.safeParse({ requestId: requestId(), amountOre: 100001 }).success, false, "wallet withdrawal policy is separate and unchanged");
});

const url = process.env.TEST_DATABASE_URL;
describe("larger rental payments (isolated PostgreSQL; fake provider, no network)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_payment_amounts_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool; let pool: pg.Pool; let app: ReturnType<typeof createApp>;
  let creates: SwishCreate[];
  const listingId = SEED_LISTINGS[0]!.id;
  const renterId = SEED_USERS[1]!.id;
  const cookie = `demo_session=${"2".repeat(64)}`;
  const date = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const input = (extra: object = {}) => ({ listingId, requestId: requestId(), startDate: date(2), endDate: date(2), ...extra });
  const post = (body = input()) => request(app).post("/v1/bookings").set("Cookie", cookie).send(body);
  const settle = async (id: string) => {
    await pool.query("UPDATE demo_bookings SET next_reconcile_at=now()-interval '1 minute' WHERE id=$1", [id]);
    await pool.query("UPDATE swish_transactions SET last_refresh_at=NULL,created_at=now()-interval '20 seconds'");
    const response = await request(app).get(`/v1/bookings/${id}`).set("Cookie", cookie);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const booking = bookingSchema.parse(response.body);
    assert.equal(booking.paymentStatus, "paid"); assert.equal(booking.status, "pending_approval");
    return booking;
  };
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); await seed(pool);
    await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken("2".repeat(64)), renterId]);
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  beforeEach(async () => {
    await pool.query("TRUNCATE demo_booking_bankid_orders,demo_booking_commissions,demo_wallet_entries,demo_wallet_payouts,demo_wallets,demo_notifications,demo_bookings,swish_transactions");
    await pool.query("UPDATE listings SET daily_price_sek=1500 WHERE id=$1", [listingId]);
    creates = [];
    const config = { ...configuration, public: { ...configuration.public, maxAmountOre: SWISH_MAX_AMOUNT_ORE } };
    const swish = new SwishService(config, createSwishRepository(pool), {
      create: async (body) => { creates.push(body); return created; }, get: async () => paid,
    });
    app = createApp({ repository: createPgRepository(pool), swish, marketplace: { pool, payments: new BookingPayments(pool, swish) } });
  });

  test("a 1500 SEK booking sends, persists and settles the full provider payment", async () => {
    const response = await post(input({ expectedTotalOre: 150000 }));
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.totalPriceSek, 1500); assert.equal(response.body.swishAmountOre, 150000);
    assert.deepEqual(creates.map(x => x.amountOre), [150000]);
    assert.equal((await settle(response.body.id)).payment?.amountOre, 150000);
    const persisted = (await pool.query("SELECT amount_ore FROM swish_transactions")).rows;
    assert.deepEqual(persisted, [{ amount_ore: 150000 }]);
  });

  test("mixed funding above 1000 SEK preserves the wallet contribution and sends a >1000 remainder", async () => {
    await bookingTransaction(pool, tx => postWalletEntry(tx, { userId: renterId, amountOre: 25000, operationKey: `fixture:${requestId()}`, kind: "fixture" }));
    const response = await post(input({ useBalance: true, expectedWalletAppliedOre: 25000, expectedTotalOre: 150000 }));
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.walletAppliedOre, 25000); assert.equal(response.body.swishAmountOre, 125000);
    assert.deepEqual(creates.map(x => x.amountOre), [125000]);
    assert.equal((await settle(response.body.id)).fundingSource, "mixed");
    assert.equal(Number((await pool.query("SELECT balance_ore FROM demo_wallets WHERE user_id=$1", [renterId])).rows[0].balance_ore), 0);
  });

  test("replacement accepts a 3000 SEK new request and refunds the original 1500 SEK snapshot", async () => {
    const first = await post(); assert.equal(first.status, 200, JSON.stringify(first.body));
    const original = await settle(first.body.id);
    const response = await request(app).post(`/v1/bookings/${original.id}/replace`).set("Cookie", cookie).set("X-Demo-Expected-User", renterId)
      .send({ request: input({ endDate: date(3), expectedTotalOre: 300000 }), expectedTotalOre: 300000 });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.replacesBookingId, original.id); assert.equal(response.body.totalOre, 300000);
    assert.deepEqual(creates.map(x => x.amountOre), [150000, 300000]);
    assert.equal((await settle(response.body.id)).payment?.amountOre, 300000);
    const old = (await pool.query("SELECT status,original_refund_ore,total_price_sek FROM demo_bookings WHERE id=$1", [original.id])).rows[0];
    assert.deepEqual(old, { status: "cancelled", original_refund_ore: 150000, total_price_sek: 1500 });
  });

  test("storage overflow is rejected before reservations, provider work or replacement refunds", async () => {
    const first = await post(); assert.equal(first.status, 200, JSON.stringify(first.body));
    const original = await settle(first.body.id);
    await pool.query("UPDATE listings SET daily_price_sek=1000000 WHERE id=$1", [listingId]);
    const unsafe = input({ endDate: date(23), expectedTotalOre: 2200000000 });
    const response = await post(unsafe);
    assert.equal(response.status, 400); assert.equal(response.body.error.code, "amount_not_supported");
    const replacement = await request(app).post(`/v1/bookings/${original.id}/replace`).set("Cookie", cookie).set("X-Demo-Expected-User", renterId)
      .send({ request: unsafe, expectedTotalOre: 2200000000 });
    assert.equal(replacement.status, 400); assert.equal(replacement.body.error.code, "amount_not_supported");
    assert.equal(creates.length, 1);
    assert.deepEqual((await pool.query("SELECT status,original_refund_ore FROM demo_bookings")).rows, [{ status: "pending_approval", original_refund_ore: 0 }]);
    assert.equal(Number((await pool.query("SELECT count(*) n FROM demo_wallet_entries")).rows[0].n), 0);
  });

  test("migration keeps positive checks and integer storage bounds while accepting larger persisted amounts", async () => {
    assert.deepEqual(await runMigrations(pool), [], "additive migration is idempotent");
    const repo = createSwishRepository(pool);
    const payment = (amountOre: number): SwishCreate => ({ requestId: requestId(), kind: "payment", scenario: "success", amountOre });
    const historical = await repo.reserve(payment(100000));
    // Recreate the prior checks in this private schema, then apply the additive migration over existing data.
    await pool.query(`ALTER TABLE swish_transactions DROP CONSTRAINT swish_transactions_amount_ore_check;
      ALTER TABLE swish_transactions ADD CONSTRAINT swish_transactions_amount_ore_check CHECK (amount_ore BETWEEN 1 AND 100000);
      ALTER TABLE demo_bookings DROP CONSTRAINT demo_bookings_swish_amount_ore_check;
      ALTER TABLE demo_bookings ADD CONSTRAINT demo_bookings_swish_amount_ore_check CHECK (swish_amount_ore BETWEEN 0 AND 100000);
      ALTER TABLE demo_bookings DROP CONSTRAINT demo_bookings_amount_storage_check`);
    await pool.query(await readFile(new URL("../../migrations/0029_remove_demo_payment_limit.sql", import.meta.url), "utf8"));
    assert.deepEqual(await repo.get(historical.transaction.id), historical.transaction, "historical payment is unchanged");
    const maximum = await repo.reserve(payment(SWISH_MAX_AMOUNT_ORE));
    assert.equal(maximum.transaction.amountOre, SWISH_MAX_AMOUNT_ORE);
    for (const value of [0, -1, SWISH_MAX_AMOUNT_ORE + 1]) await assert.rejects(repo.reserve(payment(value)));
    // A pending QR holds the full amount without submitting it. This exercises the booking DB check at its largest whole-SEK value.
    await pool.query("UPDATE listings SET daily_price_sek=976128 WHERE id=$1", [listingId]);
    const valid = await request(app).post("/v1/bookings").set("Cookie", cookie).set("X-Demo-Expected-User", renterId)
      .send(input({ endDate: date(23), paymentFlow: "qr", expectedTotalOre: 2147481600 }));
    assert.equal(valid.status, 200, JSON.stringify(valid.body));
    assert.equal(valid.body.swishAmountOre, 2147481600); assert.equal(creates.length, 0);
    await assert.rejects(pool.query("UPDATE demo_bookings SET swish_amount_ore=-1 WHERE id=$1", [valid.body.id]));
  });
});
