import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import request from "supertest";
import { bookingPaymentChallengeSchema, bookingPaymentBankidStartResponseSchema, bookingPaymentChallengeInspectSchema,
  bookingPaymentChallengeResolveSchema, bookingPaymentBankidCollectSchema, bookingPaymentBankidStartSchema } from "@demo/contracts";
import { createApp } from "../../src/app.ts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_LISTINGS, SEED_USERS } from "../../src/db/seed.ts";
import { createPgRepository } from "../../src/pgRepository.ts";
import { hashToken } from "../../src/auth.ts";
import { BookingPayments } from "../../src/bookingPayments.ts";
import { createSwishRepository } from "../../src/swishRepository.ts";
import { SwishService } from "../../src/swish.ts";
import { BankidTestGate, bankidBrowserCookie, BankidTestError } from "../../src/bankidTest.ts";
import { bankidIdentityDigest, type BankidTestSettings } from "../../src/bankidTestConfig.ts";
import type { BankidTestProvider, BankidCollect } from "../../src/bankidTestProvider.ts";
import { configuration, created, paid } from "../swishFixtures.ts";
const url = process.env.TEST_DATABASE_URL;
const token = "a".repeat(64); const returnNonce = "b".repeat(64);
test("BankID capability contract accepts exactly one credential and no browser-controlled proof", () => {
  for (const schema of [bookingPaymentChallengeInspectSchema, bookingPaymentBankidCollectSchema]) {
    assert.ok(schema.safeParse({ token }).success); assert.ok(schema.safeParse({ returnNonce }).success);
    for (const body of [{}, { token, returnNonce }, { token, orderRef: randomUUID() }, { returnNonce, verified: true }]) assert.equal(schema.safeParse(body).success, false);
  }
  assert.equal(bookingPaymentBankidStartSchema.safeParse({ returnNonce }).success, false);
  assert.ok(bookingPaymentChallengeResolveSchema.safeParse({ returnNonce, scenario: "success" }).success);
  assert.equal(bookingPaymentChallengeResolveSchema.safeParse({ token, returnNonce, scenario: "error" }).success, false);
  assert.equal(bookingPaymentBankidStartResponseSchema.safeParse({ amountOre: 100, expiresAt: new Date().toISOString(), status: "waiting", scenario: null, autoStartUrl: "https://app.bankid.com/?autostarttoken=x&redirect=https://evil.example" }).success, false);
});
test("binding cookie is case-sensitive, singleton, lowercase64hex", () => {
  assert.equal(bankidBrowserCookie(`other=x; __Host-demo_bankid=${token}`), token);
  assert.equal(bankidBrowserCookie(`__host-demo_bankid=${token}`), null);
  for (const cookie of [`__Host-demo_bankid=${token}; __Host-demo_bankid=${token}`, "__Host-demo_bankid=bad", `__Host-demo_bankid=${"A".repeat(64)}`]) assert.throws(() => bankidBrowserCookie(cookie), BankidTestError);
});
describe("optional BankID TEST gate (isolated PostgreSQL, fake providers only)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_bankid_${randomBytes(6).toString("hex")}`;
  const listingId = SEED_LISTINGS[0]!.id; const renterId = SEED_USERS[1]!.id;
  const renter = `demo_session=${"2".repeat(64)}`;
  const apiKey = "fictional-test-api-key-".repeat(3); const ip = "203.0.113.1";
  const pn = "190001010001"; const key = Buffer.alloc(32, 7);
  const expected = bankidIdentityDigest(key, pn)!;
  const settings: BankidTestSettings = { pfx: Buffer.alloc(0), passphrase: "", ca: "", publicOrigin: "https://demo.example", identityHmacKey: key, links: new Map([[renterId, expected]]), apiKey };
  let admin: pg.Pool; let pool: pg.Pool; let app: ReturnType<typeof createApp>; let payments: BookingPayments; let gate: BankidTestGate;
  let provider: BankidTestProvider; let authCalls: number; let collectCalls: number; let cancelCalls: number; let moneyCalls: number; let nonce: string;
  let collectResult: BankidCollect; let currentRef: string;
  const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const input = (extra: object = {}) => ({ listingId, startDate: day(2), endDate: day(2), requestId: randomUUID(), paymentFlow: "qr", paymentIdentity: "bankid-test", ...extra });
  const makeApp = (identity: BankidTestGate | undefined = gate, service = payments) => createApp({ repository: createPgRepository(pool), marketplace: { pool, payments: service, bankid: identity }, corsOrigins: ["https://demo.example"], logError: (error) => assert.fail(String(error)) });
  const post = (body: object = input(), instance = app) => request(instance).post("/v1/bookings").set("Cookie", renter).set("X-Demo-Expected-User", renterId).send(body);
  const mint = (id: string) => request(app).post(`/v1/bookings/${id}/payment-challenge`).set("Cookie", renter).set("X-Demo-Expected-User", renterId).send({});
  const cancelPayment = (id: string) => request(app).post(`/v1/bookings/${id}/cancel-payment`).set("Cookie", renter).set("X-Demo-Expected-User", renterId).send({});
  const call = (action: string, body: object, cookie?: string, instance = app) => {
    const req = request(instance).post(`/v1/booking-payment-challenges/${action}`).set("X-Demo-Api-Key", apiKey).set("X-Demo-BankID-Client-IP", ip);
    if (cookie) req.set("Cookie", cookie); return req.send(body);
  };
  const booking = async (id: string) => (await pool.query("SELECT * FROM demo_bookings WHERE id=$1", [id])).rows[0];
  const fresh = async () => {
    const body = input(); const result = await post(body); assert.equal(result.status, 200, JSON.stringify(result.body));
    const minted = await mint(result.body.id); assert.equal(minted.status, 200, JSON.stringify(minted.body));
    return { id: result.body.id as string, token: minted.body.token as string, body };
  };
  const start = async (value: string) => {
    const response = await call("bankid/start", { token: value }); assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.ok(bookingPaymentBankidStartResponseSchema.safeParse(response.body).success);
    const cookie = String(response.headers["set-cookie"]?.[0]).split(";")[0]!;
    assert.match(cookie, /^__Host-demo_bankid=[a-f0-9]{64}$/);
    return { response, cookie };
  };
  const verified = async () => {
    const row = await fresh(); const { cookie } = await start(row.token);
    const result = await call("bankid/collect", { token: row.token }, cookie); assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.identity.status, "verified"); return { ...row, cookie };
  };
  const latch = () => { let release!: () => void; const promise = new Promise<void>((done) => { release = done; }); return { promise, release }; };
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` }); await runMigrations(pool); await seed(pool);
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  beforeEach(async () => {
    await pool.query("TRUNCATE demo_booking_bankid_orders,demo_booking_commissions,demo_wallet_entries,demo_wallet_payouts,demo_wallets,demo_notifications,demo_bookings,swish_transactions");
    await pool.query("UPDATE demo_users SET deleted_at=NULL WHERE id=$1", [renterId]);
    await pool.query(`INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day') ON CONFLICT(token_hash) DO UPDATE SET expires_at=EXCLUDED.expires_at`, [hashToken("2".repeat(64)), renterId]);
    authCalls = 0; collectCalls = 0; cancelCalls = 0; moneyCalls = 0; nonce = ""; currentRef = randomUUID();
    collectResult = { orderRef: currentRef, status: "complete", personalNumber: pn, deviceIp: ip };
    provider = { auth: async (address, returnUrl) => {
      authCalls++; assert.equal(address, ip); assert.match(returnUrl, /^https:\/\/demo\.example\/pay#bankidNonce=[a-f0-9]{64}$/); nonce = returnUrl.split("=")[1]!;
      const intent = (await pool.query("SELECT * FROM demo_booking_bankid_orders")).rows[0]; assert.equal(intent.status, "starting");
      const tx = await pool.connect(); try { await tx.query("BEGIN"); await tx.query("SET LOCAL lock_timeout='100ms'"); await tx.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [listingId]); } finally { await tx.query("ROLLBACK"); tx.release(); }
      return { orderRef: currentRef, autoStartToken: "fictional-token" };
    }, collect: async () => { collectCalls++; return collectResult; }, cancel: async () => { cancelCalls++; } };
    gate = new BankidTestGate(settings, provider);
    const swish = new SwishService(configuration, createSwishRepository(pool), { create: async () => { moneyCalls++; return created; }, get: async () => paid });
    payments = new BookingPayments(pool, swish); app = makeApp();
  });
  test("availability authenticated-only; opt-in snapshot and idempotency immutable; missing mapping rejects without mutations", async () => {
    const publicResult = await request(app).get(`/v1/listings/${listingId}/availability`); assert.equal(publicResult.body.bankidTestAvailable, undefined);
    const available = await request(app).get(`/v1/listings/${listingId}/availability`).set("Cookie", renter); assert.equal(available.body.bankidTestAvailable, true);
    const row = await fresh(); assert.equal((await booking(row.id)).payment_identity_expected_digest, expected);
    assert.equal((await post(row.body)).body.id, row.id);
    assert.equal((await post({ ...row.body, paymentIdentity: undefined })).status, 409);
    const unlinked = makeApp(new BankidTestGate({ ...settings, links: new Map() }, provider));
    assert.equal((await post(input(), unlinked)).status, 503);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_bookings")).rows[0].n, 1);
    assert.equal(authCalls, 0); assert.equal(moneyCalls, 0);
  });
  test("explicit identity rejects direct/wallet; zero config preserves legacy QR and direct", async () => {
    for (const extra of [{ paymentFlow: undefined }, { useBalance: true, expectedWalletAppliedOre: 0 }]) assert.equal((await post(input(extra))).status, 400);
    const legacy = createApp({ repository: createPgRepository(pool), marketplace: { pool, payments } });
    assert.equal((await post(input(), legacy)).status, 503);
    const qr = await post(input({ paymentIdentity: undefined }), legacy); assert.equal(qr.status, 200); assert.equal(qr.body.paymentIdentity, undefined);
    const minted = await mint(qr.body.id); assert.equal((await call("resolve", { token: minted.body.token, scenario: "success" }, undefined, legacy)).status, 200);
    assert.equal(moneyCalls, 1);
    const direct = await post(input({ paymentIdentity: undefined, paymentFlow: undefined }), legacy); assert.equal(direct.status, 200); assert.equal(moneyCalls, 2);
  });
  test("inspect/GET never start orders; both financial choices blocked before identification", async () => {
    const row = await fresh();
    assert.equal((await call("inspect", { token: row.token })).body.identity.status, "required");
    await request(app).get(`/v1/bookings/${row.id}`).set("Cookie", renter); await payments.reconcileBatch();
    for (const scenario of ["success", "error"]) assert.equal((await call("resolve", { token: row.token, scenario })).status, 409);
    assert.equal(authCalls, 0); assert.equal(moneyCalls, 0); assert.equal((await booking(row.id)).payment_started_at, null);
  });
  test("start is persistent before network, duplicate start never resubmits, unknown start cannot retry auth", async () => {
    const row = await fresh(); const { cookie, response } = await start(row.token);
    assert.equal(response.body.identity.status, "pending"); assert.equal(response.body.autoStartUrl, "https://app.bankid.com/?autostarttoken=fictional-token");
    const again = await call("bankid/start", { token: row.token }, cookie); assert.equal(again.status, 200); assert.equal(again.body.autoStartUrl, null);
    assert.equal((await call("bankid/start", { token: row.token })).status, 403); assert.equal(authCalls, 1);
    const second = await fresh(); provider.auth = async () => { authCalls++; throw new Error("lost reply"); };
    const unknown = await start(second.token); assert.equal(unknown.response.body.identity.status, "unknown");
    assert.equal((await call("bankid/start", { token: second.token }, unknown.cookie)).body.identity.status, "unknown");
    assert.equal((await call("bankid/collect", { token: second.token }, unknown.cookie)).body.identity.status, "unknown");
    assert.equal(authCalls, 2); assert.equal(collectCalls, 0);
  });
  test("concurrent start uses one intent and one auth; no cookie rebinding", async () => {
    const row = await fresh(); const entered = latch(); const release = latch(); const original = provider.auth;
    provider.auth = async (...args) => { entered.release(); await release.promise; return original(...args); };
    const first = call("bankid/start", { token: row.token }).then((result) => result);
    await entered.promise;
    assert.equal((await call("bankid/start", { token: row.token })).status, 403);
    release.release(); assert.equal((await first).status, 200); assert.equal(authCalls, 1);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_booking_bankid_orders")).rows[0].n, 1);
  });
  test("nonce is hash-at-rest cookie-bound replay credential, never identity proof", async () => {
    const row = await fresh(); const { cookie } = await start(row.token); const order = (await pool.query("SELECT * FROM demo_booking_bankid_orders")).rows[0];
    assert.equal(order.return_nonce_hash, hashToken(nonce)); assert.ok(!JSON.stringify(order).includes(nonce));
    assert.equal((await call("inspect", { returnNonce: nonce })).status, 403);
    assert.equal((await call("inspect", { returnNonce: nonce }, `__Host-demo_bankid=${"f".repeat(64)}`)).status, 403);
    assert.equal((await call("resolve", { returnNonce: nonce, scenario: "success" }, cookie)).status, 409);
    assert.equal((await call("inspect", { token: row.token, returnNonce: nonce }, cookie)).status, 400);
    const verifiedResponse = await call("bankid/collect", { returnNonce: nonce }, cookie); assert.equal(verifiedResponse.body.identity.status, "verified");
    assert.ok(bookingPaymentChallengeSchema.safeParse(verifiedResponse.body).success);
    assert.equal((await call("resolve", { returnNonce: nonce, scenario: "success" }, cookie)).status, 200);
    assert.equal((await call("resolve", { returnNonce: nonce, scenario: "success" }, cookie)).status, 200);
    assert.equal((await call("resolve", { returnNonce: nonce, scenario: "error" }, cookie)).status, 409); assert.equal(moneyCalls, 1);
    const stored = await booking(row.id); assert.ok(stored.payment_identity_used_at); assert.equal(stored.payment_identity_order_id, order.id);
  });
  test("missing/forged trusted hop, forwarding lists and duplicate binding cookies fail closed", async () => {
    const row = await fresh();
    assert.equal((await request(app).post("/v1/booking-payment-challenges/bankid/start").send({ token: row.token })).status, 403);
    assert.equal((await request(app).post("/v1/booking-payment-challenges/bankid/start").set("X-Demo-Api-Key", apiKey).set("X-Demo-BankID-Client-IP", "203.0.113.1, 203.0.113.2").send({ token: row.token })).status, 403);
    const { cookie } = await start(row.token);
    assert.equal((await call("bankid/collect", { token: row.token }, `${cookie}; ${cookie}`)).status, 403);
    assert.equal((await call("bankid/collect", { token: row.token })).status, 403); assert.equal(collectCalls, 0);
  });
  test("collect lease persists across two API instances and completion reveals no identity data", async () => {
    const row = await fresh(); const { cookie } = await start(row.token); const entered = latch(); const release = latch();
    provider.collect = async () => { collectCalls++; entered.release(); await release.promise; return collectResult; };
    const first = call("bankid/collect", { token: row.token }, cookie).then((result) => result);
    await entered.promise;
    // Advance only the two-second poll throttle; the first provider call is STILL in flight.
    await pool.query("UPDATE demo_booking_bankid_orders SET next_collect_at=clock_timestamp()-interval '1 second'");
    const other = makeApp(new BankidTestGate(settings, provider));
    const duplicate = await call("bankid/collect", { token: row.token }, cookie, other); assert.equal(duplicate.status, 200); assert.equal(duplicate.body.identity.status, "pending");
    release.release(); const completed = await first; assert.equal(completed.body.identity.status, "verified"); assert.equal(collectCalls, 1);
    assert.ok(!JSON.stringify(completed.body).includes(pn));
    const persisted = JSON.stringify((await pool.query("SELECT row_to_json(o) AS data FROM demo_booking_bankid_orders o")).rows); assert.ok(!persisted.includes(pn)); assert.ok(!persisted.includes("personalNumber"));
  });
  for (const mismatch of ["identity", "device", "order"] as const) test(`${mismatch} mismatch cannot unlock either simulator choice`, async () => {
    const row = await fresh(); const { cookie } = await start(row.token);
    collectResult = { orderRef: mismatch === "order" ? randomUUID() : currentRef, status: "complete", personalNumber: mismatch === "identity" ? "190001010002" : pn, deviceIp: mismatch === "device" ? "203.0.113.2" : ip };
    const result = await call("bankid/collect", { token: row.token }, cookie);
    assert.equal(result.body.identity.status, mismatch === "order" ? "unknown" : "failed");
    if (mismatch !== "order") assert.equal(result.body.identity.hint, `${mismatch}_mismatch`);
    for (const scenario of ["success", "error"]) assert.equal((await call("resolve", { token: row.token, scenario }, cookie)).status, 409);
    assert.equal(moneyCalls, 0);
  });
  for (const revoke of ["remint", "logout", "expiry", "cancel", "deleted", "checkout_cancel"] as const) test(`late completion after ${revoke} cannot verify/fund`, async () => {
    const row = await fresh(); const { cookie } = await start(row.token); const entered = latch(); const release = latch();
    provider.collect = async () => { collectCalls++; entered.release(); await release.promise; return collectResult; };
    const pending = call("bankid/collect", { token: row.token }, cookie).then((result) => result); await entered.promise;
    if (revoke === "remint") assert.equal((await mint(row.id)).status, 200);
    if (revoke === "logout") await pool.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken("2".repeat(64))]);
    if (revoke === "deleted") await pool.query("UPDATE demo_users SET deleted_at=clock_timestamp() WHERE id=$1", [renterId]);
    if (revoke === "expiry") await pool.query("UPDATE demo_bookings SET hold_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [row.id]);
    if (revoke === "cancel") assert.equal((await call("bankid/cancel", { token: row.token }, cookie)).status, 200);
    if (revoke === "checkout_cancel") assert.equal((await cancelPayment(row.id)).status, 200);
    release.release(); const result = await pending; assert.equal(result.status, revoke === "cancel" ? 200 : 410);
    const order = (await pool.query("SELECT * FROM demo_booking_bankid_orders")).rows[0]; assert.notEqual(order.status, "verified");
    assert.equal((await booking(row.id)).payment_identity_used_at, null); assert.equal(moneyCalls, 0);
  });
  test("accepted proof survives logout/hold expiry for outbox settlement, no later identity dependence", async () => {
    const row = await verified(); const original = payments.reconcile.bind(payments);
    payments.reconcile = async () => undefined;
    assert.equal((await call("resolve", { token: row.token, scenario: "success" }, row.cookie)).status, 200);
    assert.equal(moneyCalls, 0);
    await pool.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken("2".repeat(64))]);
    await pool.query("UPDATE demo_bookings SET hold_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [row.id]);
    await original(row.id); assert.equal(moneyCalls, 1);
    await pool.query("UPDATE demo_bookings SET next_reconcile_at=clock_timestamp() WHERE id=$1", [row.id]);
    await original(row.id); assert.equal((await booking(row.id)).payment_status, "paid");
  });
  test("SQL reconciliation defense refuses forged financial choice without accepted identity proof", async () => {
    const row = await fresh(); await assert.rejects(pool.query("UPDATE demo_bookings SET payment_choice='success' WHERE id=$1", [row.id]), /requires accepted proof/);
    await payments.reconcile(row.id); await payments.reconcileBatch(); assert.equal(moneyCalls, 0); assert.equal((await booking(row.id)).payment_started_at, null);
  });
  test("replacement requires fresh opt-in proof and compares identity idempotency", async () => {
    const original = await verified(); await call("resolve", { token: original.token, scenario: "success" }, original.cookie);
    await pool.query("UPDATE demo_bookings SET next_reconcile_at=clock_timestamp() WHERE id=$1", [original.id]); await payments.reconcile(original.id);
    const body = { request: input(), expectedTotalOre: 15000 };
    const replace = (value: object = body) => request(app).post(`/v1/bookings/${original.id}/replace`).set("Cookie", renter).set("X-Demo-Expected-User", renterId).send(value);
    const child = await replace(); assert.equal(child.status, 200, JSON.stringify(child.body)); assert.equal(child.body.paymentIdentity, "bankid-test");
    assert.equal((await booking(child.body.id)).payment_identity_used_at, null); assert.equal((await booking(child.body.id)).payment_identity_order_id, null);
    assert.equal((await replace()).body.id, child.body.id);
    assert.equal((await replace({ ...body, request: { ...body.request, paymentIdentity: undefined } })).status, 409);
    const minted = await mint(child.body.id);
    assert.equal((await call("resolve", { token: minted.body.token, scenario: "success" }, original.cookie)).status, 409);
    assert.equal(moneyCalls, 1);
  });
  test("database enforces immutable opt-in, expected digest and accepted proof", async () => {
    const row = await verified();
    await assert.rejects(pool.query("UPDATE demo_bookings SET payment_identity='none' WHERE id=$1", [row.id]), /snapshot is immutable/);
    await assert.rejects(pool.query("UPDATE demo_bookings SET payment_identity_expected_digest=$2 WHERE id=$1", [row.id, "f".repeat(64)]), /snapshot is immutable/);
    await call("resolve", { token: row.token, scenario: "success" }, row.cookie);
    const accepted = await booking(row.id); assert.ok(accepted.payment_identity_used_at);
    await assert.rejects(pool.query("UPDATE demo_bookings SET payment_identity_used_at=NULL,payment_identity_order_id=NULL WHERE id=$1", [row.id]), /proof is immutable/);
    await assert.rejects(pool.query("UPDATE demo_bookings SET payment_identity_used_at=clock_timestamp() WHERE id=$1", [row.id]), /proof is immutable/);
    assert.equal((await booking(row.id)).payment_identity_order_id, accepted.payment_identity_order_id);
  });
  test("cancel-payment requires exact account pin and cancels only its renter's unsent checkout idempotently", async () => {
    const row = await fresh();
    const bare = () => request(app).post(`/v1/bookings/${row.id}/cancel-payment`).set("Cookie", renter);
    assert.equal((await bare().send({})).status, 400);
    assert.equal((await bare().set("X-Demo-Expected-User", SEED_USERS[0]!.id).send({})).status, 409);
    assert.equal((await bare().set("X-Demo-Expected-User", renterId).send({ bookingId: row.id })).status, 400);
    assert.equal((await booking(row.id)).status, "pending_payment");
    const cancelled = await cancelPayment(row.id); assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body)); assert.equal(cancelled.body.status, "cancelled");
    assert.equal((await cancelPayment(row.id)).status, 200);
    assert.equal((await call("resolve", { token: row.token, scenario: "success" })).status, 410);
    assert.equal(authCalls, 0); assert.equal(moneyCalls, 0);
  });
  test("cancel-payment refuses started/unknown and completed requests without refund or journal changes", async () => {
    const row = await verified();
    const reconcile = payments.reconcile.bind(payments);
    payments.reconcile = async () => undefined;
    try { await call("resolve", { token: row.token, scenario: "success" }, row.cookie); }
    finally { payments.reconcile = reconcile; }
    const started = await cancelPayment(row.id); assert.equal(started.status, 409); assert.equal(started.body.error.code, "cancellation_unavailable");
    await pool.query("UPDATE demo_bookings SET payment_status='unknown' WHERE id=$1", [row.id]);
    assert.equal((await cancelPayment(row.id)).body.error.code, "cancellation_unavailable");
    await pool.query("UPDATE demo_bookings SET next_reconcile_at=clock_timestamp() WHERE id=$1", [row.id]); await payments.reconcile(row.id);
    await pool.query("UPDATE demo_bookings SET hold_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [row.id]);
    const before = await booking(row.id); assert.equal(before.payment_status, "paid"); assert.equal(before.status, "pending_approval");
    const journal = (await pool.query("SELECT row_to_json(e) AS data FROM demo_wallet_entries e ORDER BY created_at,id")).rows;
    const completed = await cancelPayment(row.id); assert.equal(completed.status, 409); assert.equal(completed.body.error.code, "payment_completed");
    assert.deepEqual(await booking(row.id), before);
    assert.deepEqual((await pool.query("SELECT row_to_json(e) AS data FROM demo_wallet_entries e ORDER BY created_at,id")).rows, journal);
  });
  test("real PostgreSQL race: unsent close and phone choice serialize to exactly one winner", async () => {
    const row = await verified(); const blocker = await pool.connect();
    let cancel!: Promise<request.Response>; let choose!: Promise<request.Response>;
    try {
      await blocker.query("BEGIN"); const pid = Number((await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
      await blocker.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [listingId]);
      cancel = cancelPayment(row.id).then((result) => result);
      choose = call("resolve", { token: row.token, scenario: "success" }, row.cookie).then((result) => result);
      let blocked = false;
      for (let attempt = 0; attempt < 200; attempt++) {
        const waiters = await pool.query(`WITH RECURSIVE waiting AS (SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))
          UNION SELECT a.pid FROM pg_stat_activity a JOIN waiting w ON w.pid=ANY(pg_blocking_pids(a.pid))) SELECT pid FROM waiting`, [pid]);
        if ((waiters.rowCount ?? 0) >= 2) { blocked = true; break; }
      }
      assert.ok(blocked, "both actual requests reached the same listing lock barrier");
    } finally { await blocker.query("COMMIT"); blocker.release(); }
    const [closed, chosen] = await Promise.all([cancel, choose]);
    const final = await booking(row.id);
    if (closed.status === 200) {
      assert.equal(final.status, "cancelled"); assert.equal(chosen.status, 410); assert.equal(final.payment_choice, null); assert.equal(moneyCalls, 0);
    } else {
      assert.equal(closed.status, 409); assert.equal(closed.body.error.code, "cancellation_unavailable"); assert.equal(chosen.status, 200);
      assert.equal(final.payment_choice, "success"); assert.notEqual(final.status, "cancelled"); assert.equal(moneyCalls, 1);
    }
  });
});
