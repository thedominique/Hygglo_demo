import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import pg from "pg";
import request from "supertest";
import { bookingSchema, notificationsResponseSchema, type Booking, type SwishCreate } from "@demo/contracts";
import { createApp } from "../../src/app.ts";
import { createPool } from "../../src/db/pool.ts";
import { MIGRATIONS_DIR, runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_LISTINGS, SEED_USERS, SEED_BOOKED_DAYS, BOOKED_DAYS_BATCH } from "../../src/db/seed.ts";
import { createPgRepository } from "../../src/pgRepository.ts";
import { hashToken } from "../../src/auth.ts";
import { BookingPayments, bookingTransaction, creditBookingOwner } from "../../src/bookingPayments.ts";
import { postWalletEntry } from "../../src/wallet.ts";
import { createSwishRepository } from "../../src/swishRepository.ts";
import { SwishService, callbackToken } from "../../src/swish.ts";
import { unknownResult, type ProviderResult, type SwishProvider } from "../../src/swishProvider.ts";
import { configuration, created, paid, settings } from "../swishFixtures.ts";

const url = process.env.TEST_DATABASE_URL;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

describe("funded rental requests, approval and wallet accounting (isolated PostgreSQL, fake MSS only)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_booking_funds_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool; let pool: pg.Pool; let app: ReturnType<typeof createApp>;
  let swish: SwishService; let payments: BookingPayments;
  let creates: SwishCreate[]; let gets: number; let createResult: ProviderResult; let getResult: ProviderResult;
  let provider: SwishProvider;
  const listingId = SEED_LISTINGS[0]!.id;
  const cookies = [0, 1, 2].map((n) => `demo_session=${String(n + 1).repeat(64)}`);
  const owner = cookies[0]!; const renter = cookies[1]!; const other = cookies[2]!;
  const date = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  let seedDay = date;
  const input = <T extends object = object>(extra: T = {} as T) => ({ listingId, startDate: date(2), endDate: date(2), requestId: randomUUID(), ...extra });
  const makeApp = (service = payments) => createApp({ repository: createPgRepository(pool), swish, marketplace: { pool, payments: service }, logError: (e) => { console.error(e); } });
  const post = (body: object = input(), cookie = renter, instance = app) => request(instance).post("/v1/bookings").set("Cookie", cookie).send(body);
  const act = (id: string, action: string, cookie = owner) => request(app).post(`/v1/bookings/${id}/${action}`).set("Cookie", cookie).send({});
  const balance = async (index: number) => Number((await pool.query("SELECT balance_ore FROM demo_wallets WHERE user_id=$1", [SEED_USERS[index]!.id])).rows[0]?.balance_ore ?? 0);
  const credit = async (amountOre: number, index = 1) => bookingTransaction(pool, (tx) => postWalletEntry(tx, { userId: SEED_USERS[index]!.id, amountOre, operationKey: `fixture:${randomUUID()}`, kind: "fixture" }));
  const waitBlocked = async (blockerPid: number) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const result = await pool.query("SELECT pid,query FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))", [blockerPid]);
      if (result.rows[0]) return result.rows[0] as { pid: number; query: string };
    }
    assert.fail(`Did not reach lock barrier for backend ${blockerPid}`);
  };
  // Historical funded snapshots are inserted explicitly, without changing any
  // immutable policy fields. Wallet-funded fixtures still journal their reserve.
  const legacyFunded = async (renterIndex: number, walletOre: number, options: { listingId?: string; id?: string } = {}) => {
    const id = options.id ?? randomUUID();
    await bookingTransaction(pool, async (tx) => {
      await tx.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
        status,payment_status,payment_environment,use_balance,wallet_applied_ore,swish_amount_ore,payment_request_id,hold_expires_at,pricing_policy,owner_service_fee_ore)
        VALUES($1,$2,$3,$4,$5,$6,$6,1,150,150,'pending_approval','paid','mss',$7,$8,$9,$10,now()+interval '24 hours','owner20-v1',3000)`,
      [id, randomUUID(), options.listingId ?? listingId, SEED_USERS[renterIndex]!.id, SEED_USERS[0]!.id, date(2), walletOre > 0,
        walletOre, 15000 - walletOre, walletOre < 15000 ? randomUUID() : null]);
      if (walletOre) await postWalletEntry(tx, { userId: SEED_USERS[renterIndex]!.id, amountOre: -walletOre,
        operationKey: `booking:${id}:reserve`, kind: "booking_reserve", bookingId: id });
    });
    return id;
  };
  const advance = async (id: string, cookie = renter) => {
    await pool.query("UPDATE demo_bookings SET next_reconcile_at=now()-interval '1 minute' WHERE id=$1", [id]);
    await pool.query("UPDATE swish_transactions SET last_refresh_at=NULL,created_at=now()-interval '20 seconds'");
    const response = await request(app).get(`/v1/bookings/${id}`).set("Cookie", cookie);
    assert.equal(response.status, 200, JSON.stringify(response.body)); return bookingSchema.parse(response.body);
  };
  const funded = async (body = input(), cookie = renter): Promise<Booking> => {
    const response = await post(body, cookie); assert.equal(response.status, 200, JSON.stringify(response.body));
    const booking = bookingSchema.parse(response.body);
    return booking.status === "pending_payment" ? advance(booking.id, cookie) : booking;
  };
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); await seed(pool);
    for (let i = 0; i < 3; i++) await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(String(i + 1).repeat(64)), SEED_USERS[i]!.id]);
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  beforeEach(async () => {
    // Only tables in this suite's random schema; journal DELETE immutability stays intact.
    await pool.query("TRUNCATE demo_booking_bankid_orders,demo_booking_commissions,demo_wallet_entries,demo_wallet_payouts,demo_wallets,demo_notifications,demo_bookings,swish_transactions");
    await pool.query("UPDATE listings SET daily_price_sek=150 WHERE id=$1", [listingId]);
    creates = []; gets = 0; createResult = created; getResult = paid;
    const firstReads = new Set<string>();
    provider = {
      create: async (body) => {
        creates.push(body);
        const reserved = (await pool.query("SELECT status,payment_started_at,payment_scenario FROM demo_bookings WHERE payment_request_id=$1", [body.requestId])).rows[0];
        assert.equal(reserved.status, "pending_payment"); assert.ok(reserved.payment_started_at);
        assert.equal(reserved.payment_scenario, body.scenario);
        // This obtains a listing lock on another connection: no transaction is held across network IO.
        await pool.query("SELECT id FROM listings WHERE id=$1 FOR UPDATE", [listingId]);
        return createResult;
      },
      // Most accounting tests deliberately exercise a pending first verification,
      // then control settlement with advance(). Fast-provider latency has its own QR test.
      get: async (_kind, upstreamId) => {
        gets++;
        if (!firstReads.has(upstreamId)) {
          firstReads.add(upstreamId);
          if (getResult === paid) return created;
        }
        return getResult;
      },
    };
    swish = new SwishService(configuration, createSwishRepository(pool), provider);
    payments = new BookingPayments(pool, swish); app = makeApp();
  });

  const fundingSnapshot = async () => Promise.all([
    "demo_bookings", "demo_wallets", "demo_wallet_entries", "demo_booking_commissions", "demo_notifications", "swish_transactions",
  ].map(async (table) => (await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows));

  for (const walletOre of [0, 10000, 15000]) for (const price of [100, 200])
    test(`normal quote rejects reviewed 150 SEK after current price becomes ${price} with wallet ${walletOre} before any funding effect`, async () => {
      if (walletOre) await credit(walletOre);
      const body = input({ expectedTotalOre: 15000, useBalance: walletOre > 0, expectedWalletAppliedOre: walletOre });
      await pool.query("UPDATE listings SET daily_price_sek=$2 WHERE id=$1", [listingId, price]);
      const before = await fundingSnapshot();
      const response = await post(body).set("X-Demo-Expected-User", SEED_USERS[1]!.id);
      assert.equal(response.status, 409, JSON.stringify(response.body)); assert.equal(response.body.error.code, "price_quote_changed");
      assert.deepEqual(await fundingSnapshot(), before); assert.equal(creates.length, 0); assert.equal(gets, 0);
    });

  for (const walletOre of [0, 10000]) test(`normal quote rechecks price after listing lock wait with wallet ${walletOre}`, async () => {
    if (walletOre) await credit(walletOre);
    const body = input({ expectedTotalOre: 15000, useBalance: walletOre > 0, expectedWalletAppliedOre: walletOre });
    const before = await fundingSnapshot();
    const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
    try {
      await gate.query("BEGIN"); await gate.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [listingId]);
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      pending = post(body).then((response) => response);
      const blocked = await waitBlocked(pid); assert.match(blocked.query, /listings/);
      await gate.query("UPDATE listings SET daily_price_sek=200 WHERE id=$1", [listingId]); await gate.query("COMMIT");
      const response = await pending;
      assert.equal(response.status, 409, JSON.stringify(response.body)); assert.equal(response.body.error.code, "price_quote_changed");
      assert.deepEqual(await fundingSnapshot(), before); assert.equal(creates.length, 0); assert.equal(gets, 0);
    } finally { await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]); }
  });

  for (const originallyQuoted of [false, true]) test(`normal quote replay uses immutable accepted total, not repriced listing (original ${originallyQuoted ? "quoted" : "old client"})`, async () => {
    await credit(10000);
    const body = input({ useBalance: true, expectedWalletAppliedOre: 10000 });
    const first = await post(originallyQuoted ? { ...body, expectedTotalOre: 15000 } : body);
    assert.equal(first.status, 200, JSON.stringify(first.body)); assert.equal(first.body.totalOre, 15000);
    assert.equal(first.body.walletAppliedOre, 10000); assert.equal(first.body.swishAmountOre, 5000);
    await pool.query("UPDATE listings SET daily_price_sek=200 WHERE id=$1", [listingId]);
    const retry = await post({ ...body, expectedTotalOre: 15000 });
    assert.equal(retry.status, 200, JSON.stringify(retry.body)); assert.equal(retry.body.id, first.body.id); assert.equal(retry.body.totalOre, 15000);
    const before = await fundingSnapshot(); const calls = [creates.length, gets];
    const conflict = await post({ ...body, expectedTotalOre: 20000 });
    assert.equal(conflict.status, 409); assert.equal(conflict.body.error.code, "idempotency_conflict");
    assert.deepEqual(await fundingSnapshot(), before); assert.deepEqual([creates.length, gets], calls);
    assert.equal((await post(body)).body.id, first.body.id); assert.equal(creates.length, 1); assert.equal(await balance(1), 0);
  });

  test("normal quote remains optional for an older client using the current server price", async () => {
    await pool.query("UPDATE listings SET daily_price_sek=200 WHERE id=$1", [listingId]);
    const response = await post(input());
    assert.equal(response.status, 200, JSON.stringify(response.body)); assert.equal(response.body.totalOre, 20000);
    assert.equal(response.body.walletAppliedOre, 0); assert.equal(response.body.swishAmountOre, 20000);
    assert.equal(creates.length, 1); assert.equal(creates[0]!.amountOre, 20000);
  });

  for (const action of ["approve", "decline", "cancel", "complete"] as const) {
    test(`booking ${action} rejects mismatched expected account before expiry or financial effects`, async () => {
      await credit(10000);
      const booking = await funded(input({ useBalance: true, expectedWalletAppliedOre: 10000 }));
      if (action === "complete") assert.equal((await act(booking.id, "approve")).status, 200);
      else await pool.query("UPDATE demo_bookings SET hold_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [booking.id]);
      const before = await fundingSnapshot(); const calls = [creates.length, gets];
      const response = await act(booking.id, action, action === "cancel" ? renter : owner).set("X-Demo-Expected-User", SEED_USERS[2]!.id);
      assert.equal(response.status, 409, JSON.stringify(response.body)); assert.equal(response.body.error.code, "account_changed");
      assert.deepEqual(await fundingSnapshot(), before); assert.deepEqual([creates.length, gets], calls);
    });

    test(`booking ${action} accepts correct expected account and an idempotent replay`, async () => {
      await credit(15000);
      const booking = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
      if (action === "complete") assert.equal((await act(booking.id, "approve")).status, 200);
      const cookie = action === "cancel" ? renter : owner;
      const expected = SEED_USERS[action === "cancel" ? 1 : 0]!.id;
      const first = await act(booking.id, action, cookie).set("X-Demo-Expected-User", expected.toUpperCase());
      assert.equal(first.status, 200, JSON.stringify(first.body));
      const before = await fundingSnapshot();
      const retry = await act(booking.id, action, cookie).set("X-Demo-Expected-User", expected);
      assert.equal(retry.status, 200, JSON.stringify(retry.body)); assert.equal(retry.body.id, first.body.id);
      assert.deepEqual(await fundingSnapshot(), before); assert.equal(creates.length, 0); assert.equal(gets, 0);
    });

    for (const pinned of [false, true]) for (const mutation of ["changed", "expired"] as const)
      test(`booking ${action} ${pinned ? "with" : "without"} expected account rejects ${mutation} session after listing lock wait`, async () => {
        await credit(15000);
        const booking = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
        if (action === "complete") assert.equal((await act(booking.id, "approve")).status, 200);
        const before = await fundingSnapshot(); const calls = [creates.length, gets];
        const userIndex = action === "cancel" ? 1 : 0; const cookie = cookies[userIndex]!;
        const tokenHash = hashToken(String(userIndex + 1).repeat(64));
        const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
        try {
          await gate.query("BEGIN"); await gate.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [listingId]);
          const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
          const call = act(booking.id, action, cookie);
          pending = (pinned ? call.set("X-Demo-Expected-User", SEED_USERS[userIndex]!.id) : call).then((response) => response);
          const blocked = await waitBlocked(pid); assert.match(blocked.query, /listings/);
          if (mutation === "changed") await pool.query("UPDATE demo_sessions SET user_id=$2 WHERE token_hash=$1", [tokenHash, SEED_USERS[2]!.id]);
          else await pool.query("UPDATE demo_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE token_hash=$1", [tokenHash]);
          await gate.query("COMMIT");
          const response = await pending;
          assert.equal(response.status, mutation === "changed" ? 409 : 401, JSON.stringify(response.body));
          assert.equal(response.body.error.code, mutation === "changed" ? "account_changed" : "unauthorized");
          assert.deepEqual(await fundingSnapshot(), before); assert.deepEqual([creates.length, gets], calls);
        } finally {
          await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]);
          await pool.query(`UPDATE demo_sessions SET user_id=$2,expires_at=now()+interval '1 day' WHERE token_hash=$1`, [tokenHash, SEED_USERS[userIndex]!.id]);
        }
      });
  }

  test("normal create rejects mismatched or invalid expected account before any funding effect", async () => {
    await credit(10000);
    const before = await fundingSnapshot();
    for (const [expected, status, code] of [
      [SEED_USERS[2]!.id, 409, "account_changed"], ["not-a-uuid", 400, "invalid_request"], ["", 400, "invalid_request"],
    ] as const) {
      const response = await post(input({ useBalance: true, expectedWalletAppliedOre: 10000 })).set("X-Demo-Expected-User", expected);
      assert.equal(response.status, status, JSON.stringify(response.body)); assert.equal(response.body.error.code, code);
      assert.deepEqual(await fundingSnapshot(), before); assert.equal(creates.length, 0); assert.equal(gets, 0);
    }
  });

  for (const pinned of [false, true]) test(`normal create ${pinned ? "with correct expected account" : "without expected account (old client)"} accepts an identical replay once`, async () => {
    await credit(10000);
    const body = input({ useBalance: true, expectedWalletAppliedOre: 10000 });
    const send = () => {
      const call = post(body);
      return pinned ? call.set("X-Demo-Expected-User", SEED_USERS[1]!.id.toUpperCase()) : call;
    };
    const first = await send(); assert.equal(first.status, 200, JSON.stringify(first.body));
    const retry = await send(); assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.id, first.body.id); assert.equal(retry.body.renter.id, SEED_USERS[1]!.id);
    assert.equal(first.body.walletAppliedOre, 10000); assert.equal(first.body.swishAmountOre, 5000);
    assert.equal(await balance(1), 0); assert.equal(creates.length, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings")).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE kind='booking_reserve'")).rows[0].n, 1);
    const changed = post({ ...body, note: "different terms" });
    const conflict = await (pinned ? changed.set("X-Demo-Expected-User", SEED_USERS[1]!.id) : changed);
    assert.equal(conflict.status, 409); assert.equal(conflict.body.error.code, "idempotency_conflict");
  });

  for (const pinned of [false, true]) for (const mutation of ["changed", "expired", "deleted"] as const)
    test(`normal create ${pinned ? "with" : "without"} expected account rejects ${mutation} session after listing lock wait without funding effects`, async () => {
      await credit(10000);
      const before = await fundingSnapshot();
      const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
      try {
        await gate.query("BEGIN"); await gate.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [listingId]);
        const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
        const call = post(input({ useBalance: true, expectedWalletAppliedOre: 10000 }));
        pending = (pinned ? call.set("X-Demo-Expected-User", SEED_USERS[1]!.id) : call).then((response) => response);
        const blocked = await waitBlocked(pid); assert.match(blocked.query, /listings/);
        const tokenHash = hashToken("2".repeat(64));
        if (mutation === "changed") await pool.query("UPDATE demo_sessions SET user_id=$2 WHERE token_hash=$1", [tokenHash, SEED_USERS[2]!.id]);
        else if (mutation === "expired") await pool.query("UPDATE demo_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE token_hash=$1", [tokenHash]);
        else await pool.query("DELETE FROM demo_sessions WHERE token_hash=$1", [tokenHash]);
        await gate.query("COMMIT");
        const response = await pending;
        assert.equal(response.status, mutation === "changed" ? 409 : 401, JSON.stringify(response.body));
        assert.equal(response.body.error.code, mutation === "changed" ? "account_changed" : "unauthorized");
        assert.deepEqual(await fundingSnapshot(), before); assert.equal(creates.length, 0); assert.equal(gets, 0);
      } finally {
        await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]);
        await pool.query(`INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')
          ON CONFLICT(token_hash) DO UPDATE SET user_id=EXCLUDED.user_id,expires_at=EXCLUDED.expires_at`, [hashToken("2".repeat(64)), SEED_USERS[1]!.id]);
      }
    });

  const replace = (id: string, body: object, cookie = renter, instance = app, expected: string = SEED_USERS[1]!.id) => request(instance)
    .post(`/v1/bookings/${id}/replace`).set("Cookie", cookie).set("X-Demo-Expected-User", expected).send(body);
  const replacementInput = (extra: object = {}, expectedTotalOre = 15000) => ({ request: input(extra), expectedTotalOre });

  for (const walletOre of [0, 10000, 15000]) for (const refundPreference of ["original", "wallet"] as const)
    test(`replacement respects immutable ${refundPreference} refund policy with original wallet ${walletOre}`, async () => {
      if (walletOre) await credit(walletOre);
      const originalBody = input({ useBalance: walletOre > 0, expectedWalletAppliedOre: walletOre, refundPreference, note: "original terms" });
      const old = await funded(originalBody);
      const projected = refundPreference === "wallet" ? 15000 : walletOre;
      const body = replacementInput({ useBalance: true, expectedWalletAppliedOre: projected, note: "  changed terms  ", startDate: date(4), endDate: date(4), refundPreference: "wallet" });
      const first = await replace(old.id, body); assert.equal(first.status, 200, JSON.stringify(first.body));
      const child = bookingSchema.parse(first.body); assert.notEqual(child.id, old.id); assert.equal(child.replacesBookingId, old.id);
      assert.equal(child.note, "changed terms"); assert.equal(child.walletAppliedOre, projected); assert.equal(await balance(1), 0);
      const saved = (await request(app).get(`/v1/bookings/${old.id}`).set("Cookie", renter)).body;
      assert.equal(saved.status, "cancelled"); assert.equal(saved.replacementBookingId, child.id);
      for (const key of ["startDate", "endDate", "note", "dailyPriceSek", "totalOre", "walletAppliedOre", "swishAmountOre", "refundPreference", "financialPolicyVersion"])
        assert.deepEqual(saved[key], old[key as keyof Booking]);
      assert.equal(saved.walletReturnedOre, projected); assert.equal(saved.originalRefundOre, refundPreference === "original" ? 15000 - walletOre : 0);
      assert.equal((await post(originalBody)).body.id, old.id); assert.equal((await post(originalBody)).body.status, "cancelled");
      assert.equal((await replace(old.id, body)).body.id, child.id);
      assert.equal((await post(body.request)).body.error.code, "idempotency_conflict");
      assert.equal((await act(old.id, "approve")).body.error.code, "request_replaced");
      assert.equal((await replace(old.id, { ...body, request: { ...body.request, note: "divergent" } })).body.error.code, "idempotency_conflict");
      await assert.rejects(pool.query("UPDATE demo_bookings SET replaces_booking_id=NULL WHERE id=$1", [child.id]), /immutable/);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE booking_id=$1 AND kind='booking_refund'", [old.id])).rows[0].n, projected ? 1 : 0);
    });

  for (const price of [100, 150, 200]) test(`replacement fully reprices new request at current daily ${price}, not a difference charge`, async () => {
    await credit(30000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
    await pool.query("UPDATE listings SET daily_price_sek=$2 WHERE id=$1", [listingId, price]);
    const body = replacementInput({ useBalance: true, expectedWalletAppliedOre: price * 100 }, price * 100);
    const response = await replace(old.id, body); assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.totalOre, price * 100); assert.equal(response.body.status, "pending_approval");
    assert.equal(await balance(1), 30000 - price * 100); assert.equal(creates.length, 0);
  });

  test("replacement quote, calendar, availability, overlap and provider preconditions preserve original and wallet", async () => {
    await credit(15000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
    const body = replacementInput({ useBalance: true, expectedWalletAppliedOre: 15000 });
    const unchanged = async () => {
      assert.equal((await pool.query("SELECT status FROM demo_bookings WHERE id=$1", [old.id])).rows[0].status, "pending_approval");
      assert.equal(await balance(1), 0); assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings")).rows[0].n, 1);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE kind='booking_refund'")).rows[0].n, 0);
    };
    for (const [candidate, code] of [
      [{ ...body, expectedTotalOre: 10000 }, "price_quote_changed"],
      [replacementInput({ useBalance: true, expectedWalletAppliedOre: 10000 }), "wallet_quote_changed"],
      [replacementInput({ startDate: date(-1), endDate: date(-1) }), "invalid_dates"],
      [replacementInput({ listingId: SEED_LISTINGS[1]!.id }), "invalid_request"],
      [replacementInput({ useBalance: true, expectedWalletAppliedOre: 15000, paymentScenario: "error" }), "payment_scenario_requires_swish"],
      [replacementInput({ endDate: date(32) }, 465000), "invalid_dates"],
    ] as const) { assert.equal((await replace(old.id, candidate)).body.error.code, code); await unchanged(); }
    assert.equal((await replace(old.id, replacementInput(), renter, makeApp(new BookingPayments(pool)))).body.error.code, "swish_unavailable"); await unchanged();
    await pool.query("UPDATE listings SET available_from=$2,available_until=$3 WHERE id=$1", [listingId, date(4), date(6)]);
    try { assert.equal((await replace(old.id, body)).body.error.code, "dates_unavailable"); await unchanged(); }
    finally { await pool.query("UPDATE listings SET available_from=NULL,available_until=NULL WHERE id=$1", [listingId]); }
    await pool.query("UPDATE listings SET removed_at=now() WHERE id=$1", [listingId]);
    try { assert.equal((await replace(old.id, body)).status, 404); await unchanged(); }
    finally { await pool.query("UPDATE listings SET removed_at=NULL WHERE id=$1", [listingId]); }
    const competitor = await funded(input(), other); await act(competitor.id, "approve");
    // Approval auto-declined the original, so use a separate pending nonoverlapping original.
    const next = await funded(input({ startDate: date(6), endDate: date(6), useBalance: true, expectedWalletAppliedOre: 15000 }));
    assert.equal((await replace(next.id, body)).body.error.code, "dates_unavailable");
    assert.equal((await pool.query("SELECT status FROM demo_bookings WHERE id=$1", [next.id])).rows[0].status, "pending_approval");
  });

  test("replacement validates account pin, ownership, strict body and session revalidation after lock wait", async () => {
    const old = await funded(); const body = replacementInput();
    assert.equal((await request(app).post(`/v1/bookings/${old.id}/replace`).send(body)).status, 401);
    assert.equal((await request(app).post(`/v1/bookings/${old.id}/replace`).set("Cookie", renter).send(body)).status, 400);
    assert.equal((await replace(old.id, body, renter, app, SEED_USERS[2]!.id)).body.error.code, "account_changed");
    assert.equal((await replace(old.id, body, owner, app, SEED_USERS[0]!.id)).status, 403);
    assert.equal((await replace(old.id, body, other, app, SEED_USERS[2]!.id)).status, 403);
    assert.equal((await replace(old.id, { ...body, status: "confirmed" })).status, 400);
    assert.equal((await request(app).post(`/v1/bookings/${old.id}/cancel`).set("Cookie", renter).set("X-Demo-Expected-User", SEED_USERS[2]!.id).send({})).body.error.code, "account_changed");
    const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
    try {
      await gate.query("BEGIN"); await gate.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [listingId]);
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      pending = replace(old.id, body).then((r) => r); await waitBlocked(pid);
      await pool.query("UPDATE demo_sessions SET user_id=$2 WHERE token_hash=$1", [hashToken("2".repeat(64)), SEED_USERS[2]!.id]);
      await gate.query("COMMIT"); assert.equal((await pending).status, 401);
      assert.equal((await pool.query("SELECT status FROM demo_bookings WHERE id=$1", [old.id])).rows[0].status, "pending_approval");
    } finally {
      await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]);
      await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day') ON CONFLICT(token_hash) DO UPDATE SET user_id=EXCLUDED.user_id", [hashToken("2".repeat(64)), SEED_USERS[1]!.id]);
    }
  });

  test("identical lost-response replay survives child cancellation, expired old deadline and removed/repriced listing", async () => {
    await credit(15000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
    const body = replacementInput({ useBalance: true, expectedWalletAppliedOre: 15000 });
    const first = await replace(old.id, body); assert.equal(first.status, 200);
    await act(first.body.id, "cancel", renter);
    await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 day' WHERE id=$1", [old.id]);
    await pool.query("UPDATE listings SET removed_at=now(),daily_price_sek=200 WHERE id=$1", [listingId]);
    try {
      const retry = await replace(old.id, body); assert.equal(retry.status, 200, JSON.stringify(retry.body));
      assert.equal(retry.body.id, first.body.id); assert.equal(retry.body.status, "cancelled"); assert.equal(await balance(1), 15000);
      assert.equal((await replace(old.id, { ...body, expectedTotalOre: 20000 })).body.error.code, "idempotency_conflict");
    } finally { await pool.query("UPDATE listings SET removed_at=NULL WHERE id=$1", [listingId]); }
  });

  test("failure inserting child after original refund rolls back cancellation, all refunds and notifications", async () => {
    await credit(10000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 10000 }));
    const before = (await pool.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
    const wallets = (await pool.query("SELECT * FROM demo_wallets ORDER BY user_id")).rows;
    const journal = (await pool.query("SELECT * FROM demo_wallet_entries ORDER BY id")).rows;
    const notices = (await pool.query("SELECT * FROM demo_notifications ORDER BY id")).rows;
    await pool.query(`CREATE FUNCTION test_fail_child() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected child failure'; END; $$;
      CREATE TRIGGER test_fail_child BEFORE INSERT ON demo_bookings FOR EACH ROW WHEN (NEW.replaces_booking_id IS NOT NULL) EXECUTE FUNCTION test_fail_child()`);
    try { assert.equal((await replace(old.id, replacementInput({ useBalance: true, expectedWalletAppliedOre: 10000 }))).status, 500); }
    finally { await pool.query("DROP TRIGGER test_fail_child ON demo_bookings; DROP FUNCTION test_fail_child()"); }
    // Mixed original-source funding sets original_refund_ore before the failed insert;
    // neither that simulation nor the wallet refund may survive the rollback.
    assert.deepEqual((await pool.query("SELECT * FROM demo_bookings ORDER BY id")).rows, before);
    assert.deepEqual((await pool.query("SELECT * FROM demo_wallets ORDER BY user_id")).rows, wallets);
    assert.deepEqual((await pool.query("SELECT * FROM demo_wallet_entries ORDER BY id")).rows, journal);
    assert.deepEqual((await pool.query("SELECT * FROM demo_notifications ORDER BY id")).rows, notices);
  });

  for (const firstAction of ["approve", "replace"] as const) test(`real database lock barrier: ${firstAction} commits before competing owner/replacement operation`, async () => {
    await credit(15000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
    const body = replacementInput({ useBalance: true, expectedWalletAppliedOre: 15000, note: "new terms" });
    const gate = await pool.connect(); let first: Promise<request.Response> | undefined; let second: Promise<request.Response> | undefined;
    try {
      await pool.query(`CREATE FUNCTION test_pause_replacement_race() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(hashtext(TG_TABLE_SCHEMA),26); RETURN NEW; END; $$;
        CREATE TRIGGER test_pause_replacement_race BEFORE UPDATE OF status ON demo_bookings FOR EACH ROW
        WHEN (NEW.status='${firstAction === "approve" ? "confirmed" : "cancelled"}') EXECUTE FUNCTION test_pause_replacement_race()`);
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      await gate.query("SELECT pg_advisory_lock(hashtext(current_schema()),26)");
      first = (firstAction === "approve" ? act(old.id, "approve") : replace(old.id, body)).then((r) => r);
      const paused = await waitBlocked(pid);
      second = (firstAction === "approve" ? replace(old.id, body) : act(old.id, "approve")).then((r) => r);
      const blocked = await waitBlocked(paused.pid); assert.match(blocked.query, /listings/);
      await gate.query("SELECT pg_advisory_unlock(hashtext(current_schema()),26)");
      const [won, lost] = await Promise.all([first, second]); assert.equal(won.status, 200, JSON.stringify(won.body));
      assert.equal(lost.status, 409, JSON.stringify(lost.body)); assert.equal(lost.body.error.code, firstAction === "approve" ? "request_not_editable" : "request_replaced");
      assert.equal((await pool.query("SELECT status FROM demo_bookings WHERE id=$1", [old.id])).rows[0].status, firstAction === "approve" ? "confirmed" : "cancelled");
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings WHERE replaces_booking_id=$1", [old.id])).rows[0].n, firstAction === "approve" ? 0 : 1);
      assert.equal(await balance(1), 0); assert.equal(await balance(0), 0);
    } finally {
      await gate.query("SELECT pg_advisory_unlock(hashtext(current_schema()),26)"); gate.release(); await Promise.allSettled([first, second]);
      await pool.query("DROP TRIGGER IF EXISTS test_pause_replacement_race ON demo_bookings; DROP FUNCTION IF EXISTS test_pause_replacement_race()");
    }
  });

  test("duplicate concurrent replacements serialize to one child and different keys cannot replace the old twice", async () => {
    await credit(15000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
    const body = replacementInput({ useBalance: true, expectedWalletAppliedOre: 15000 });
    const responses = await Promise.all([replace(old.id, body), replace(old.id, body)]);
    assert.ok(responses.every((r) => r.status === 200), JSON.stringify(responses.map((r) => r.body)));
    assert.equal(responses[0]!.body.id, responses[1]!.body.id);
    assert.equal((await replace(old.id, replacementInput())).body.error.code, "request_not_editable");
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings WHERE replaces_booking_id=$1", [old.id])).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE booking_id=$1 AND kind='booking_refund'", [old.id])).rows[0].n, 1);
  });

  for (const outcome of ["unknown", "failure"] as const) test(`replacement external ${outcome} cannot restore old request or double charge/refund`, async () => {
    await credit(10000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 10000 }));
    const body = replacementInput({ useBalance: true, expectedWalletAppliedOre: 10000 });
    if (outcome === "unknown") { createResult = unknownResult(); getResult = unknownResult(); }
    else { createResult = { ...created, status: "ERROR", errorCode: "RF07" }; getResult = createResult; }
    const first = await replace(old.id, body); assert.equal(first.status, 200, JSON.stringify(first.body));
    const child = await advance(first.body.id); assert.equal(child.status, outcome === "unknown" ? "pending_payment" : "payment_failed");
    assert.equal((await replace(old.id, body)).body.id, child.id); assert.equal(creates.length, 2);
    assert.equal((await pool.query("SELECT status FROM demo_bookings WHERE id=$1", [old.id])).rows[0].status, "cancelled");
    assert.equal(await balance(1), outcome === "unknown" ? 0 : 10000);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE booking_id=$1 AND kind='booking_refund'", [old.id])).rows[0].n, 1);
  });

  test("a thrown postcommit reconciliation error returns 500 but identical retry recovers the single durable child", async () => {
    await credit(10000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 10000 }));
    class OneShotFailure extends BookingPayments {
      private failOnce = true;
      override async reconcile(id: string) {
        if (this.failOnce) { this.failOnce = false; throw new Error("injected postcommit reconciliation failure"); }
        await super.reconcile(id);
      }
    }
    const instance = makeApp(new OneShotFailure(pool, swish));
    const body = replacementInput({ useBalance: true, expectedWalletAppliedOre: 10000 });
    assert.equal((await replace(old.id, body, renter, instance)).status, 500);
    const saved = (await pool.query("SELECT id,payment_request_id,status FROM demo_bookings WHERE replaces_booking_id=$1", [old.id])).rows[0];
    assert.ok(saved.id); assert.ok(saved.payment_request_id); assert.equal(saved.status, "pending_payment");
    assert.equal(creates.length, 1); assert.equal(await balance(1), 0);
    const retry = await replace(old.id, body, renter, instance); assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.id, saved.id); assert.equal(retry.body.payment.id, saved.payment_request_id);
    assert.equal((await advance(saved.id)).status, "pending_approval");
    assert.equal((await replace(old.id, body, renter, instance)).body.id, saved.id); assert.equal(creates.length, 2);
    const cancelled = (await pool.query("SELECT status,original_refund_ore,wallet_returned_ore FROM demo_bookings WHERE id=$1", [old.id])).rows[0];
    assert.deepEqual(cancelled, { status: "cancelled", original_refund_ore: 5000, wallet_returned_ore: 10000 });
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings WHERE replaces_booking_id=$1", [old.id])).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE booking_id=$1 AND kind='booking_refund'", [old.id])).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE booking_id=$1 AND kind='booking_reserve'", [saved.id])).rows[0].n, 1);
  });

  test("replacement replay compares every normalized term, and the database enforces immutable unique valid links", async () => {
    await credit(15000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
    const body = replacementInput({ useBalance: true, expectedWalletAppliedOre: 15000, note: "  same  " });
    const first = await replace(old.id, body); assert.equal(first.status, 200);
    const child = first.body as Booking;
    assert.equal((await replace(old.id.toUpperCase(), { ...body, request: { ...body.request, listingId: listingId.toUpperCase(), requestId: body.request.requestId.toUpperCase(), note: "same", paymentScenario: "success", refundPreference: "original" } })).body.id, child.id);
    for (const fields of [{ listingId: SEED_LISTINGS[1]!.id }, { startDate: date(1) }, { endDate: date(3) }, { useBalance: false, expectedWalletAppliedOre: 0 }, { expectedWalletAppliedOre: 10000 }, { paymentScenario: "error" }, { refundPreference: "wallet" }, { note: "different" }]) {
      const response = await replace(old.id, { ...body, request: { ...body.request, ...fields } });
      assert.equal(response.status, 409, JSON.stringify(response.body)); assert.equal(response.body.error.code, "idempotency_conflict");
    }
    const copy = (parentId: string, id = randomUUID()) => pool.query(`INSERT INTO demo_bookings SELECT (jsonb_populate_record(NULL::demo_bookings,
      to_jsonb(b)||jsonb_build_object('id',$2::uuid,'request_id',$3::uuid,'replaces_booking_id',$4::uuid))).* FROM demo_bookings b WHERE id=$1`, [child.id, id, randomUUID(), parentId]);
    await assert.rejects(copy(old.id), { code: "23505" });
    const self = randomUUID(); await assert.rejects(copy(self, self), { code: "23514", constraint: "demo_bookings_replacement_not_self" });
    await assert.rejects(copy(randomUUID()), { code: "23503" });
    await assert.rejects(pool.query("UPDATE demo_bookings SET replaces_booking_id=$2 WHERE id=$1", [old.id, child.id]), /immutable/);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings")).rows[0].n, 2);
  });

  test("wallet lock wait cannot extend an expired original approval deadline", async () => {
    await credit(15000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
    const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
    try {
      await gate.query("BEGIN"); await gate.query("SELECT user_id FROM demo_wallets WHERE user_id=$1 FOR UPDATE", [SEED_USERS[1]!.id]);
      await pool.query("UPDATE demo_bookings SET hold_expires_at=clock_timestamp()+interval '500 milliseconds' WHERE id=$1", [old.id]);
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      pending = replace(old.id, replacementInput({ useBalance: true, expectedWalletAppliedOre: 15000 })).then((r) => r);
      const blocked = await waitBlocked(pid); assert.match(blocked.query, /demo_wallets/);
      // A bounded database-clock barrier, not a scheduling guess, crosses the stored deadline.
      await gate.query("SELECT pg_sleep(GREATEST(EXTRACT(EPOCH FROM hold_expires_at-clock_timestamp()),0)::double precision+0.02) FROM demo_bookings WHERE id=$1", [old.id]);
      await gate.query("COMMIT"); const response = await pending;
      assert.equal(response.status, 409); assert.equal(response.body.error.code, "request_expired");
      assert.equal((await pool.query("SELECT status FROM demo_bookings WHERE id=$1", [old.id])).rows[0].status, "pending_approval");
      assert.equal(await balance(1), 0); assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings")).rows[0].n, 1);
    } finally { await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]); }
  });

  for (const legacy of [false, true]) test(`approval rechecks deadline after ${legacy ? "legacy owner" : "competing renter"} wallet lock wait before any financial effect`, async () => {
    await credit(1, 0); await credit(10000, 2);
    await funded(input({ useBalance: true, expectedWalletAppliedOre: 10000 }), other);
    const id = legacy ? await legacyFunded(1, 0) : (await funded()).id;
    const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
    try {
      await gate.query("BEGIN");
      await gate.query("SELECT user_id FROM demo_wallets WHERE user_id=$1 FOR UPDATE", [SEED_USERS[legacy ? 0 : 2]!.id]);
      await pool.query("UPDATE demo_bookings SET hold_expires_at=clock_timestamp()+interval '1 second' WHERE id=$1", [id]);
      const before = (await pool.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
      const balances = await Promise.all([0, 1, 2].map(balance));
      const journal = (await pool.query("SELECT * FROM demo_wallet_entries ORDER BY id")).rows;
      const notices = (await pool.query("SELECT * FROM demo_notifications ORDER BY id")).rows;
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      pending = act(id, "approve").then((r) => r);
      const blocked = await waitBlocked(pid); assert.match(blocked.query, /demo_wallets/);
      await gate.query("SELECT pg_sleep(GREATEST(EXTRACT(EPOCH FROM hold_expires_at-clock_timestamp()),0)::double precision+0.02) FROM demo_bookings WHERE id=$1", [id]);
      await gate.query("COMMIT"); const response = await pending;
      assert.equal(response.status, 409, JSON.stringify(response.body)); assert.equal(response.body.error.code, "request_expired");
      assert.deepEqual((await pool.query("SELECT * FROM demo_bookings ORDER BY id")).rows, before);
      assert.deepEqual(await Promise.all([0, 1, 2].map(balance)), balances);
      assert.deepEqual((await pool.query("SELECT * FROM demo_wallet_entries ORDER BY id")).rows, journal);
      assert.deepEqual((await pool.query("SELECT * FROM demo_notifications ORDER BY id")).rows, notices);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 0);
    } finally { await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]); }
  });

  for (const terminal of ["pending_payment", "unknown", "confirmed", "cancelled", "declined", "expired", "payment_failed"] as const)
    test(`replacement rejects ${terminal} originals without creating a child or altering their lifecycle`, async () => {
      let old: Booking;
      if (["pending_payment", "unknown", "payment_failed"].includes(terminal)) {
        if (terminal === "unknown") createResult = unknownResult();
        if (terminal === "payment_failed") createResult = { ...created, status: "ERROR", errorCode: "RF07" };
        old = bookingSchema.parse((await post()).body);
      } else {
        old = await funded();
        if (terminal === "confirmed") await act(old.id, "approve");
        if (terminal === "cancelled") await act(old.id, "cancel", renter);
        if (terminal === "declined") await act(old.id, "decline");
        if (terminal === "expired") {
          await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 second' WHERE id=$1", [old.id]); await payments.expireHolds();
        }
      }
      const before = (await pool.query("SELECT * FROM demo_bookings WHERE id=$1", [old.id])).rows[0]; const funds = await balance(1);
      const result = await replace(old.id, replacementInput()); assert.equal(result.status, 409); assert.equal(result.body.error.code, "request_not_editable");
      assert.deepEqual((await pool.query("SELECT * FROM demo_bookings WHERE id=$1", [old.id])).rows[0], before);
      assert.equal(await balance(1), funds); assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings")).rows[0].n, 1);
    });

  test("a normal-create key cannot be reinterpreted as a replacement", async () => {
    const body = input(); const old = await funded(body);
    assert.equal((await replace(old.id, { request: body, expectedTotalOre: 15000 })).body.error.code, "idempotency_conflict");
    assert.equal((await pool.query("SELECT status FROM demo_bookings WHERE id=$1", [old.id])).rows[0].status, "pending_approval");
  });

  for (const firstAction of ["cancel", "expiry"] as const) test(`real database lock barrier: ${firstAction} and replacement never deadlock or refund twice`, async () => {
    await credit(10000); const old = await funded(input({ useBalance: true, expectedWalletAppliedOre: 10000 }));
    if (firstAction === "expiry") await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 second' WHERE id=$1", [old.id]);
    const gate = await pool.connect(); let first: Promise<unknown> | undefined; let second: Promise<request.Response> | undefined;
    const worker = new pg.Pool({ connectionString: url!, max: 1, options: `-c search_path=${schema}`, statement_timeout: 5000 });
    try {
      await pool.query(`CREATE FUNCTION test_pause_replacement_refund() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(hashtext(TG_TABLE_SCHEMA),27); RETURN NEW; END; $$;
        CREATE TRIGGER test_pause_replacement_refund BEFORE UPDATE OF status ON demo_bookings FOR EACH ROW
        WHEN (NEW.status='${firstAction === "expiry" ? "expired" : "cancelled"}') EXECUTE FUNCTION test_pause_replacement_refund()`);
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      await gate.query("SELECT pg_advisory_lock(hashtext(current_schema()),27)");
      first = firstAction === "cancel" ? act(old.id, "cancel", renter).then((r) => r) : new BookingPayments(worker).expireHolds();
      const paused = await waitBlocked(pid);
      second = replace(old.id, replacementInput({ useBalance: true, expectedWalletAppliedOre: 10000 })).then((r) => r);
      const blocked = await waitBlocked(paused.pid); assert.match(blocked.query, firstAction === "expiry" ? /demo_bookings/ : /listings/);
      await gate.query("SELECT pg_advisory_unlock(hashtext(current_schema()),27)");
      await first; const response = await second; assert.equal(response.status, 409); assert.equal(response.body.error.code, "request_not_editable");
      assert.equal(await balance(1), 10000);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE booking_id=$1 AND kind='booking_refund'", [old.id])).rows[0].n, 1);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings WHERE replaces_booking_id=$1", [old.id])).rows[0].n, 0);
    } finally {
      await gate.query("SELECT pg_advisory_unlock(hashtext(current_schema()),27)"); gate.release(); await Promise.allSettled([first, second]); await worker.end();
      await pool.query("DROP TRIGGER IF EXISTS test_pause_replacement_refund ON demo_bookings; DROP FUNCTION IF EXISTS test_pause_replacement_refund()");
    }
  });

  test("booking note migration preserves populated history, defaults to null, and bounds an immutable snapshot", async () => {
    const upgradeSchema = `test_booking_note_upgrade_${randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE SCHEMA "${upgradeSchema}"`);
    const upgrade = createPool({ connectionString: url!, options: `-c search_path=${upgradeSchema}` });
    try {
      const migration = "0017_booking_request_note.sql";
      for (const file of (await readdir(MIGRATIONS_DIR)).filter((file) => /^\d+_.*\.sql$/.test(file) && file < migration).sort())
        await upgrade.query(await readFile(`${MIGRATIONS_DIR}/${file}`, "utf8"));
      await seed(upgrade);
      const before = (await upgrade.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
      assert.ok(before.length > 0);
      await upgrade.query(await readFile(`${MIGRATIONS_DIR}/${migration}`, "utf8"));
      assert.deepEqual((await upgrade.query("SELECT * FROM demo_bookings ORDER BY id")).rows.map(({ note, ...row }) => {
        assert.equal(note, null); return row;
      }), before);
      const insert = (note: string | null) => upgrade.query(`INSERT INTO demo_bookings
        (id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,status,payment_status,note)
        VALUES($1,$2,$3,$4,$5,$6,$6,1,150,150,'pending_payment','not_paid',$7) RETURNING id,note`,
      [randomUUID(), randomUUID(), listingId, SEED_USERS[1]!.id, SEED_USERS[0]!.id, date(20), note]);
      const row = (await insert("x".repeat(1000))).rows[0];
      assert.equal(row.note.length, 1000);
      await assert.rejects(insert("x".repeat(1001)), { code: "23514", constraint: "demo_bookings_note_length" });
      assert.equal((await insert(null)).rows[0].note, null);
      await assert.rejects(upgrade.query("UPDATE demo_bookings SET note='changed' WHERE id=$1", [row.id]), /note is immutable/);
      await assert.rejects(upgrade.query("UPDATE demo_bookings SET note=NULL WHERE id=$1", [row.id]), /note is immutable/);
      await upgrade.query("UPDATE demo_bookings SET note=note WHERE id=$1", [row.id]);
    } finally { await upgrade.end(); await admin.query(`DROP SCHEMA "${upgradeSchema}" CASCADE`); }
  });

  test("booking notes are trimmed, atomically persisted, private to participants and never messages or provider metadata", async () => {
    const note = "Fictional request note: collecting the drill after lunch.";
    const body = input({ note: `  ${note}\n ` });
    const response = await post(body);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const row = bookingSchema.parse(response.body);
    assert.equal(row.note, note);
    assert.equal((await pool.query("SELECT note FROM demo_bookings WHERE id=$1", [row.id])).rows[0].note, note);
    for (const cookie of [renter, owner]) {
      const single = await request(makeApp()).get(`/v1/bookings/${row.id}`).set("Cookie", cookie);
      assert.equal(single.status, 200); assert.equal(single.body.note, note);
      assert.equal(single.headers["cache-control"], "no-store");
      const list = await request(makeApp()).get("/v1/bookings").set("Cookie", cookie);
      assert.equal(list.status, 200); assert.equal(list.body.items.find((booking: Booking) => booking.id === row.id).note, note);
    }
    assert.equal((await request(app).get(`/v1/bookings/${row.id}`)).status, 401);
    assert.equal((await request(app).get(`/v1/bookings/${row.id}`).set("Cookie", other)).status, 403);
    const others = await request(app).get("/v1/bookings").set("Cookie", other);
    assert.equal(others.status, 200); assert.ok(!others.body.items.some((booking: Booking) => booking.id === row.id));
    for (const path of [`/v1/listings/${listingId}/availability`, `/v1/listings/${listingId}`, "/v1/listings"]) {
      const publicResponse = await request(app).get(path);
      assert.equal(publicResponse.status, 200); assert.equal(JSON.stringify(publicResponse.body).includes(note), false);
      assert.equal(JSON.stringify(publicResponse.body).includes('"note"'), false);
    }
    assert.equal(creates.length, 1); assert.equal(JSON.stringify(creates).includes(note), false);
    const fundedRow = await advance(row.id);
    assert.equal(fundedRow.note, note); assert.equal(fundedRow.status, "pending_approval");
    const notifications = (await pool.query("SELECT title,body FROM demo_notifications")).rows;
    assert.ok(notifications.length > 0); assert.equal(JSON.stringify(notifications).includes(note), false);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_messages")).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_conversations")).rows[0].n, 0);
    for (const action of ["approve", "complete"]) {
      const decided = await act(row.id, action);
      assert.equal(decided.status, 200, JSON.stringify(decided.body)); assert.equal(decided.body.note, note);
    }
  });

  test("note normalization is part of booking idempotency, including old-client omission and blank equivalence", async () => {
    const body = input();
    const emptyNotes = [undefined, "", " \t\n "];
    const results = await Promise.all(emptyNotes.map((note) => post({ ...body, note })));
    assert.ok(results.every((response) => response.status === 200 && response.body.note === null));
    assert.equal(new Set(results.map((response) => response.body.id)).size, 1);
    assert.equal(creates.length, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings")).rows[0].n, 1);
    const conflict = await post({ ...body, note: "A meaningful change" });
    assert.equal(conflict.status, 409); assert.equal(conflict.body.error.code, "idempotency_conflict");
    assert.equal((await post(body)).body.note, null);

    const withNote = input({ note: "x".repeat(1000) });
    const withNoteResults = await Promise.all([post(withNote), post({ ...withNote, note: ` \n${withNote.note}\t` })]);
    assert.ok(withNoteResults.every((response) => response.status === 200 && response.body.note === withNote.note));
    assert.equal(withNoteResults[0]!.body.id, withNoteResults[1]!.body.id);
    for (const note of [undefined, "", "different note"]) {
      const changed = await post({ ...withNote, note });
      assert.equal(changed.status, 409); assert.equal(changed.body.error.code, "idempotency_conflict");
    }
    assert.equal((await post(withNote)).body.note, withNote.note);
    assert.equal(creates.length, 2);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings")).rows[0].n, 2);
  });

  test("oversize notes are rejected without booking, wallet, notification or provider side effects", async () => {
    await credit(10000);
    const snapshot = async () => Promise.all(["demo_bookings", "demo_wallets", "demo_wallet_entries", "demo_notifications", "swish_transactions"].map(
      async (table) => (await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows));
    const before = await snapshot();
    const response = await post(input({ note: "x".repeat(1001), useBalance: true, expectedWalletAppliedOre: 10000 }));
    assert.equal(response.status, 400); assert.equal(response.body.error.code, "invalid_request");
    assert.deepEqual(await snapshot(), before); assert.equal(creates.length, 0); assert.equal(gets, 0);
  });

  for (const outcome of ["unknown", "failed"] as const) test(`original note survives ${outcome} provider creation and idempotent retry`, async () => {
    createResult = outcome === "unknown" ? unknownResult() : { ...created, status: "ERROR", errorCode: "RF07" };
    getResult = createResult;
    const body = input({ note: "Original fictional personal note" });
    const first = await post(body);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.note, body.note);
    assert.equal(first.body.status, outcome === "unknown" ? "pending_payment" : "payment_failed");
    const retry = await post({ ...body, note: ` ${body.note}\n` });
    assert.equal(retry.status, 200); assert.equal(retry.body.id, first.body.id); assert.equal(retry.body.note, body.note);
    const conflict = await post({ ...body, note: "Replacement is forbidden" });
    assert.equal(conflict.status, 409); assert.equal(conflict.body.error.code, "idempotency_conflict");
    assert.equal(creates.length, 1);
    assert.equal((await pool.query("SELECT note FROM demo_bookings WHERE id=$1", [first.body.id])).rows[0].note, body.note);
    assert.equal((await pool.query("SELECT count(*)::int n FROM swish_transactions")).rows[0].n, 1);
    if (outcome === "unknown") {
      getResult = paid;
      const resolved = await advance(first.body.id);
      assert.equal(resolved.status, "pending_approval"); assert.equal(resolved.note, body.note); assert.equal(creates.length, 1);
    }
  });

  test("competing-request migration preserves populated history and enforces only confirmed inclusive overlaps", async () => {
    const upgradeSchema = `test_booking_overlap_upgrade_${randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE SCHEMA "${upgradeSchema}"`);
    const upgrade = createPool({ connectionString: url!, options: `-c search_path=${upgradeSchema}` });
    try {
      const migration = "0014_competing_rental_requests.sql";
      for (const file of (await readdir(MIGRATIONS_DIR)).filter((file) => /^\d+_.*\.sql$/.test(file) && file < migration).sort())
        await upgrade.query(await readFile(`${MIGRATIONS_DIR}/${file}`, "utf8"));
      await seed(upgrade);
      const pendingId = randomUUID(); const confirmedId = randomUUID();
      for (const [id, status] of [[pendingId, "pending_approval"], [confirmedId, "confirmed"]])
        await upgrade.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,status,payment_status)
          VALUES($1,$2,$3,$4,$5,$6,$6,1,150,150,$7,$8)`,
        [id, randomUUID(), listingId, SEED_USERS[1]!.id, SEED_USERS[0]!.id, date(20), status, status === "confirmed" ? "not_paid" : "paid"]);
      const tables = ["demo_bookings", "demo_wallets", "demo_wallet_entries", "demo_booking_commissions", "demo_notifications"];
      const snapshot = async () => Promise.all(tables.map(async (table) => (await upgrade.query(`SELECT * FROM ${table} ORDER BY 1`)).rows));
      const before = await snapshot();
      await upgrade.query(await readFile(`${MIGRATIONS_DIR}/${migration}`, "utf8"));
      assert.deepEqual(await snapshot(), before);
      const insert = (status: string, start: number, end: number, listing: string = listingId) => upgrade.query(`INSERT INTO demo_bookings
        (id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,status,payment_status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,150,$8*150,$9,$10)`,
      [randomUUID(), randomUUID(), listing, SEED_USERS[1]!.id, SEED_USERS[0]!.id, date(start), date(end), end - start + 1, status,
        status === "pending_approval" ? "paid" : "not_paid"]);
      await insert("pending_approval", 20, 20); await insert("pending_payment", 20, 20);
      await assert.rejects(insert("confirmed", 19, 20), { code: "23P01" });
      await assert.rejects(insert("confirmed", 20, 21), { code: "23P01" });
      await insert("confirmed", 21, 21); await insert("confirmed", 20, 20, SEED_LISTINGS[1]!.id);
    } finally { await upgrade.end(); await admin.query(`DROP SCHEMA "${upgradeSchema}" CASCADE`); }
  });

  test("scenario migration preserves populated bookings and defaults existing rows to success", async () => {
    const legacySchema = `test_booking_scenario_upgrade_${randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE SCHEMA "${legacySchema}"`);
    const legacyPool = createPool({ connectionString: url!, options: `-c search_path=${legacySchema}` });
    try {
      const migrations = (await readdir(MIGRATIONS_DIR)).filter((file) => /^\d+_.*\.sql$/.test(file)).sort();
      const scenarioMigration = "0012_booking_payment_scenario.sql";
      assert.ok(migrations.includes(scenarioMigration));
      for (const file of migrations.filter((file) => file < scenarioMigration))
        await legacyPool.query(await readFile(`${MIGRATIONS_DIR}/${file}`, "utf8"));
      await seed(legacyPool);
      for (const [index, status] of ["pending_payment", "pending_approval"].entries())
        await legacyPool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
          status,payment_status,payment_environment,swish_amount_ore,payment_request_id,hold_expires_at)
          VALUES($1,$2,$3,$4,$5,$6,$6,1,150,150,$7,$8,'mss',15000,$9,now()+interval '1 hour')`,
          [randomUUID(), randomUUID(), listingId, SEED_USERS[1]!.id, SEED_USERS[0]!.id, date(20 + index), status,
            status === "pending_approval" ? "paid" : "pending", randomUUID()]);
      const beforeUpgrade = (await legacyPool.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
      await legacyPool.query(await readFile(`${MIGRATIONS_DIR}/${scenarioMigration}`, "utf8"));
      const afterUpgrade = (await legacyPool.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
      assert.deepEqual(afterUpgrade.map(({ payment_scenario, ...row }) => {
        assert.equal(payment_scenario, "success"); return row;
      }), beforeUpgrade);
      await assert.rejects(legacyPool.query("UPDATE demo_bookings SET payment_scenario='error' WHERE id=$1", [afterUpgrade[0].id]), /immutable/);
    } finally {
      await legacyPool.end(); await admin.query(`DROP SCHEMA "${legacySchema}" CASCADE`);
    }
  });

  test("financial policy migration preserves bookings, credited wallets and historical commissions", async () => {
    const legacySchema = `test_booking_policy_upgrade_${randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE SCHEMA "${legacySchema}"`);
    const legacyPool = createPool({ connectionString: url!, options: `-c search_path=${legacySchema}` });
    try {
      const policyMigration = "0013_booking_financial_policy.sql";
      const migrations = (await readdir(MIGRATIONS_DIR)).filter((file) => /^\d+_.*\.sql$/.test(file)).sort();
      for (const file of migrations.filter((file) => file < policyMigration))
        await legacyPool.query(await readFile(`${MIGRATIONS_DIR}/${file}`, "utf8"));
      await seed(legacyPool);
      const id = randomUUID();
      await legacyPool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
        status,payment_status,payment_environment,swish_amount_ore,payment_request_id,hold_expires_at,pricing_policy,owner_service_fee_ore)
        VALUES($1,$2,$3,$4,$5,$6,$6,1,150,150,'pending_approval','paid','mss',15000,$7,now()+interval '1 hour','owner20-v1',3000)`,
        [id, randomUUID(), listingId, SEED_USERS[1]!.id, SEED_USERS[0]!.id, date(20), randomUUID()]);
      await bookingTransaction(legacyPool, async (tx) => {
        const row = (await tx.query("SELECT * FROM demo_bookings WHERE id=$1", [id])).rows[0];
        await creditBookingOwner(tx, row);
        await tx.query("UPDATE demo_bookings SET status='confirmed',approved_at=now(),owner_credited_at=now() WHERE id=$1", [id]);
      });
      const beforeBookings = (await legacyPool.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
      const tables = ["demo_wallets", "demo_wallet_entries", "demo_booking_commissions"];
      const beforeHistory = await Promise.all(tables.map(async (table) => (await legacyPool.query(`SELECT * FROM ${table}`)).rows));
      await legacyPool.query(await readFile(`${MIGRATIONS_DIR}/${policyMigration}`, "utf8"));
      const afterBookings = (await legacyPool.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
      assert.deepEqual(afterBookings.map(({ financial_policy_version, refund_preference, original_refund_ore, completed_at, ...row }) => {
        assert.equal(financial_policy_version, "legacy-v1"); assert.equal(refund_preference, "wallet");
        assert.equal(original_refund_ore, 0); assert.equal(completed_at, null); return row;
      }), beforeBookings);
      assert.deepEqual(await Promise.all(tables.map(async (table) => (await legacyPool.query(`SELECT * FROM ${table}`)).rows)), beforeHistory);
    } finally {
      await legacyPool.end(); await admin.query(`DROP SCHEMA "${legacySchema}" CASCADE`);
    }
  });

  test("fee migration preserves existing pending and confirmed bookings without retroactive commission", async () => {
    const legacySchema = `test_booking_fee_upgrade_${randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE SCHEMA "${legacySchema}"`);
    const legacyPool = createPool({ connectionString: url!, options: `-c search_path=${legacySchema}` });
    try {
      // Build the actual pre-fee schema, then upgrade populated rows rather than merely relying on defaults.
      for (const file of (await readdir(MIGRATIONS_DIR)).filter((f) => /^000[1-9]_.*\.sql$/.test(f)).sort())
        await legacyPool.query(await readFile(`${MIGRATIONS_DIR}/${file}`, "utf8"));
      await seed(legacyPool);
      for (const [index, status] of ["pending_payment", "pending_approval", "confirmed"].entries()) {
        await legacyPool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
          status,payment_status,payment_environment,swish_amount_ore,hold_expires_at)
          VALUES($1,$2,$3,$4,$5,$6,$6,1,150,150,$7,$8,$9,$10,now()+interval '1 hour')`,
          [randomUUID(), randomUUID(), listingId, SEED_USERS[1]!.id, SEED_USERS[0]!.id, date(20 + index), status,
            status === "pending_approval" ? "paid" : status === "confirmed" ? "not_paid" : "pending",
            status === "confirmed" ? null : "mss", status === "confirmed" ? 0 : 15000]);
      }
      const beforeUpgrade = (await legacyPool.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
      await legacyPool.query(await readFile(`${MIGRATIONS_DIR}/0010_booking_fees.sql`, "utf8"));
      const afterUpgrade = (await legacyPool.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
      assert.deepEqual(afterUpgrade.map(({ pricing_policy, owner_service_fee_ore, ...row }) => {
        assert.equal(pricing_policy, "legacy-no-fee"); assert.equal(owner_service_fee_ore, 0); return row;
      }), beforeUpgrade);
      assert.equal((await legacyPool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 0);
      const pending = afterUpgrade.find((row) => row.status === "pending_approval")!;
      await bookingTransaction(legacyPool, (tx) => creditBookingOwner(tx, pending));
      assert.equal(Number((await legacyPool.query("SELECT balance_ore FROM demo_wallets WHERE user_id=$1", [SEED_USERS[0]!.id])).rows[0].balance_ore), 15000);
      assert.equal((await legacyPool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 0);
    } finally {
      await legacyPool.end(); await admin.query(`DROP SCHEMA "${legacySchema}" CASCADE`);
    }
  });

  test("100 SEK snapshot charges gross 100 and allocates 20 fee / 80 owner exactly once", async () => {
    await pool.query("UPDATE listings SET daily_price_sek=100 WHERE id=$1", [listingId]);
    const body = input(); const row = await funded(body);
    assert.deepEqual(row.pricing, { policyVersion: "owner20-v1", rentalSubtotalOre: 10000, renterBookingFeeOre: 0,
      ownerServiceFeeOre: 2000, ownerNetOre: 8000, totalChargeOre: 10000 });
    assert.equal(row.totalPriceSek, 100); assert.equal(row.totalOre, 10000); assert.equal(creates[0]!.amountOre, 10000);
    // A listing price edit cannot change the accepted snapshot or an idempotent retry.
    await pool.query("UPDATE listings SET daily_price_sek=175 WHERE id=$1", [listingId]);
    assert.deepEqual(bookingSchema.parse((await post(body)).body).pricing, row.pricing);
    const results = await Promise.all([act(row.id, "approve"), act(row.id, "approve"), act(row.id, "approve")]);
    assert.ok(results.every((r) => r.status === 200 && r.body.ownerEarningsStatus === "pending"));
    assert.equal(await balance(0), 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 0);
    const completed = await Promise.all(Array.from({ length: 6 }, () => act(row.id, "complete")));
    assert.ok(completed.every((r) => r.status === 200 && r.body.ownerEarningsStatus === "available"));
    assert.equal(await balance(0), 8000);
    assert.deepEqual((await pool.query("SELECT gross_ore,owner_net_ore,amount_ore FROM demo_booking_commissions")).rows,
      [{ gross_ore: 10000, owner_net_ore: 8000, amount_ore: 2000 }]);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE kind='booking_income'")).rows[0].n, 1);
    assert.equal(creates.filter((c) => c.kind === "payout").length, 0);
  });

  test("mixed wallet 100 + Swish 50 allocates gross 150 = net 120 + fee 30", async () => {
    await credit(10000);
    const row = await funded(input({ useBalance: true, expectedWalletAppliedOre: 10000 }));
    assert.equal(row.totalOre, 15000); assert.equal(row.walletAppliedOre, 10000); assert.equal(row.swishAmountOre, 5000);
    assert.equal(creates[0]!.amountOre, 5000); assert.equal(row.pricing?.ownerServiceFeeOre, 3000);
    assert.equal((await act(row.id, "approve")).status, 200); assert.equal((await act(row.id, "approve")).status, 200);
    assert.equal(await balance(0), 0); assert.equal((await act(row.id, "complete")).status, 200);
    assert.equal(await balance(0), 12000); assert.equal(await balance(1), 0);
    assert.deepEqual((await pool.query("SELECT gross_ore,owner_net_ore,amount_ore FROM demo_booking_commissions")).rows,
      [{ gross_ore: 15000, owner_net_ore: 12000, amount_ore: 3000 }]);
  });

  for (const action of ["decline", "cancel", "expire"] as const) test(`${action} returns full 100 SEK with zero fee retained`, async () => {
    await pool.query("UPDATE listings SET daily_price_sek=100 WHERE id=$1", [listingId]);
    const row = await funded(input({ refundPreference: "wallet" }));
    if (action === "expire") {
      await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 second' WHERE id=$1", [row.id]);
      await Promise.all([payments.expireHolds(), payments.expireHolds()]);
    } else {
      const results = await Promise.all([act(row.id, action, action === "cancel" ? renter : owner), act(row.id, action, action === "cancel" ? renter : owner)]);
      assert.ok(results.every((r) => r.status === 200));
    }
    const returned = await advance(row.id);
    assert.equal(returned.walletReturnedOre, 10000); assert.equal(returned.pricing?.ownerServiceFeeOre, 2000);
    assert.equal(await balance(1), 10000); assert.equal(await balance(0), 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 0);
  });

  test("concurrent approval and decline conserve gross with either one net+fee allocation or one full refund", async () => {
    const row = await funded(input({ refundPreference: "wallet" }));
    const results = await Promise.all([act(row.id, "approve"), act(row.id, "decline")]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const final = await advance(row.id);
    if (final.status === "confirmed") assert.equal((await act(row.id, "complete")).status, 200);
    const fee = Number((await pool.query("SELECT COALESCE(sum(amount_ore),0) amount FROM demo_booking_commissions")).rows[0].amount);
    assert.equal(await balance(0) + await balance(1) + fee, 15000);
    if (final.status === "confirmed") { assert.equal(await balance(0), 12000); assert.equal(fee, 3000); assert.equal(await balance(1), 0); }
    else { assert.equal(final.status, "declined"); assert.equal(await balance(1), 15000); assert.equal(fee, 0); assert.equal(await balance(0), 0); }
  });

  test("pricing and commission snapshots reject mutation and invalid allocation", async () => {
    const row = await funded();
    await assert.rejects(pool.query("UPDATE demo_bookings SET owner_service_fee_ore=0 WHERE id=$1", [row.id]), /immutable/);
    await assert.rejects(pool.query("UPDATE demo_bookings SET pricing_policy='legacy-no-fee',owner_service_fee_ore=0 WHERE id=$1", [row.id]), /immutable/);
    await assert.rejects(pool.query("UPDATE demo_bookings SET total_price_sek=100 WHERE id=$1", [row.id]), /immutable/);
    await assert.rejects(pool.query("INSERT INTO demo_booking_commissions(booking_id,gross_ore,owner_net_ore,amount_ore) VALUES($1,15000,14000,1000)", [row.id]), /snapshot/);
    assert.equal((await act(row.id, "approve")).status, 200);
    assert.equal((await act(row.id, "complete")).status, 200);
    await assert.rejects(pool.query("UPDATE demo_booking_commissions SET amount_ore=1 WHERE booking_id=$1", [row.id]), /immutable/);
    await assert.rejects(pool.query("DELETE FROM demo_booking_commissions WHERE booking_id=$1", [row.id]), /immutable/);
  });

  for (const status of ["pending_payment", "pending_approval"] as const) test(`legacy ${status} retry and approval retain zero commission`, async () => {
    const body = input(); const id = randomUUID();
    await pool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
      status,payment_status,payment_environment,swish_amount_ore,payment_request_id,hold_expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$6,1,150,150,$7,$8,'mss',15000,$9,now()+interval '1 hour')`,
      [id, body.requestId, listingId, SEED_USERS[1]!.id, SEED_USERS[0]!.id, body.startDate, status, status === "pending_approval" ? "paid" : "pending", randomUUID()]);
    const retried = await funded(body);
    assert.equal(retried.id, id);
    assert.deepEqual(retried.pricing, { policyVersion: "legacy-no-fee", rentalSubtotalOre: 15000, renterBookingFeeOre: 0,
      ownerServiceFeeOre: 0, ownerNetOre: 15000, totalChargeOre: 15000 });
    assert.equal((await act(id, "approve")).status, 200); assert.equal((await act(id, "approve")).status, 200);
    assert.equal(await balance(0), 15000);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 0);
  });

  test("auth, server prices, limits and owner approval are gated before money", async () => {
    assert.equal((await request(app).post("/v1/bookings").send(input())).status, 401);
    assert.equal((await post(input(), owner)).status, 403);
    for (const extra of [{ startDate: date(-1) }, { endDate: date(1) }, { endDate: date(32) }, { totalPriceSek: 1 }, { paymentStatus: "paid" }, { useBalance: true }])
      assert.equal((await post(input(extra))).status, 400);
    await pool.query("UPDATE listings SET daily_price_sek=1000000 WHERE id=$1", [listingId]);
    try { assert.equal((await post(input({ endDate: date(23) }))).body.error.code, "amount_not_supported"); }
    finally { await pool.query("UPDATE listings SET daily_price_sek=150 WHERE id=$1", [listingId]); }
    assert.equal(creates.length, 0);
    const response = await post(input({ endDate: date(4) }));
    const booking = bookingSchema.parse(response.body);
    assert.equal(booking.totalPriceSek, 450); assert.equal(booking.swishAmountOre, 45000); assert.equal(booking.status, "pending_payment");
    assert.equal((await act(booking.id, "approve")).body.error.code, "not_funded");
    assert.equal((await act(booking.id, "approve", renter)).status, 403);
    assert.equal((await request(app).get(`/v1/bookings/${booking.id}`).set("Cookie", other)).status, 403);
    assert.equal((await request(app).get("/v1/notifications")).status, 401);
  });

  test("concurrent duplicate creates and polls cannot duplicate funds or provider instructions", async () => {
    const body = input();
    const responses = await Promise.all(Array.from({ length: 8 }, () => post(body)));
    assert.ok(responses.every((r) => r.status === 200));
    assert.equal(new Set(responses.map((r) => r.body.id)).size, 1); assert.equal(creates.length, 1);
    const id = responses[0]!.body.id;
    assert.equal((await post({ ...body, endDate: date(3) })).status, 409);
    await pool.query("UPDATE demo_bookings SET next_reconcile_at=now()-interval '1 minute' WHERE id=$1", [id]);
    await pool.query("UPDATE swish_transactions SET last_refresh_at=NULL WHERE id=(SELECT payment_request_id FROM demo_bookings WHERE id=$1)", [id]);
    const restarted = new BookingPayments(pool, new SwishService(configuration, createSwishRepository(pool), provider));
    await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? payments : restarted).reconcile(id)));
    assert.equal(gets, 2); assert.equal(creates.length, 1);
    const row = bookingSchema.parse((await post(body)).body);
    assert.equal(row.status, "pending_approval"); assert.equal(row.paymentStatus, "paid");
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications WHERE kind='request_received'")).rows[0].n, 1);
    assert.equal(await balance(0), 0); assert.equal(creates.filter((c) => c.kind === "payout").length, 0);
  });

  test("competing pending payment and funded requests leave dates available until approval", async () => {
    const results = await Promise.all([post(input()), post(input(), other)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 200]); assert.equal(creates.length, 2);
    assert.deepEqual((await request(app).get(`/v1/listings/${listingId}/availability`)).body.blocked, []);
    const first = await advance(results[0]!.body.id);
    assert.equal(first.status, "pending_approval");
    assert.deepEqual((await request(app).get(`/v1/listings/${listingId}/availability`)).body.blocked, []);
    assert.equal((await act(first.id, "approve")).status, 200);
    assert.deepEqual((await request(app).get(`/v1/listings/${listingId}/availability`)).body.blocked,
      [{ startDate: date(2), endDate: date(2) }]);
    const rejected = await post(input(), other);
    assert.equal(rejected.status, 409); assert.equal(rejected.body.error.code, "dates_unavailable");
    assert.equal(creates.length, 2);
  });

  test("approval declines only same-listing inclusive overlaps (equal, contained, enclosing, partial, boundaries); adjacent/disjoint survive", async () => {
    const winner = await funded(input({ startDate: date(20), endDate: date(22) }));
    const cases = [
      { start: 20, end: 22, declined: true }, { start: 21, end: 21, declined: true },
      { start: 19, end: 23, declined: true }, { start: 18, end: 20, declined: true },
      { start: 22, end: 24, declined: true }, { start: 18, end: 19, declined: false },
      { start: 23, end: 24, declined: false }, { start: 27, end: 27, declined: false },
      { start: 20, end: 22, declined: false, listingId: SEED_LISTINGS[1]!.id },
    ];
    const competitors: Booking[] = [];
    for (const item of cases) competitors.push(await funded(input({ startDate: date(item.start), endDate: date(item.end),
      ...(item.listingId ? { listingId: item.listingId } : {}) })));
    assert.equal((await act(winner.id, "approve")).status, 200);
    for (const [index, row] of competitors.entries()) {
      const after = await advance(row.id);
      assert.equal(after.status, cases[index]!.declined ? "declined" : "pending_approval");
      assert.equal(after.originalRefundOre, cases[index]!.declined ? row.totalOre : 0);
      assert.equal(after.walletReturnedOre, 0);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications WHERE booking_id=$1 AND kind='request_declined'", [row.id])).rows[0].n,
        cases[index]!.declined ? 1 : 0);
    }
    const snapshot = (await pool.query("SELECT * FROM demo_notifications ORDER BY id")).rows;
    assert.equal((await act(winner.id, "approve")).status, 200);
    assert.deepEqual((await pool.query("SELECT * FROM demo_notifications ORDER BY id")).rows, snapshot);
    assert.equal((await act(competitors[0]!.id, "approve")).status, 409);
    assert.equal(await balance(0), 0); assert.equal(await balance(1), 0);
  });

  test("one approval returns 6 competing wallet/Swish/mixed requests using each snapshotted refund choice", async () => {
    const winner = await funded(); const losers: Booking[] = [];
    for (const refundPreference of ["original", "wallet"] as const) for (const walletOre of [0, 10000, 15000]) {
      if (walletOre) await credit(walletOre);
      losers.push(await funded(input({ refundPreference, ...(walletOre ? { useBalance: true, expectedWalletAppliedOre: walletOre } : {}) })));
    }
    assert.equal(await balance(1), 0);
    assert.equal((await act(winner.id, "approve")).status, 200);
    for (const loser of losers) {
      const row = await advance(loser.id);
      assert.equal(row.status, "declined");
      const original = loser.refundPreference === "original" ? loser.swishAmountOre! : 0;
      assert.equal(row.originalRefundOre, original); assert.equal(row.walletReturnedOre, 15000 - original);
      assert.equal(row.originalRefundOre! + row.walletReturnedOre!, 15000);
    }
    assert.equal(await balance(1), 70000); assert.equal(await balance(0), 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications WHERE kind='request_declined'")).rows[0].n, 6);
    const before = (await pool.query("SELECT * FROM demo_wallet_entries ORDER BY id")).rows;
    await Promise.all([act(winner.id, "approve"), ...losers.map((row) => act(row.id, "decline"))]);
    assert.deepEqual((await pool.query("SELECT * FROM demo_wallet_entries ORDER BY id")).rows, before);
  });

  test("simultaneous competing approvals confirm exactly one and return the other wallet reservation once", async () => {
    await credit(30000);
    const rows = await Promise.all(Array.from({ length: 2 }, () => funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }))));
    const results = await Promise.all(rows.map((row) => act(row.id, "approve")));
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
    assert.deepEqual((await pool.query("SELECT status FROM demo_bookings ORDER BY status")).rows.map((row) => row.status), ["confirmed", "declined"]);
    assert.equal(await balance(1), 15000); assert.equal(await balance(0), 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE kind='booking_refund'")).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications WHERE kind IN ('request_approved','booking_confirmed','request_declined')")).rows[0].n, 3);
  });

  test("approval versus two renter cancellations and expiry conserves all competing wallet funds without duplicate movements", async () => {
    await credit(45000); await credit(15000, 2);
    const walletInput = () => input({ useBalance: true, expectedWalletAppliedOre: 15000 });
    const winner = await funded(walletInput()); const first = await funded(walletInput());
    const second = await funded(walletInput(), other); const expiring = await funded(walletInput());
    await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 second' WHERE id=$1", [expiring.id]);
    const results = await Promise.all([act(winner.id, "approve"), act(first.id, "cancel", renter), act(second.id, "cancel", other), payments.expireHolds()]);
    assert.equal(results[0]!.status, 200);
    assert.equal(await balance(1), 30000); assert.equal(await balance(2), 15000); assert.equal(await balance(0), 0);
    for (const row of [first, second, expiring]) {
      const state = (await pool.query("SELECT status,wallet_returned_ore FROM demo_bookings WHERE id=$1", [row.id])).rows[0];
      assert.ok(["cancelled", "declined", "expired"].includes(state.status)); assert.equal(state.wallet_returned_ore, 15000);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE booking_id=$1 AND kind='booking_refund'", [row.id])).rows[0].n, 1);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications WHERE booking_id=$1 AND kind IN ('request_declined','request_expired')", [row.id])).rows[0].n, 1);
    }
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings WHERE status='confirmed'")).rows[0].n, 1);
  });

  for (const refundPreference of ["original", "wallet"] as const) test(`approval leaves a verified-GET-in-flight payment untouched; late PAID atomically declines using ${refundPreference} refund`, async () => {
    const winner = await funded(); await credit(10000);
    const pending = await post(input({ useBalance: true, expectedWalletAppliedOre: 10000, refundPreference }));
    let entered!: () => void; let release!: () => void;
    const seen = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    provider.get = async () => { entered(); await gate; return paid; };
    const reconciliation = advance(pending.body.id);
    try {
      await seen;
      assert.equal((await act(winner.id, "approve")).status, 200);
      const stillPending = (await pool.query("SELECT status,payment_status,wallet_returned_ore,original_refund_ore FROM demo_bookings WHERE id=$1", [pending.body.id])).rows[0];
      assert.deepEqual(stillPending, { status: "pending_payment", payment_status: "pending", wallet_returned_ore: 0, original_refund_ore: 0 });
      assert.equal((await act(pending.body.id, "cancel", renter)).status, 409);
      assert.equal(await balance(1), 0);
    } finally { release(); }
    const loser = await reconciliation;
    assert.equal(loser.status, "declined"); assert.equal(loser.paymentStatus, refundPreference === "original" ? "refunded" : "credited");
    assert.equal(loser.originalRefundOre, refundPreference === "original" ? 5000 : 0);
    assert.equal(loser.walletReturnedOre, refundPreference === "original" ? 10000 : 15000);
    assert.equal(await balance(1), refundPreference === "original" ? 10000 : 15000); assert.equal(await balance(0), 0);
    await Promise.all([advance(loser.id), advance(loser.id), act(winner.id, "approve")]);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE booking_id=$1 AND kind='booking_refund'", [loser.id])).rows[0].n, 1);
    assert.deepEqual((await pool.query("SELECT kind FROM demo_notifications WHERE booking_id=$1", [loser.id])).rows, [{ kind: "request_declined" }]);
  });

  for (const finalStatus of ["PAID", "ERROR"] as const) test(`UNKNOWN payment remains reconcilable after competing approval and resolves verified ${finalStatus} exactly once`, async () => {
    await credit(15000, 2);
    const winner = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }), other);
    await credit(10000); createResult = unknownResult(); getResult = unknownResult();
    const pending = await post(input({ useBalance: true, expectedWalletAppliedOre: 10000 }));
    assert.equal(pending.body.paymentStatus, "unknown"); assert.equal(creates.length, 1);
    assert.equal((await act(winner.id, "approve")).status, 200);
    await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 day' WHERE id=$1", [pending.body.id]);
    await payments.expireHolds();
    assert.equal((await advance(pending.body.id)).status, "pending_payment");
    assert.equal((await act(pending.body.id, "cancel", renter)).status, 409);
    assert.equal(await balance(1), 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications WHERE booking_id=$1", [pending.body.id])).rows[0].n, 0);
    getResult = finalStatus === "PAID" ? paid : { ...created, status: "ERROR", errorCode: "RF07" };
    const resolved = await advance(pending.body.id);
    assert.equal(resolved.status, finalStatus === "PAID" ? "declined" : "payment_failed");
    assert.equal(resolved.walletReturnedOre, 10000); assert.equal(resolved.originalRefundOre, finalStatus === "PAID" ? 5000 : 0);
    await Promise.all([advance(resolved.id), payments.reconcile(resolved.id), act(winner.id, "approve")]);
    assert.equal(await balance(1), 10000); assert.equal(await balance(0), 0); assert.equal(creates.length, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE booking_id=$1 AND amount_ore>0", [resolved.id])).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications WHERE booking_id=$1", [resolved.id])).rows[0].n, finalStatus === "PAID" ? 1 : 0);
  });

  for (const legacy of [false, true]) test(`an injected failure after loser refunds rolls back ${legacy ? "legacy" : "new"} winner, all losers, balances, journal, commissions, simulations and notices`, async () => {
    const winner = legacy ? { id: await legacyFunded(1, 0) } : await funded(); await credit(10000);
    await funded(input({ useBalance: true, expectedWalletAppliedOre: 10000 }));
    await funded(input({ refundPreference: "wallet" }), other);
    const tables = ["demo_bookings", "demo_wallets", "demo_wallet_entries", "demo_booking_commissions", "demo_notifications"];
    const snapshot = async () => Promise.all(tables.map(async (table) => (await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows));
    const before = await snapshot();
    await pool.query(`CREATE FUNCTION test_fail_approval() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected after loser refunds'; END; $$;
      CREATE TRIGGER test_fail_approval BEFORE INSERT ON demo_notifications FOR EACH ROW
      WHEN (NEW.kind='request_approved') EXECUTE FUNCTION test_fail_approval()`);
    try {
      assert.equal((await act(winner.id, "approve")).status, 500);
      assert.deepEqual(await snapshot(), before);
    } finally { await pool.query("DROP TRIGGER test_fail_approval ON demo_notifications; DROP FUNCTION test_fail_approval()"); }
    assert.equal((await act(winner.id, "approve")).status, 200);
    assert.equal(await balance(1), 10000); assert.equal(await balance(2), 15000);
    assert.equal(await balance(0), legacy ? 12000 : 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, legacy ? 1 : 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings WHERE status='declined'")).rows[0].n, 2);
  });

  test("approval rejects an expired request beyond the bounded expiry batch", async () => {
    await credit(105000);
    const rows: Booking[] = [];
    for (let i = 0; i < 7; i++) rows.push(await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 })));
    for (const [index, row] of rows.entries()) await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-($2::int*interval '1 minute') WHERE id=$1", [row.id, 10 - index]);
    const result = await act(rows[6]!.id, "approve");
    assert.equal(result.status, 409); assert.equal(result.body.error.code, "request_expired");
    await payments.expireHolds(undefined, 10);
    assert.equal(await balance(1), 105000); assert.equal(await balance(0), 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings WHERE status='confirmed'")).rows[0].n, 0);
  });

  test("legacy winner and multiple legacy losers preserve wallet-credit snapshots and allocate owner net only once", async () => {
    const winner = await legacyFunded(1, 0); await credit(10000, 2);
    const losers = [await legacyFunded(2, 10000), await legacyFunded(1, 0)];
    assert.equal((await act(winner, "approve")).status, 200);
    for (const [index, id] of losers.entries()) {
      const row = await advance(id, index === 0 ? other : renter);
      assert.equal(row.status, "declined"); assert.equal(row.refundPreference, "wallet");
      assert.equal(row.financialPolicyVersion, "legacy-v1"); assert.equal(row.walletReturnedOre, 15000); assert.equal(row.originalRefundOre, 0);
    }
    assert.equal(await balance(0), 12000); assert.equal(await balance(1), 15000); assert.equal(await balance(2), 15000);
    await Promise.all([act(winner, "approve"), ...losers.map((id) => act(id, "decline"))]);
    assert.equal(await balance(0), 12000);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE kind='booking_income'")).rows[0].n, 1);
  });

  test("cross-listing approvals prelock shared renter wallets in UUID order despite opposite loser order", async () => {
    const secondListing = SEED_LISTINGS[1]!.id;
    // New-policy winners do NOT credit a common owner wallet during approval;
    // otherwise that incidental lock would mask missing renter-wallet ordering.
    const first = (await funded()).id; const second = (await funded(input({ listingId: secondListing }), other)).id;
    // Opposite booking order would take wallet 2->1 versus 1->2 without prelocks.
    await legacyFunded(2, 0, { id: "00000000-0000-4000-8000-000000000001" });
    await legacyFunded(1, 0, { id: "00000000-0000-4000-8000-000000000002" });
    await legacyFunded(1, 0, { listingId: secondListing, id: "00000000-0000-4000-8000-000000000003" });
    await legacyFunded(2, 0, { listingId: secondListing, id: "00000000-0000-4000-8000-000000000004" });
    const gate = await pool.connect(); let firstApproval: Promise<request.Response> | undefined; let secondApproval: Promise<request.Response> | undefined;
    try {
      await pool.query(`CREATE FUNCTION test_pause_cross_listing() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(hashtext(TG_TABLE_SCHEMA),14); RETURN NEW; END; $$;
        CREATE TRIGGER test_pause_cross_listing BEFORE UPDATE OF status ON demo_bookings FOR EACH ROW
        WHEN (NEW.status='declined') EXECUTE FUNCTION test_pause_cross_listing()`);
      const gatePid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid as number;
      await gate.query("SELECT pg_advisory_lock(hashtext(current_schema()),14)");
      firstApproval = act(first, "approve").then((response) => response);
      const pausedFirst = await waitBlocked(gatePid);
      secondApproval = act(second, "approve").then((response) => response);
      const pausedSecond = await waitBlocked(pausedFirst.pid);
      assert.match(pausedSecond.query, /demo_wallets/);
      await gate.query("SELECT pg_advisory_unlock(hashtext(current_schema()),14)");
      const responses = await Promise.all([firstApproval, secondApproval]);
      assert.ok(responses.every((response) => response.status === 200), JSON.stringify(responses.map((response) => response.body)));
      assert.equal(await balance(0), 0); assert.equal(await balance(1), 30000); assert.equal(await balance(2), 30000);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings WHERE status='confirmed'")).rows[0].n, 2);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications WHERE kind='request_declined'")).rows[0].n, 4);
    } finally {
      await gate.query("SELECT pg_advisory_unlock(hashtext(current_schema()),14)"); gate.release();
      await Promise.allSettled([firstApproval, secondApproval]);
      await pool.query("DROP TRIGGER IF EXISTS test_pause_cross_listing ON demo_bookings; DROP FUNCTION IF EXISTS test_pause_cross_listing()");
    }
  });

  test("approval locks every loser before its first wallet refund so concurrent same-wallet expiry cannot invert locks", async () => {
    await credit(45000);
    const winner = await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
    const losers = [await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 })), await funded(input({ useBalance: true, expectedWalletAppliedOre: 15000 }))].sort((a, b) => a.id.localeCompare(b.id));
    await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 second' WHERE id=$1", [losers[1]!.id]);
    class NoSweep extends BookingPayments { override async expireHolds() {} }
    const instance = makeApp(new NoSweep(pool, swish));
    const expiryPool = new pg.Pool({ connectionString: url!, max: 1, options: `-c search_path=${schema}`, statement_timeout: 2000 });
    const gate = await pool.connect(); let approval: Promise<request.Response> | undefined;
    try {
      await pool.query(`CREATE FUNCTION test_pause_first_refund() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(hashtext(TG_TABLE_SCHEMA),15); RETURN NEW; END; $$;
        CREATE TRIGGER test_pause_first_refund BEFORE UPDATE OF status ON demo_bookings FOR EACH ROW
        WHEN (NEW.status='declined') EXECUTE FUNCTION test_pause_first_refund()`);
      const gatePid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid as number;
      await gate.query("SELECT pg_advisory_lock(hashtext(current_schema()),15)");
      approval = request(instance).post(`/v1/bookings/${winner.id}/approve`).set("Cookie", owner).send({}).then((response) => response);
      await waitBlocked(gatePid);
      // SKIP LOCKED must return immediately: the later loser is ALREADY locked,
      // not held by expiry while expiry waits on our first refund's wallet lock.
      await new BookingPayments(expiryPool).expireHolds();
      await gate.query("SELECT pg_advisory_unlock(hashtext(current_schema()),15)");
      assert.equal((await approval).status, 200);
      assert.equal(await balance(1), 30000); assert.equal(await balance(0), 0);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings WHERE status='declined'")).rows[0].n, 2);
    } finally {
      await gate.query("SELECT pg_advisory_unlock(hashtext(current_schema()),15)"); gate.release();
      await Promise.allSettled([approval]); await expiryPool.end();
      await pool.query("DROP TRIGGER IF EXISTS test_pause_first_refund ON demo_bookings; DROP FUNCTION IF EXISTS test_pause_first_refund()");
    }
  });

  test("callbacks cannot fund/notify; only verified retrieval yields a request, owner approval credits once without payout", async () => {
    getResult = created;
    const response = await post(); const id = response.body.id; const paymentId = response.body.payment.id;
    await request(app).post(`/v1/swish/callbacks/${paymentId}/${callbackToken(paymentId, settings.callbackSecret)}`).send({ status: "PAID" });
    assert.equal((await advance(id)).status, "pending_payment");
    assert.equal((await request(app).get("/v1/notifications").set("Cookie", owner)).body.items.length, 0);
    getResult = paid; const row = await advance(id);
    assert.equal(row.status, "pending_approval"); assert.equal(row.approvedAt, null);
    assert.ok(Date.parse(row.holdExpiresAt!) - Date.now() > 23 * 3600000);
    const outcomes = await Promise.all([act(id, "approve"), act(id, "approve")]);
    for (const outcome of outcomes) { assert.equal(outcome.status, 200); assert.equal(outcome.body.status, "confirmed"); assert.equal(outcome.body.ownerCredited, false); }
    assert.equal(await balance(0), 0); assert.equal((await act(id, "complete")).status, 200);
    assert.equal(await balance(0), 12000); assert.equal(creates.length, 1);
    assert.deepEqual((await pool.query("SELECT gross_ore,owner_net_ore,amount_ore FROM demo_booking_commissions WHERE booking_id=$1", [id])).rows,
      [{ gross_ore: 15000, owner_net_ore: 12000, amount_ore: 3000 }]);
    assert.equal((await act(id, "cancel", renter)).status, 409);
    const notices = notificationsResponseSchema.parse((await request(app).get("/v1/notifications").set("Cookie", owner)).body).items;
    assert.equal(notices.length, 2);
    assert.equal((await request(app).get("/v1/notifications").set("Cookie", other)).body.items.length, 0);
    assert.equal((await request(app).post(`/v1/notifications/${notices[0]!.id}/read`).set("Cookie", other).send({})).status, 404);
    for (let i = 0; i < 2; i++) assert.equal((await request(app).post(`/v1/notifications/${notices[0]!.id}/read`).set("Cookie", owner).send({})).status, 200);
  });

  test("decline credits FULL funded total to renter wallet exactly once, never a bank refund", async () => {
    await credit(10000);
    const row = await funded(input({ useBalance: true, expectedWalletAppliedOre: 10000, refundPreference: "wallet" }));
    assert.equal(row.fundingSource, "mixed"); assert.equal(creates[0]!.amountOre, 5000); assert.equal(await balance(1), 0);
    const results = await Promise.all([act(row.id, "decline"), act(row.id, "decline")]);
    assert.ok(results.every((r) => r.status === 200 && r.body.walletReturnedOre === 15000 && r.body.paymentStatus === "credited"));
    assert.equal(await balance(1), 15000); assert.equal(await balance(0), 0);
    assert.equal((await act(row.id, "approve")).status, 409);
    assert.deepEqual((await request(app).get(`/v1/listings/${listingId}/availability`)).body.blocked, []);
  });

  test("wallet is opt-in; a fully covered request never creates a zero-value Swish instruction", async () => {
    await credit(30000);
    const cash = await funded(); assert.equal(cash.walletAppliedOre, 0); assert.equal(await balance(1), 30000);
    const wallet = await funded(input({ startDate: date(4), endDate: date(4), useBalance: true, expectedWalletAppliedOre: 15000 }));
    assert.equal(wallet.status, "pending_approval"); assert.equal(wallet.paymentStatus, "paid"); assert.equal(wallet.fundingSource, "wallet");
    assert.equal(wallet.payment, null); assert.equal(wallet.swishAmountOre, 0); assert.equal(creates.length, 1); assert.equal(await balance(1), 15000);
  });

  test("wallet quote changes and parallel requests cannot overdraw or silently charge extra Swish", async () => {
    await credit(10000);
    const first = input({ useBalance: true, expectedWalletAppliedOre: 10000 });
    const second = input({ startDate: date(4), endDate: date(4), useBalance: true, expectedWalletAppliedOre: 10000 });
    const responses = await Promise.all([post(first), post(second)]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
    assert.equal(responses.find((r) => r.status === 409)!.body.error.code, "wallet_quote_changed");
    assert.equal(await balance(1), 0); assert.equal(creates.length, 1); assert.equal(creates[0]!.amountOre, 5000);
  });

  for (const action of ["decline", "cancel", "expire"] as const) for (const walletOre of [0, 10000, 15000])
    test(`default original-source ${action}, wallet ${walletOre}: restores only original sources exactly once`, async () => {
      if (walletOre) await credit(walletOre);
      const body = input(walletOre ? { useBalance: true, expectedWalletAppliedOre: walletOre } : {});
      const row = await funded(body);
      assert.equal(row.financialPolicyVersion, "original-source-v1"); assert.equal(row.refundPreference, "original");
      assert.equal(row.originalRefundOre, 0); assert.equal(row.ownerEarningsStatus, "not_started");
      if (action === "expire") {
        await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 second' WHERE id=$1", [row.id]);
        await Promise.all([payments.expireHolds(), payments.expireHolds(), act(row.id, "decline")]);
      } else {
        const outcomes = await Promise.all(Array.from({ length: 6 }, () => act(row.id, action, action === "cancel" ? renter : owner)));
        assert.ok(outcomes.every((r) => r.status === 200));
      }
      const returned = await advance(row.id);
      assert.equal(returned.status, action === "expire" ? "expired" : action === "decline" ? "declined" : "cancelled");
      assert.equal(returned.walletReturnedOre, walletOre); assert.equal(await balance(1), walletOre);
      assert.equal(returned.originalRefundOre, 15000 - walletOre);
      assert.equal(returned.refundStatus, walletOre < 15000 ? "simulated" : "not_needed");
      assert.equal(returned.paymentStatus, walletOre < 15000 ? "refunded" : "credited");
      assert.equal(returned.walletReturnedOre! + returned.originalRefundOre!, 15000);
      assert.equal(await balance(0), 0);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 0);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE kind='booking_refund'")).rows[0].n, walletOre ? 1 : 0);
      assert.equal(creates.length, walletOre < 15000 ? 1 : 0);
      assert.deepEqual((await request(app).get(`/v1/listings/${listingId}/availability`)).body.blocked, []);
    });

  for (const contender of ["owner decision", "new checkout"] as const)
    test(`expiry FK recheck cannot deadlock with a listing-locked ${contender}`, async () => {
      await credit(10000);
      const row = await funded(input({ useBalance: true, expectedWalletAppliedOre: 10000 }));
      await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 second' WHERE id=$1", [row.id]);
      const expiryPool = new pg.Pool({ connectionString: url!, max: 1, options: `-c search_path=${schema}`, statement_timeout: 10000 });
      const gate = await pool.connect();
      let expiry: Promise<unknown> | undefined;
      let competing: Promise<request.Response> | undefined;
      try {
        // Pause the real expiry after its first booking UPDATE and wallet refund,
        // before its second UPDATE rechecks the unchanged listing FK. No sleeps:
        // pg_blocking_pids proves each side reached the required lock barrier.
        await pool.query(`CREATE FUNCTION test_pause_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN PERFORM pg_advisory_xact_lock(hashtext(TG_TABLE_SCHEMA),1); RETURN NEW; END; $$;
          CREATE TRIGGER test_pause_expiry BEFORE UPDATE OF status ON demo_bookings
          FOR EACH ROW WHEN (NEW.status='expired') EXECUTE FUNCTION test_pause_expiry()`);
        const gatePid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid as number;
        const expiryPid = (await expiryPool.query("SELECT pg_backend_pid() pid")).rows[0].pid as number;
        await gate.query("SELECT pg_advisory_lock(hashtext(current_schema()),1)");
        const blockedQuery = async (blockerPid: number, query: string) => {
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            const waiting = await pool.query(`SELECT pid FROM pg_stat_activity
              WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid)) AND query=$2`, [blockerPid, query]);
            if (waiting.rowCount) return;
          }
          assert.fail(`Did not reach lock barrier: ${query}`);
        };
        // Attach rejection handling immediately: old locking may choose either
        // transaction as the deadlock victim when the barrier is released.
        expiry = new BookingPayments(expiryPool).expireHolds().then(() => undefined, (error: unknown) => error);
        await blockedQuery(gatePid, "UPDATE demo_bookings SET status='expired',payment_status=$2,wallet_returned_ore=$3 WHERE id=$1");
        competing = contender === "owner decision"
          ? act(row.id, "decline").then((response) => response)
          : post(input({ startDate: date(6), endDate: date(6), useBalance: true, expectedWalletAppliedOre: 10000 })).then((response) => response);
        await blockedQuery(expiryPid, contender === "owner decision"
          ? "SELECT * FROM demo_bookings WHERE id=$1 FOR UPDATE"
          : "INSERT INTO demo_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING");
        await gate.query("SELECT pg_advisory_unlock(hashtext(current_schema()),1)");
        const [expiryError, response] = await Promise.all([expiry, competing]);
        assert.equal(expiryError, undefined);
        assert.equal(response.status, contender === "owner decision" ? 409 : 200, JSON.stringify(response.body));
        const expired = bookingSchema.parse((await request(app).get(`/v1/bookings/${row.id}`).set("Cookie", renter)).body);
        assert.equal(expired.status, "expired"); assert.equal(expired.originalRefundOre, 5000); assert.equal(expired.walletReturnedOre, 10000);
        assert.equal(await balance(1), contender === "owner decision" ? 10000 : 0);
        assert.equal(await balance(0), 0);
        assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE booking_id=$1 AND kind='booking_refund'", [row.id])).rows[0].n, 1);
        assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications WHERE booking_id=$1 AND kind='request_expired'", [row.id])).rows[0].n, 1);
        assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 0);
      } finally {
        await gate.query("SELECT pg_advisory_unlock(hashtext(current_schema()),1)");
        gate.release();
        await Promise.allSettled([expiry, competing]);
        await expiryPool.end();
        await pool.query("DROP TRIGGER IF EXISTS test_pause_expiry ON demo_bookings; DROP FUNCTION IF EXISTS test_pause_expiry()");
      }
    });

  test("refund preference is snapshotted and part of idempotency, with no silent wallet opt-in", async () => {
    const body = input(); const row = await funded(body);
    assert.equal((await post({ ...body, refundPreference: "original" })).body.id, row.id);
    const changed = await post({ ...body, refundPreference: "wallet" });
    assert.equal(changed.status, 409); assert.equal(changed.body.error.code, "idempotency_conflict");
    await assert.rejects(pool.query("UPDATE demo_bookings SET refund_preference='wallet' WHERE id=$1", [row.id]), /immutable/);
    await assert.rejects(pool.query("UPDATE demo_bookings SET financial_policy_version='legacy-v1' WHERE id=$1", [row.id]), /immutable/);
    const walletBody = input({ startDate: date(5), endDate: date(5), refundPreference: "wallet" });
    const wallet = await funded(walletBody); assert.equal(wallet.refundPreference, "wallet");
    const { refundPreference: _choice, ...omitted } = walletBody;
    assert.equal((await post(omitted)).status, 409);
  });

  test("only an owner can complete a confirmed paid new-policy rental; pending earnings cannot be withdrawn", async () => {
    const row = await funded();
    assert.equal((await act(row.id, "complete")).status, 409);
    assert.equal((await act(row.id, "approve")).status, 200);
    assert.equal((await advance(row.id)).ownerEarningsStatus, "pending"); assert.equal(await balance(0), 0);
    assert.equal((await act(row.id, "complete", renter)).status, 403);
    assert.equal((await act(row.id, "complete", other)).status, 403);
    assert.equal((await request(app).post(`/v1/bookings/${row.id}/complete`).send({})).status, 401);
    assert.equal((await request(app).post(`/v1/bookings/${row.id}/complete`).set("Cookie", owner).send({ amountOre: 1 })).status, 400);
    const payout = await request(app).post("/v1/wallet/payouts").set("Cookie", owner).send({ requestId: randomUUID(), amountOre: 1 });
    assert.equal(payout.status, 409); assert.equal(payout.body.error.code, "insufficient_funds");
    swish = new SwishService(configuration, createSwishRepository(pool), provider); payments = new BookingPayments(pool, swish); app = makeApp();
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => act(row.id, "complete")));
    assert.ok(outcomes.every((r) => r.status === 200 && r.body.ownerCredited && r.body.ownerEarningsStatus === "available"));
    assert.equal(await balance(0), 12000); assert.equal(creates.length, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE kind='booking_income'")).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 1);
    await assert.rejects(pool.query("UPDATE demo_bookings SET completed_at=NULL WHERE id=$1", [row.id]), /immutable/);
  });

  test("legacy funded requests retain immediate owner credit and full wallet refunds", async () => {
    for (const [index, action] of ["approve", "decline"].entries()) {
      const id = randomUUID();
      await pool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
        status,payment_status,payment_environment,swish_amount_ore,payment_request_id,hold_expires_at,pricing_policy,owner_service_fee_ore)
        VALUES($1,$2,$3,$4,$5,$6,$6,1,150,150,'pending_approval','paid','mss',15000,$7,now()+interval '1 hour','owner20-v1',3000)`,
        [id, randomUUID(), listingId, SEED_USERS[1]!.id, SEED_USERS[0]!.id, date(20 + index), randomUUID()]);
      const response = await act(id, action!); assert.equal(response.status, 200);
      assert.equal(response.body.financialPolicyVersion, "legacy-v1"); assert.equal(response.body.originalRefundOre, 0);
      assert.equal((await act(id, "complete")).status, 409);
    }
    assert.equal(await balance(0), 12000); assert.equal(await balance(1), 15000);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 1);
  });

  test("omitted scenario means success; changing either scenario with the same request ID conflicts", async () => {
    const body = input(); const first = await post(body);
    assert.equal(first.status, 200); assert.equal(first.body.payment.scenario, "success");
    assert.equal((await post({ ...body, paymentScenario: "success" })).body.id, first.body.id);
    const changed = await post({ ...body, paymentScenario: "error" });
    assert.equal(changed.status, 409); assert.equal(changed.body.error.code, "idempotency_conflict");
    const errorBody = input({ startDate: date(5), endDate: date(5), paymentScenario: "error" });
    const second = await post(errorBody);
    assert.equal(second.status, 200); assert.equal(second.body.payment.scenario, "error");
    assert.equal((await post(errorBody)).body.id, second.body.id);
    const reverted = await post({ ...errorBody, paymentScenario: "success" });
    assert.equal(reverted.status, 409); assert.equal(reverted.body.error.code, "idempotency_conflict");
    const { paymentScenario: _scenario, ...omitted } = errorBody;
    assert.equal((await post(omitted)).status, 409);
    assert.equal(creates.length, 2);
  });

  test("durable error scenario survives an unsubmitted restart and ambiguous outcomes never recreate it", async () => {
    class PausedPayments extends BookingPayments { override async reconcile() {} }
    const body = input({ paymentScenario: "error" });
    const first = await post(body, renter, makeApp(new PausedPayments(pool, swish)));
    assert.equal(first.status, 200); assert.equal(first.body.payment, null); assert.equal(creates.length, 0);
    const persisted = (await pool.query("SELECT payment_request_id,payment_scenario FROM demo_bookings WHERE id=$1", [first.body.id])).rows[0];
    assert.equal(persisted.payment_scenario, "error");
    createResult = unknownResult(); getResult = unknownResult();
    await new BookingPayments(pool, swish).reconcileBatch();
    assert.equal(creates.length, 1); assert.equal(creates[0]!.requestId, persisted.payment_request_id); assert.equal(creates[0]!.scenario, "error");
    swish = new SwishService(configuration, createSwishRepository(pool), provider); payments = new BookingPayments(pool, swish); app = makeApp();
    const retried = await post(body); assert.equal(retried.body.id, first.body.id);
    const row = await advance(first.body.id);
    assert.equal(row.payment?.scenario, "error"); assert.equal(row.paymentStatus, "unknown");
    assert.equal(creates.length, 1); assert.equal(gets, 2);
  });

  for (const walletOre of [0, 10000]) test(`MSS error scenario with wallet ${walletOre} releases only reserved funds exactly once without owner notice, credit or fee`, async () => {
    if (walletOre) await credit(walletOre);
    const response = await post(input({ paymentScenario: "error", ...(walletOre ? { useBalance: true, expectedWalletAppliedOre: walletOre } : {}) }));
    assert.equal(response.status, 200); assert.equal(response.body.payment.scenario, "error");
    assert.equal(creates[0]!.scenario, "error"); assert.equal(creates[0]!.amountOre, 15000 - walletOre);
    assert.equal(await balance(1), 0);
    getResult = { ...created, status: "ERROR", errorCode: "RF07" };
    const row = await advance(response.body.id);
    assert.equal(row.status, "payment_failed"); assert.equal(row.paymentStatus, "failed"); assert.equal(row.walletReturnedOre, walletOre);
    await Promise.all([payments.reconcile(row.id), payments.reconcile(row.id), advance(row.id)]);
    assert.equal(await balance(1), walletOre); assert.equal(await balance(0), 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE kind='booking_release'")).rows[0].n, walletOre ? 1 : 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications")).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 0);
    assert.deepEqual((await request(app).get(`/v1/listings/${listingId}/availability`)).body.blocked, []);
    assert.equal((await act(row.id, "approve")).status, 409); assert.equal(creates.length, 1);
  });

  test("wallet-only error scenario is rejected before booking, debit, notice or MSS instruction", async () => {
    await credit(15000);
    const body = input({ paymentScenario: "error", useBalance: true, expectedWalletAppliedOre: 15000 });
    const rejected = await post(body);
    assert.equal(rejected.status, 400); assert.equal(rejected.body.error.code, "payment_scenario_requires_swish");
    assert.equal(await balance(1), 15000); assert.equal(creates.length, 0);
    for (const table of ["demo_bookings", "demo_notifications", "swish_transactions"])
      assert.equal((await pool.query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE kind='booking_reserve'")).rows[0].n, 0);
    const accepted = await post({ ...body, paymentScenario: "success" });
    assert.equal(accepted.status, 200); assert.equal(accepted.body.status, "pending_approval"); assert.equal(accepted.body.payment, null);
    assert.equal(creates.length, 0);
  });

  test("definitive payment ERROR returns only reserved wallet; UNKNOWN retains reservation and reconciliation, not dates", async () => {
    await credit(10000); createResult = unknownResult(); getResult = unknownResult();
    const body = input({ useBalance: true, expectedWalletAppliedOre: 10000 });
    const response = await post(body); const id = response.body.id;
    assert.equal(response.body.paymentStatus, "unknown");
    await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 day' WHERE id=$1", [id]);
    await payments.expireHolds();
    assert.equal((await advance(id)).status, "pending_payment"); assert.equal(await balance(1), 0);
    assert.deepEqual((await request(app).get(`/v1/listings/${listingId}/availability`)).body.blocked, []);
    assert.equal((await act(id, "cancel", renter)).status, 409);
    swish = new SwishService(configuration, createSwishRepository(pool), provider); payments = new BookingPayments(pool, swish); app = makeApp();
    assert.equal((await post(body)).body.id, id); assert.equal(creates.length, 1);
    getResult = { ...created, status: "ERROR", errorCode: "RF07" };
    const failed = await advance(id); assert.equal(failed.status, "payment_failed"); assert.equal(failed.walletReturnedOre, 10000); assert.equal(await balance(1), 10000);
    assert.deepEqual((await request(app).get(`/v1/listings/${listingId}/availability`)).body.blocked, []);
  });

  test("funded expiry and concurrent owner decision refund/credit at most once", async () => {
    const row = await funded(input({ refundPreference: "wallet" }));
    await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 second' WHERE id=$1", [row.id]);
    await Promise.all([payments.expireHolds(), payments.expireHolds(), act(row.id, "approve")]);
    const after = await advance(row.id);
    assert.equal(after.status, "expired"); assert.equal(after.walletReturnedOre, 15000);
    assert.equal(await balance(1), 15000); assert.equal(await balance(0), 0);
  });

  test("restart recovers unsubmitted durable requests; safely unsent expiry returns only wallet reservation", async () => {
    class PausedPayments extends BookingPayments { override async reconcile() {} }
    await credit(10000);
    const pausedApp = makeApp(new PausedPayments(pool, swish));
    const first = await post(input({ useBalance: true, expectedWalletAppliedOre: 10000, refundPreference: "wallet" }), renter, pausedApp);
    assert.equal(first.status, 200); assert.equal(creates.length, 0);
    await new BookingPayments(pool, swish).reconcileBatch(); assert.equal(creates.length, 1);
    await advance(first.body.id); await act(first.body.id, "decline");
    const second = await post(input({ startDate: date(6), endDate: date(6), useBalance: true, expectedWalletAppliedOre: 15000 }), renter, pausedApp);
    // After the previous decline the balance covers the total: already funded without Swish.
    assert.equal(second.body.fundingSource, "wallet");
    await pool.query("UPDATE demo_bookings SET hold_expires_at=now()-interval '1 second' WHERE id=$1", [second.body.id]);
    await payments.expireHolds(); assert.equal(await balance(1), 15000);
  });

  test("seed business day follows Stockholm while request validation stays UTC (fixed instants, no clock mutation)", async () => {
    const row = (await pool.query("SELECT (timestamptz '2026-11-27 23:30+00' AT TIME ZONE 'Europe/Stockholm')::date::text AS stockholm, (timestamptz '2026-11-27 23:30+00' AT TIME ZONE 'UTC')::date::text AS utc")).rows[0];
    assert.deepEqual(row, { stockholm: "2026-11-28", utc: "2026-11-27" });
    assert.equal(addDays(row.stockholm, 2), "2026-11-30"); assert.equal(addDays(row.utc, 2), "2026-11-29");
  });

  test("fictional booked days block same-day and partial overlaps before Swish or wallet debit; adjacent dates remain free", async () => {
    await pool.query("TRUNCATE demo_seed_batches");
    await seed(pool);
    const persisted = (await pool.query("SELECT anchor_date::text d FROM demo_seed_batches WHERE key=$1", [BOOKED_DAYS_BATCH])).rows[0].d as string;
    seedDay = (n: number) => addDays(persisted, n); // seed fixtures follow the database business day (Stockholm), not UTC
    const fixtures = (await pool.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
    assert.equal(fixtures.length, 20);
    assert.equal(new Set(fixtures.map((row) => row.listing_id)).size, 10);
    for (const row of fixtures) {
      assert.equal(row.status, "confirmed"); assert.equal(row.payment_status, "not_paid");
      assert.notEqual(row.renter_id, row.owner_id);
      assert.equal(row.payment_environment, null); assert.equal(row.payment_request_id, null);
      assert.equal(row.owner_credited_at, null); assert.equal(row.wallet_applied_ore, 0); assert.equal(row.swish_amount_ore, 0);
      assert.equal(row.hold_expires_at, null);
    }
    assert.equal(creates.length, 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries")).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications")).rows[0].n, 0);
    const availability = await request(app).get(`/v1/listings/${listingId}/availability`);
    assert.deepEqual(availability.body.blocked, [{ startDate: seedDay(3), endDate: seedDay(4) }, { startDate: seedDay(12), endDate: seedDay(13) }]);
    await credit(10000);
    for (const [start, end] of [[3, 3], [2, 3], [4, 5]]) {
      const response = await post(input({ startDate: seedDay(start!), endDate: seedDay(end!), useBalance: true, expectedWalletAppliedOre: 10000 }));
      assert.equal(response.status, 409); assert.equal(response.body.error.code, "dates_unavailable");
      assert.equal(creates.length, 0); assert.equal(await balance(1), 10000);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings")).rows[0].n, 20);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_wallet_entries WHERE amount_ore<0")).rows[0].n, 0);
    }
    assert.equal((await post(input({ startDate: seedDay(2), endDate: seedDay(2), useBalance: true, expectedWalletAppliedOre: 10000 }))).status, 200);
    assert.equal(creates.length, 1); assert.equal(await balance(1), 0);
    assert.equal((await post(input({ startDate: seedDay(5), endDate: seedDay(5) }))).status, 200);
    assert.equal(creates.length, 2);
  });

  test("one-shot seed skips user booking collisions and preserves dates, cancellations, credentials and activity on rerun", async () => {
    await pool.query("TRUNCATE demo_seed_batches");
    const anchor = (await pool.query("SELECT CURRENT_DATE::text d")).rows[0].d as string; seedDay = (n: number) => addDays(anchor, n);
    const userBooking = await post(input({ startDate: seedDay(3), endDate: seedDay(4) }));
    assert.equal(userBooking.status, 200);
    const originalUserBooking = (await pool.query("SELECT * FROM demo_bookings WHERE id=$1", [userBooking.body.id])).rows[0];
    await pool.query("UPDATE demo_users SET name='Fictional changed name',password_hash='unchanged-test-hash' WHERE id=$1", [SEED_USERS[2]!.id]);
    await credit(12345);
    const sessionsBefore = (await pool.query("SELECT * FROM demo_sessions ORDER BY token_hash")).rows;
    const walletBefore = (await pool.query("SELECT * FROM demo_wallet_entries ORDER BY id")).rows;
    await Promise.all([seed(pool), seed(pool)]);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings")).rows[0].n, 20); // 19 fixtures + original user booking.
    assert.equal((await pool.query("SELECT id FROM demo_bookings WHERE id=$1", [SEED_BOOKED_DAYS[0]!.id])).rowCount, 0);
    const batch = (await pool.query("SELECT anchor_date::text FROM demo_seed_batches WHERE key=$1", [BOOKED_DAYS_BATCH])).rows;
    assert.equal(batch[0].anchor_date, seedDay(0));
    assert.deepEqual((await pool.query("SELECT * FROM demo_bookings WHERE id=$1", [userBooking.body.id])).rows[0], originalUserBooking);
    assert.deepEqual((await pool.query("SELECT * FROM demo_sessions ORDER BY token_hash")).rows, sessionsBefore);
    assert.deepEqual((await pool.query("SELECT * FROM demo_wallet_entries ORDER BY id")).rows, walletBefore);
    const cancelledId = SEED_BOOKED_DAYS[1]!.id;
    await pool.query("UPDATE demo_bookings SET status='cancelled' WHERE id=$1", [cancelledId]);
    const beforeRerun = (await pool.query("SELECT * FROM demo_bookings ORDER BY id")).rows;
    // Simulate a deployment weeks later: completion, not today's date, gates insertion.
    await pool.query("UPDATE demo_seed_batches SET anchor_date=anchor_date-30 WHERE key=$1", [BOOKED_DAYS_BATCH]);
    await seed(pool);
    assert.deepEqual((await pool.query("SELECT * FROM demo_bookings ORDER BY id")).rows, beforeRerun);
    assert.deepEqual((await pool.query("SELECT name,password_hash FROM demo_users WHERE id=$1", [SEED_USERS[2]!.id])).rows[0], { name: "Fictional changed name", password_hash: "unchanged-test-hash" });
    assert.equal(creates.length, 1); assert.equal(await balance(1), 12345);
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_notifications")).rows[0].n, 0);
  });

  test("legacy confirmed unpaid bookings remain unpaid and cancellable", async () => {
    const id = randomUUID();
    await pool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,status)
      VALUES($1,$2,$3,$4,$5,$6,$6,1,150,150,'confirmed')`, [id, randomUUID(), listingId, SEED_USERS[1]!.id, SEED_USERS[0]!.id, date(2)]);
    const row = await advance(id); assert.equal(row.paymentStatus, "not_paid"); assert.equal(row.environment, null); assert.equal(row.payment, null);
    assert.equal(row.ownerCredited, false); assert.equal((await act(id, "cancel", renter)).body.status, "cancelled"); assert.equal(creates.length, 0);
  });
});
