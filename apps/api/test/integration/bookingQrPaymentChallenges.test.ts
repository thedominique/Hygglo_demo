import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import request from "supertest";
import { bookingPaymentChallengeMintSchema, bookingPaymentChallengeSchema, type SwishCreate } from "@demo/contracts";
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
import { unknownResult, type SwishProvider, type ProviderResult } from "../../src/swishProvider.ts";
import { configuration, created, paid } from "../swishFixtures.ts";

const url = process.env.TEST_DATABASE_URL;
describe("cross-device QR choice (isolated PostgreSQL, fake MSS only)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_booking_qr_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool; let pool: pg.Pool; let payments: BookingPayments; let swish: SwishService;
  let provider: SwishProvider; let app: ReturnType<typeof createApp>; let creates: SwishCreate[]; let gets: number; let createResult: ProviderResult; let getResult: ProviderResult;
  const listingId = SEED_LISTINGS[0]!.id; const ownerId = SEED_USERS[0]!.id; const renterId = SEED_USERS[1]!.id;
  const renter = `demo_session=${"2".repeat(64)}`; const owner = `demo_session=${"1".repeat(64)}`;
  const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const input = (extra: object = {}) => ({ listingId, startDate: day(2), endDate: day(2), requestId: randomUUID(), paymentFlow: "qr", ...extra });
  const makeApp = (service = payments) => createApp({ repository: createPgRepository(pool), swish, marketplace: { pool, payments: service }, corsOrigins: ["https://demo.example"], logError: (e) => assert.fail(String(e)) });
  const post = (body = input(), instance = app) => request(instance).post("/v1/bookings").set("Cookie", renter).set("X-Demo-Expected-User", renterId).send(body);
  const mint = (id: string, cookie = renter, expected: string = renterId) => request(app).post(`/v1/bookings/${id}/payment-challenge`).set("Cookie", cookie).set("X-Demo-Expected-User", expected).send({});
  const inspect = (token: string, instance = app) => request(instance).post("/v1/booking-payment-challenges/inspect").send({ token });
  const resolve = (token: string, scenario = "success", instance = app) => request(instance).post("/v1/booking-payment-challenges/resolve").send({ token, scenario });
  const act = (id: string, action: string, cookie = renter) => request(app).post(`/v1/bookings/${id}/${action}`).set("Cookie", cookie).send({});
  const credit = (amount: number) => bookingTransaction(pool, (tx) => postWalletEntry(tx, { userId: renterId, amountOre: amount, operationKey: `fixture:${randomUUID()}`, kind: "fixture" }));
  const balance = async () => Number((await pool.query("SELECT balance_ore FROM demo_wallets WHERE user_id=$1", [renterId])).rows[0]?.balance_ore ?? 0);
  const booking = async (id: string) => (await pool.query("SELECT * FROM demo_bookings WHERE id=$1", [id])).rows[0];
  const fresh = async (extra: object = {}) => {
    const body = input(extra); const result = await post(body); assert.equal(result.status, 200, JSON.stringify(result.body));
    const challenge = await mint(result.body.id); assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
    return { body, id: result.body.id as string, challenge: bookingPaymentChallengeMintSchema.parse(challenge.body) };
  };
  const advance = async (id: string) => {
    await pool.query("UPDATE demo_bookings SET next_reconcile_at=clock_timestamp()-interval '1 minute' WHERE id=$1", [id]);
    await pool.query("UPDATE swish_transactions SET last_refresh_at=NULL,created_at=clock_timestamp()-interval '20 seconds'");
    await payments.reconcile(id);
  };
  const waitBlocked = async (pid: number, count = 1) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const blocked = await pool.query(`WITH RECURSIVE blocked AS (
        SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))
        UNION SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid=ANY(pg_blocking_pids(a.pid)) WHERE a.datname=current_database())
        SELECT pid FROM blocked`, [pid]);
      if (blocked.rowCount !== null && blocked.rowCount >= count) return;
    }
    assert.fail("Did not reach deterministic PostgreSQL lock barrier");
  };
  const restoreSession = async () => pool.query(`INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')
    ON CONFLICT(token_hash) DO UPDATE SET user_id=EXCLUDED.user_id,expires_at=EXCLUDED.expires_at`, [hashToken("2".repeat(64)), renterId]);
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` }); await runMigrations(pool); await seed(pool);
    await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken("1".repeat(64)), ownerId]);
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  beforeEach(async () => {
    await pool.query("TRUNCATE demo_booking_bankid_orders,demo_booking_commissions,demo_wallet_entries,demo_wallet_payouts,demo_wallets,demo_notifications,demo_bookings,swish_transactions");
    await restoreSession(); creates = []; gets = 0; createResult = created; getResult = paid;
    provider = { create: async (body) => {
      creates.push(body); const row = (await pool.query("SELECT * FROM demo_bookings WHERE payment_request_id=$1", [body.requestId])).rows[0];
      assert.ok(row.payment_started_at); assert.equal(body.scenario, row.payment_choice ?? row.payment_scenario);
      // A separate connection can acquire the listing lock: provider work is not inside the business transaction.
      await pool.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [listingId]);
      return createResult;
    }, get: async () => { gets++; return getResult; } };
    swish = new SwishService(configuration, createSwishRepository(pool), provider); payments = new BookingPayments(pool, swish); app = makeApp();
  });

  test("unchosen QR survives GET/background/reload without provider work, stores only capability hashes and returns minimal metadata", async () => {
    const { id, challenge } = await fresh({ note: "Fictional private note" });
    const row = await booking(id); assert.equal(row.payment_started_at, null); assert.equal(row.payment_challenge_hash, hashToken(challenge.token));
    assert.notEqual(row.payment_challenge_hash, challenge.token); assert.equal(row.payment_challenge_session_hash, hashToken("2".repeat(64)));
    assert.ok(Date.parse(challenge.expiresAt) <= Date.now() + 600000);
    const restarted = new BookingPayments(pool, swish); await restarted.reconcileBatch(5); await restarted.reconcile(id);
    assert.equal((await request(makeApp(restarted)).get(`/v1/bookings/${id}`).set("Cookie", renter)).status, 200);
    const response = await inspect(challenge.token); assert.equal(response.status, 200); bookingPaymentChallengeSchema.parse(response.body);
    assert.deepEqual(Object.keys(response.body).sort(), ["amountOre", "expiresAt", "scenario", "status"]);
    assert.equal(response.body.status, "waiting"); assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(creates.length, 0); assert.equal(gets, 0);
  });
  for (const mutation of ["expiry", "logout"]) test(`accepted payment settles safely if ${mutation} occurs during provider IO, but capability reread returns no data`, async () => {
    const { id, challenge } = await fresh();
    let entered!: () => void; let release!: () => void;
    const started = new Promise<void>((done) => { entered = done; });
    const barrier = new Promise<void>((done) => { release = done; });
    provider.get = async () => { gets++; entered(); await barrier; return paid; };
    const pending = resolve(challenge.token).then((response) => response);
    try {
      await started;
      if (mutation === "expiry") await pool.query("UPDATE demo_bookings SET payment_challenge_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
      else await pool.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken("2".repeat(64))]);
      release();
      const response = await pending;
      assert.equal(response.status, 410); assert.equal(response.body.status, undefined);
      assert.equal((await booking(id)).status, "pending_approval");
      assert.equal(creates.length, 1); assert.equal(gets, 1);
    } finally { release(); await pending; }
  });
  test("in-flight simulation retains a durable 24-second lease and concurrent phone inspection never overlaps provider IO", async () => {
    const { id, challenge } = await fresh();
    let entered!: () => void; let release!: () => void;
    const started = new Promise<void>((done) => { entered = done; });
    const barrier = new Promise<void>((done) => { release = done; });
    provider.get = async () => { gets++; entered(); await barrier; return created; };
    const pending = resolve(challenge.token).then((response) => response);
    try {
      await started;
      const remaining = (await pool.query("SELECT extract(epoch FROM next_reconcile_at-clock_timestamp())::float AS seconds FROM demo_bookings WHERE id=$1", [id])).rows[0].seconds;
      assert.ok(remaining > 20, String(remaining));
      const secondSwish = new SwishService(configuration, createSwishRepository(pool), provider);
      const second = makeApp(new BookingPayments(pool, secondSwish));
      const concurrent = await Promise.all(Array.from({ length: 8 }, () => inspect(challenge.token, second)));
      assert.ok(concurrent.every((response) => response.status === 200 && response.body.status === "processing"));
      assert.equal(creates.length, 1); assert.equal(gets, 1);
      // Model a successor claim. Completion of this old worker must not shorten it.
      const successor = (await pool.query("UPDATE demo_bookings SET next_reconcile_at=clock_timestamp()+interval '60 seconds' WHERE id=$1 RETURNING next_reconcile_at::text AS claim", [id])).rows[0].claim;
      release(); await pending;
      assert.equal((await pool.query("SELECT next_reconcile_at::text AS claim FROM demo_bookings WHERE id=$1", [id])).rows[0].claim, successor);
    } finally { release(); await pending; }
  });
  test("ready provider result is verified during the explicit simulation request, without a reconciliation wait", async (t) => {
    const { id, challenge } = await fresh();
    const started = performance.now();
    const response = await resolve(challenge.token);
    t.diagnostic(`ready-provider resolve-to-paid: ${(performance.now() - started).toFixed(1)}ms, creates=${creates.length}, gets=${gets}`);
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "paid");
    assert.equal(creates.length, 1); assert.equal(gets, 1);
    assert.equal((await booking(id)).status, "pending_approval");
    assert.equal((await booking(id)).owner_credited_at, null);
  });
  for (const mutation of ["invalid", "expiry", "logout"]) test(`post-choice inspection rejects ${mutation} before provider reconciliation`, async () => {
    const { id, challenge } = await fresh();
    getResult = created;
    assert.equal((await resolve(challenge.token)).body.status, "processing");
    await pool.query("UPDATE demo_bookings SET next_reconcile_at=clock_timestamp() WHERE id=$1", [id]);
    if (mutation === "expiry") await pool.query("UPDATE demo_bookings SET payment_challenge_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
    if (mutation === "logout") await pool.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken("2".repeat(64))]);
    const calls = gets;
    assert.equal((await inspect(mutation === "invalid" ? "a".repeat(64) : challenge.token)).status, 410);
    assert.equal(gets, calls); assert.equal(creates.length, 1);
  });
  test("phone inspection alone verifies an eventually-ready provider in two seconds, without desktop, worker or clock manipulation", async (t) => {
    const { id, challenge } = await fresh();
    const started = performance.now();
    provider.get = async () => { gets++; return performance.now() - started >= 600 ? paid : created; };
    assert.equal((await resolve(challenge.token)).body.status, "processing");
    let response;
    do {
      await new Promise((done) => setTimeout(done, 500));
      response = await inspect(challenge.token);
      assert.equal(response.status, 200);
    } while (response.body.status === "processing" && performance.now() - started < 4000);
    const elapsed = performance.now() - started;
    t.diagnostic(`eventual-provider phone-only resolve-to-paid: ${elapsed.toFixed(1)}ms, creates=${creates.length}, gets=${gets}`);
    assert.equal(response.body.status, "paid"); assert.ok(elapsed < 4000);
    assert.equal(creates.length, 1); assert.equal(gets, 2);
    assert.equal((await booking(id)).status, "pending_approval");
  });
  test("only explicit anonymous POST chooses success; verified GET funds pending approval without owner credit or automatic approval", async () => {
    await credit(10000); const { id, challenge } = await fresh({ useBalance: true, expectedWalletAppliedOre: 10000 });
    for (const route of ["inspect", "resolve"]) assert.equal((await request(app).get(`/v1/booking-payment-challenges/${route}`).send({ token: challenge.token, scenario: "success" })).status, 404);
    getResult = created;
    assert.equal(creates.length, 0); const response = await resolve(challenge.token); assert.equal(response.status, 200); assert.equal(response.body.status, "processing");
    getResult = paid;
    assert.equal(creates.length, 1); assert.equal((await booking(id)).payment_status, "pending");
    await advance(id); const row = await booking(id); assert.equal(gets, 2); assert.equal(row.status, "pending_approval"); assert.equal(row.payment_status, "paid");
    assert.equal(row.owner_credited_at, null); assert.equal((await inspect(challenge.token)).body.status, "paid");
    assert.equal((await pool.query("SELECT count(*)::int n FROM demo_booking_commissions")).rows[0].n, 0); assert.equal(await balance(), 0);
  });
  test("phone error is passed to MSS, preserves original creation payload replay and returns reserved wallet only once", async () => {
    await credit(10000); const { body, id, challenge } = await fresh({ useBalance: true, expectedWalletAppliedOre: 10000 });
    getResult = created;
    assert.equal((await resolve(challenge.token, "error")).status, 200); assert.equal(creates[0]!.scenario, "error");
    const row = await booking(id); assert.equal(row.payment_scenario, "success"); assert.equal(row.payment_choice, "error");
    const replay = await post(body); assert.equal(replay.status, 200); assert.equal(replay.body.id, id); assert.equal(await balance(), 0);
    getResult = { status: "ERROR", paymentReference: null, errorCode: "TEST", errorMessage: "Fictional test failure" }; await advance(id);
    assert.equal((await booking(id)).status, "payment_failed"); assert.equal(await balance(), 10000);
    assert.equal((await resolve(challenge.token, "error")).status, 200); assert.equal((await resolve(challenge.token, "success")).status, 409);
    assert.equal(await balance(), 10000); assert.equal(creates.length, 1);
  });
  for (const opposite of [false, true]) test(`two API instances serialize ${opposite ? "opposite" : "same"} choices and only reserve one provider instruction`, async () => {
    const { id, challenge } = await fresh(); const secondSwish = new SwishService(configuration, createSwishRepository(pool), provider);
    const second = makeApp(new BookingPayments(pool, secondSwish));
    const gate = await pool.connect(); let first: Promise<request.Response> | undefined; let other: Promise<request.Response> | undefined;
    try {
      await gate.query("BEGIN"); await gate.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [listingId]);
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      first = resolve(challenge.token, "success").then((r) => r); await waitBlocked(pid);
      other = resolve(challenge.token, opposite ? "error" : "success", second).then((r) => r); await waitBlocked(pid, 2);
      await gate.query("COMMIT"); const responses = await Promise.all([first, other]);
      assert.deepEqual(responses.map((r) => r.status).sort(), opposite ? [200, 409] : [200, 200]);
      assert.equal(creates.length, 1); assert.equal((await booking(id)).payment_choice, "success");
    } finally { await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([first, other]); }
  });
  test("crash after committed choice before provider reservation restarts safely and cannot cancel or expire the durable submission", async () => {
    const { id, challenge } = await fresh();
    const noIO = new BookingPayments(pool, swish); noIO.reconcile = async () => undefined;
    assert.equal((await resolve(challenge.token, "error", makeApp(noIO))).status, 200); assert.equal(creates.length, 0);
    const row = await booking(id); assert.equal(row.payment_choice, "error"); assert.ok(row.payment_started_at);
    assert.equal((await act(id, "cancel")).status, 409);
    await pool.query("UPDATE demo_bookings SET hold_expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1", [id]);
    getResult = created;
    const restarted = new BookingPayments(pool, swish); await restarted.reconcileBatch(5); assert.equal(creates.length, 1); assert.equal(creates[0]!.scenario, "error");
    assert.equal((await booking(id)).status, "pending_payment");
  });
  test("unknown provider result never fabricates paid or resubmits on retries/restart", async () => {
    createResult = unknownResult(); getResult = unknownResult(); const { id, challenge } = await fresh();
    assert.equal((await resolve(challenge.token)).body.status, "unknown"); await advance(id); await advance(id);
    assert.equal((await resolve(challenge.token)).body.status, "unknown"); assert.equal(creates.length, 1); assert.equal((await booking(id)).payment_status, "unknown");
  });
  test("unselected cancelled request restores wallet once and rejects late choice without provider calls", async () => {
    await credit(10000); const { id, challenge } = await fresh({ useBalance: true, expectedWalletAppliedOre: 10000 });
    assert.equal((await act(id, "cancel")).status, 200); assert.equal((await inspect(challenge.token)).body.status, "cancelled");
    assert.equal((await resolve(challenge.token)).status, 410); await payments.reconcileBatch(); assert.equal(await balance(), 10000); assert.equal(creates.length, 0);
  });
  test("unselected hold expiry remains authoritative and restores wallet once", async () => {
    await credit(10000); const { id, challenge } = await fresh({ useBalance: true, expectedWalletAppliedOre: 10000 });
    await pool.query("UPDATE demo_bookings SET hold_expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1", [id]);
    assert.equal((await resolve(challenge.token)).status, 410); await payments.reconcileBatch(5); await payments.reconcileBatch(5);
    assert.equal((await booking(id)).status, "expired"); assert.equal(await balance(), 10000); assert.equal(creates.length, 0);
  });
  for (const mutation of ["expiry", "logout", "account"]) test(`choice rechecks ${mutation} after a deterministic listing lock wait`, async () => {
    const { id, challenge } = await fresh(); const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
    try {
      await gate.query("BEGIN"); await gate.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [listingId]);
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid; pending = resolve(challenge.token).then((r) => r); await waitBlocked(pid);
      if (mutation === "expiry") await gate.query("UPDATE demo_bookings SET payment_challenge_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
      else if (mutation === "logout") await gate.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken("2".repeat(64))]);
      else await gate.query("UPDATE demo_sessions SET user_id=$2 WHERE token_hash=$1", [hashToken("2".repeat(64)), SEED_USERS[2]!.id]);
      await gate.query("COMMIT"); assert.equal((await pending).status, 410); assert.equal((await booking(id)).payment_choice, null); assert.equal(creates.length, 0);
    } finally { await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]); }
  });
  test("wallet-only QR request funds immediately, no capability or provider call", async () => {
    await credit(15000); const response = await post(input({ useBalance: true, expectedWalletAppliedOre: 15000 }));
    assert.equal(response.status, 200); assert.equal(response.body.status, "pending_approval"); assert.equal(response.body.swishAmountOre, 0);
    assert.equal((await mint(response.body.id)).status, 409); assert.equal(creates.length, 0);
  });
  test("mint requires expected active renter and pending QR, remint invalidates only previous capability", async () => {
    const response = await post(); const id = response.body.id;
    assert.equal((await request(app).post(`/v1/bookings/${id}/payment-challenge`).set("Cookie", renter).send({})).status, 400);
    assert.equal((await mint(id, owner, ownerId)).status, 403); assert.equal((await mint(id, renter, ownerId)).status, 409);
    const first = await mint(id); const second = await mint(id); assert.equal(first.status, 200); assert.equal(second.status, 200);
    assert.notEqual(first.body.token, second.body.token); assert.equal((await inspect(first.body.token)).status, 410); assert.equal((await inspect(second.body.token)).status, 200);
    const direct = await post(input({ paymentFlow: undefined })); assert.equal(direct.status, 200); assert.equal((await mint(direct.body.id)).status, 409);
  });
  test("QR create requires expected user and rejects phone/provider choice; capability rejects query, foreign origin and invalid bodies", async () => {
    assert.equal((await request(app).post("/v1/bookings").set("Cookie", renter).send(input())).status, 400);
    assert.equal((await post(input({ phone: "0701234567" }))).status, 400); assert.equal((await post(input({ paymentScenario: "success" }))).status, 400);
    const { challenge } = await fresh();
    assert.equal((await request(app).post("/v1/booking-payment-challenges/inspect?token=forbidden").send({ token: challenge.token })).status, 400);
    assert.equal((await request(app).post("/v1/booking-payment-challenges/resolve").set("Origin", "https://other.example").send({ token: challenge.token, scenario: "success" })).status, 403);
    assert.equal((await request(app).post("/v1/booking-payment-challenges/resolve").send({ token: challenge.token })).status, 400);
    assert.equal((await inspect("a".repeat(64))).status, 410); assert.equal(creates.length, 0);
  });
  test("replacement QR retains original-source refund policy and replay after phone error", async () => {
    const original = await post(input({ paymentFlow: undefined })); await advance(original.body.id);
    const replacement = input({ startDate: day(3), endDate: day(3) });
    const replace = () => request(app).post(`/v1/bookings/${original.body.id}/replace`).set("Cookie", renter).set("X-Demo-Expected-User", renterId).send({ request: replacement, expectedTotalOre: 15000 });
    const response = await replace(); assert.equal(response.status, 200, JSON.stringify(response.body)); assert.equal(response.body.paymentFlow, "qr");
    assert.equal((await booking(original.body.id)).original_refund_ore, 15000); assert.equal(await balance(), 0);
    const challenge = await mint(response.body.id); assert.equal(challenge.status, 200); assert.equal((await resolve(challenge.body.token, "error")).status, 200);
    const retry = await replace(); assert.equal(retry.status, 200, JSON.stringify(retry.body)); assert.equal(retry.body.id, response.body.id);
    assert.equal(creates.length, 2); assert.equal(creates[1]!.scenario, "error");
  });
  test("bounded anonymous limiter rejects before database work and separates inspection from writes", async () => {
    const { id, challenge } = await fresh();
    for (let n = 0; n < 300; n++) assert.equal((await inspect(challenge.token)).status, 200);
    const before = await booking(id); assert.equal((await inspect(challenge.token)).status, 429);
    assert.deepEqual(await booking(id), before); assert.equal(creates.length, 0); assert.equal((await resolve(challenge.token)).status, 200);
  });
  test("write limiter returns429 with no choice/provider/funding effect", async () => {
    const { id, challenge } = await fresh();
    // Mint used one write allowance; failed capabilities consume the rest, without touching this booking.
    for (let n = 0; n < 59; n++) assert.equal((await resolve("a".repeat(64))).status, 410);
    const before = await booking(id); const response = await resolve(challenge.token);
    assert.equal(response.status, 429); assert.equal(response.headers["retry-after"], "60"); assert.deepEqual(await booking(id), before);
    assert.equal(creates.length, 0); assert.equal((await inspect(challenge.token)).status, 200);
  });
  for (const operation of ["create", "replace"]) test(`QR ${operation} rechecks logout after final wallet lock wait without financial effects`, async () => {
    await credit(10000);
    let originalId: string | undefined;
    if (operation === "replace") { const response = await post(input({ paymentFlow: undefined })); originalId = response.body.id; await advance(originalId!); }
    const before = await pool.query("SELECT * FROM demo_wallet_entries ORDER BY id"); const beforeBalance = await balance(); const providerCalls = creates.length;
    const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
    try {
      await gate.query("BEGIN"); await gate.query("SELECT user_id FROM demo_wallets WHERE user_id=$1 FOR UPDATE", [renterId]);
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      const body = input({ useBalance: true, expectedWalletAppliedOre: 10000 });
      pending = (operation === "create" ? post(body) : request(app).post(`/v1/bookings/${originalId}/replace`).set("Cookie", renter).set("X-Demo-Expected-User", renterId).send({ request: body, expectedTotalOre: 15000 })).then((r) => r);
      await waitBlocked(pid); await gate.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken("2".repeat(64))]); await gate.query("COMMIT");
      assert.equal((await pending).status, 401); assert.equal(await balance(), beforeBalance); assert.equal(creates.length, providerCalls);
      assert.deepEqual((await pool.query("SELECT * FROM demo_wallet_entries ORDER BY id")).rows, before.rows);
      if (originalId) assert.equal((await booking(originalId)).status, "pending_approval");
    } finally { await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]); }
  });
  for (const mutation of ["expiry", "logout"]) test(`mint rechecks ${mutation} after booking lock wait`, async () => {
    const response = await post(); const id = response.body.id; const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
    try {
      await gate.query("BEGIN"); await gate.query("SELECT id FROM demo_bookings WHERE id=$1 FOR UPDATE", [id]);
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid; pending = mint(id).then((r) => r); await waitBlocked(pid);
      if (mutation === "expiry") await gate.query("UPDATE demo_bookings SET hold_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
      else await gate.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken("2".repeat(64))]);
      await gate.query("COMMIT"); assert.equal((await pending).status, mutation === "expiry" ? 410 : 401);
      assert.equal((await booking(id)).payment_challenge_hash, null); assert.equal(creates.length, 0);
    } finally { await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]); }
  });
  test("choice rechecks expiry after booking lock wait and database enforces immutable chosen scenario and flow", async () => {
    const { id, challenge } = await fresh(); const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
    try {
      await gate.query("BEGIN"); await gate.query("SELECT id FROM demo_bookings WHERE id=$1 FOR UPDATE", [id]);
      const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid; pending = resolve(challenge.token).then((r) => r); await waitBlocked(pid);
      await gate.query("UPDATE demo_bookings SET payment_challenge_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
      await gate.query("COMMIT"); assert.equal((await pending).status, 410); assert.equal((await booking(id)).payment_choice, null); assert.equal(creates.length, 0);
    } finally { await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]); }
    const next = await mint(id); assert.equal(next.status, 200); assert.equal((await resolve(next.body.token, "error")).status, 200);
    await assert.rejects(pool.query("UPDATE demo_bookings SET payment_choice='success' WHERE id=$1", [id]), /immutable/);
    await assert.rejects(pool.query("UPDATE demo_bookings SET payment_flow='direct' WHERE id=$1", [id]), /immutable/);
    await assert.rejects(pool.query("UPDATE demo_bookings SET payment_scenario='error' WHERE id=$1", [id]), /immutable/);
  });
});
