import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import pg from "pg";
import { walletResponseSchema, walletPayoutSchema } from "@demo/contracts";
import { runMigrations } from "../../src/db/migrate.ts";
import { hashToken } from "../../src/auth.ts";
import { lockWallet, postWalletEntry, createWalletRouter, reconcileWalletPayout, reconcileWalletPayouts } from "../../src/wallet.ts";
import { SwishService } from "../../src/swish.ts";
import { createSwishRepository } from "../../src/swishRepository.ts";
import type { ProviderResult } from "../../src/swishProvider.ts";
import { configuration, created, paid } from "../swishFixtures.ts";

const url = process.env.TEST_DATABASE_URL;
describe("immutable demo wallet / isolated postgres / fake provider only", { skip: !url && "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_wallet_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool; let pool: pg.Pool;
  const users = [randomUUID(), randomUUID()];
  const tokens = [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")];
  const cookie = (i = 0) => `demo_session=${tokens[i]}`;
  let swish: SwishService; let app: express.Express;
  let result: ProviderResult = paid; let creates = 0; let gets = 0; let timeoutCreate = false; let timeoutGet = false;
  const tx = async <T>(fn: (client: pg.PoolClient) => Promise<T>) => {
    const client = await pool.connect();
    try { await client.query("BEGIN"); const value = await fn(client); await client.query("COMMIT"); return value; }
    catch (err) { await client.query("ROLLBACK"); throw err; }
    finally { client.release(); }
  };
  const credit = (userId: string, amountOre: number, operationKey = randomUUID()) => tx((client) => postWalletEntry(client, { userId, amountOre, operationKey, kind: "test_funded_credit" }));
  const balance = async (i = 0) => (await tx((client) => lockWallet(client, users[i]!))).balanceOre;
  const post = (amountOre: number, requestId = randomUUID(), i = 0) => request(app).post("/v1/wallet/payouts").set("Cookie", cookie(i)).send({ amountOre, requestId });
  before(async () => {
    admin = new pg.Pool({ connectionString: url, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 10 });
    await runMigrations(pool);
    for (const [i, id] of users.entries()) {
      await pool.query("INSERT INTO demo_users(id,name,email,password_hash) VALUES($1,'Fictional wallet user',$2,'unused')", [id, `wallet${i}@demo.example`]);
      await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [hashToken(tokens[i]!), id]);
    }
    swish = new SwishService(configuration, createSwishRepository(pool), {
      create: async () => { creates++; if (timeoutCreate) throw new Error("fictional network timeout after send"); return created; },
      get: async () => { gets++; if (timeoutGet) throw new Error("fictional retrieval timeout"); return result; },
    });
    app = express(); app.use("/v1", createWalletRouter({ pool, swish, corsOrigins: ["https://demo.example"] }));
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  test("starts zero; validates session, origin and strictly server-chosen user", async () => {
    assert.equal((await request(app).get("/v1/wallet")).status, 401);
    const response = await request(app).get("/v1/wallet").set("Cookie", cookie());
    assert.equal(response.status, 200); assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(walletResponseSchema.parse(response.body).balanceOre, 0);
    assert.equal((await request(app).get(`/v1/wallet?userId=${users[1]}`).set("Cookie", cookie())).status, 400);
    assert.equal((await request(app).post("/v1/wallet/payouts").set("Cookie", cookie()).set("Origin", "https://evil.example").send({ amountOre: 1, requestId: randomUUID() })).status, 403);
    for (const amountOre of [0, -1, 1.1, 100001, Number.MAX_SAFE_INTEGER + 1]) assert.equal((await post(amountOre)).status, 400);
    assert.equal((await request(app).post("/v1/wallet/payouts").set("Cookie", cookie()).send({ amountOre: 1, requestId: randomUUID(), userId: users[1] })).status, 400);
    assert.equal((await post(1)).status, 409);
    assert.equal(creates, 0);
  });
  test("journal exact replay is no-op; mismatches, non-integer and unsafe credits rejected; immutable", async () => {
    const key = randomUUID(); await credit(users[0]!, 10000, key); await credit(users[0]!, 10000, key);
    assert.equal(await balance(), 10000);
    await assert.rejects(credit(users[0]!, 10001, key), /different arguments/);
    await assert.rejects(credit(users[1]!, 10000, key), /different arguments/);
    for (const amount of [0, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(credit(users[0]!, amount), /integer/);
    await assert.rejects(pool.query("UPDATE demo_wallet_entries SET kind='changed'"), /immutable/);
    await assert.rejects(pool.query("DELETE FROM demo_wallet_entries"), /immutable/);
    assert.equal(await balance(), 10000); assert.equal(await balance(1), 0);
  });
  test("parallel debit versus payout share lock; exactly one spends available balance", async () => {
    const outcomes = await Promise.allSettled([
      credit(users[0]!, -10000),
      post(10000).then((res) => { if (res.status !== 200) throw new Error(res.body.error.code); return res; }),
    ]);
    assert.equal(outcomes.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(await balance(), 0);
    await credit(users[0]!, 20000);
  });
  test("payout replay, membership, verified PAID and full ledger accounting", async () => {
    result = paid; const id = randomUUID(); const calls = creates;
    const responses = await Promise.all([post(3000, id), post(3000, id)]);
    responses.forEach((res) => assert.equal(res.status, 200, JSON.stringify(res.body)));
    assert.equal(responses[0]!.body.id, responses[1]!.body.id);
    const payout = walletPayoutSchema.parse((await request(app).get(`/v1/wallet/payouts/${responses[0]!.body.id}`).set("Cookie", cookie())).body); assert.equal(payout.status, "PAID");
    for (const field of ["swish_id", "upstreamId", "user_id", "apiKey", "callbackToken"]) assert.equal(field in responses[0]!.body, false);
    assert.equal(creates, calls + 1); assert.equal(await balance(), 17000);
    assert.equal((await post(3001, id)).status, 409);
    assert.equal((await request(app).get(`/v1/wallet/payouts/${payout.id}`).set("Cookie", cookie(1))).status, 404);
    const other = walletResponseSchema.parse((await request(app).get("/v1/wallet").set("Cookie", cookie(1))).body);
    assert.equal(other.entries.length, 0); assert.equal(other.payouts.length, 0);
  });
  test("UNKNOWN and callbacks retain reservation; authoritative ERROR releases once under concurrency", async () => {
    result = { ...paid, status: "UNKNOWN" };
    const response = await post(4000); assert.equal(response.status, 200);
    const payout = walletPayoutSchema.parse(response.body); assert.equal(payout.status, "UNKNOWN"); assert.equal(await balance(), 13000);
    const internal = (await pool.query("SELECT swish_id FROM demo_wallet_payouts WHERE id=$1", [payout.id])).rows[0].swish_id;
    await swish.repository.callback(internal); assert.equal(await balance(), 13000);
    result = { ...paid, status: "ERROR", errorCode: "TEST", errorMessage: "Fictional test failure" };
    await pool.query("UPDATE swish_transactions SET last_refresh_at=NULL WHERE id=$1", [internal]);
    const count = creates;
    await Promise.all([reconcileWalletPayout(pool, swish, payout.id), reconcileWalletPayout(pool, swish, payout.id), reconcileWalletPayouts(pool, swish)]);
    assert.equal(await balance(), 17000); assert.equal(creates, count);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_wallet_entries WHERE operation_key=$1", [`payout:${payout.id}:release`])).rows[0].n, 1);
    await reconcileWalletPayout(pool, swish, payout.id); assert.equal(await balance(), 17000);
    const totals = (await pool.query("SELECT sum(amount_ore)::text AS total FROM demo_wallet_entries WHERE user_id=$1", [users[0]])).rows[0];
    assert.equal(Number(totals.total), await balance()); assert.ok(gets > 0);
  });
  test("network timeout after send and retrieval timeout never reissue or release; later GET verifies PAID", async () => {
    timeoutCreate = true; timeoutGet = true;
    const before = await balance(); const calls = creates;
    const response = await post(2000); assert.equal(response.status, 200); assert.equal(response.body.status, "UNKNOWN");
    assert.equal(await balance(), before - 2000); assert.equal(creates, calls + 1);
    const internal = (await pool.query("SELECT swish_id FROM demo_wallet_payouts WHERE id=$1", [response.body.id])).rows[0].swish_id;
    timeoutCreate = false; timeoutGet = false; result = paid;
    await pool.query("UPDATE swish_transactions SET last_refresh_at=NULL WHERE id=$1", [internal]);
    const verified = await reconcileWalletPayout(pool, swish, response.body.id);
    assert.equal(verified?.status, "PAID"); assert.equal(await balance(), before - 2000); assert.equal(creates, calls + 1);
  });
  test("crash gap after wallet reservation resumes stable persisted instruction without a second debit", async () => {
    const id = randomUUID(); const instruction = randomUUID(); const before = await balance(); const calls = creates;
    await tx(async (client) => {
      await postWalletEntry(client, { userId: users[0]!, amountOre: -100, operationKey: `payout:${id}:reserve`, kind: "payout_reserve" });
      await client.query("INSERT INTO demo_wallet_payouts(id,user_id,request_id,amount_ore,swish_id) VALUES($1,$2,$3,100,$4)", [id, users[0], randomUUID(), instruction]);
    });
    await Promise.all([reconcileWalletPayout(pool, swish, id), reconcileWalletPayout(pool, swish, id)]);
    assert.equal((await reconcileWalletPayout(pool, swish, id))?.status, "PAID");
    assert.equal(await balance(), before - 100); assert.equal(creates, calls + 1);
  });
  test("GET wallet with journal and payouts validates the shared schema with ISO Z timestamps", async () => {
    const body = (await request(app).get("/v1/wallet").set("Cookie", cookie())).body;
    const wallet = walletResponseSchema.parse(body);
    assert.ok(wallet.entries.length > 0 && wallet.payouts.length > 0);
    for (const e of wallet.entries) assert.match(e.createdAt, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  });
  test("transaction rollback cannot leave journal or cache changed; safe integer upper bound", async () => {
    const before = await balance();
    await assert.rejects(tx(async (client) => { await postWalletEntry(client, { userId: users[0]!, amountOre: 111, operationKey: randomUUID(), kind: "rolled_back" }); throw new Error("rollback"); }));
    assert.equal(await balance(), before);
    await credit(users[1]!, Number.MAX_SAFE_INTEGER);
    await assert.rejects(credit(users[1]!, 1), /limit/);
    assert.equal(await balance(1), Number.MAX_SAFE_INTEGER);
  });

  const fundingSnapshot = async () => Promise.all([
    "demo_bookings", "demo_wallets", "demo_wallet_entries", "demo_wallet_payouts", "demo_booking_commissions", "demo_notifications", "swish_transactions",
  ].map(async (table) => (await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows));
  const waitBlocked = async (blockerPid: number) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const result = await pool.query("SELECT query FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))", [blockerPid]);
      if (result.rows[0]) return result.rows[0].query as string;
    }
    assert.fail(`Did not reach wallet lock barrier for backend ${blockerPid}`);
  };

  test("wallet account pin rejects mismatched and invalid payout/read headers without ledger or provider effects", async () => {
    await credit(users[0]!, 1000);
    const id = randomUUID(); const instruction = randomUUID();
    // An unsubmitted durable payout would contact the provider if its GET were reached.
    await pool.query("INSERT INTO demo_wallet_payouts(id,user_id,request_id,amount_ore,swish_id) VALUES($1,$2,$3,100,$4)", [id, users[0], randomUUID(), instruction]);
    const before = await fundingSnapshot(); const calls = [creates, gets];
    for (const [expected, status, code] of [[users[1]!, 409, "account_changed"], ["invalid-uuid", 400, "invalid_request"], ["", 400, "invalid_request"]] as const) {
      for (const call of [post(100), request(app).get("/v1/wallet").set("Cookie", cookie()), request(app).get(`/v1/wallet/payouts/${id}`).set("Cookie", cookie())]) {
        const response = await call.set("X-Demo-Expected-User", expected);
        assert.equal(response.status, status, JSON.stringify(response.body)); assert.equal(response.body.error.code, code);
        assert.deepEqual(await fundingSnapshot(), before); assert.deepEqual([creates, gets], calls);
      }
    }
  });

  for (const pinned of [false, true]) test(`wallet account pin ${pinned ? "correct header" : "missing header compatibility"} accepts one payout and an identical replay`, async () => {
    await credit(users[0]!, 1000); result = paid;
    const requestId = randomUUID(); const calls = creates; const before = await balance();
    const send = () => {
      const call = post(100, requestId);
      return pinned ? call.set("X-Demo-Expected-User", users[0]!.toUpperCase()) : call;
    };
    const first = await send(); assert.equal(first.status, 200, JSON.stringify(first.body));
    const snapshot = await fundingSnapshot();
    const retry = await send(); assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.id, first.body.id); assert.equal(creates, calls + 1); assert.equal(await balance(), before - 100);
    assert.deepEqual(await fundingSnapshot(), snapshot);
    const wallet = await request(app).get("/v1/wallet").set("Cookie", cookie()).set("X-Demo-Expected-User", users[0]!);
    assert.equal(wallet.status, 200); assert.equal(wallet.body.balanceOre, before - 100);
    const refresh = await request(app).get(`/v1/wallet/payouts/${first.body.id}`).set("Cookie", cookie()).set("X-Demo-Expected-User", users[0]!);
    assert.equal(refresh.status, 200); assert.equal(refresh.body.id, first.body.id);
  });

  for (const pinned of [false, true]) for (const mutation of ["changed", "expired"] as const)
    test(`wallet account pin ${pinned ? "with" : "without"} header rejects ${mutation} session after wallet lock wait without funding effects`, async () => {
      await credit(users[0]!, 1000);
      const before = await fundingSnapshot(); const calls = [creates, gets];
      const gate = await pool.connect(); let pending: Promise<request.Response> | undefined;
      try {
        await gate.query("BEGIN"); await gate.query("SELECT user_id FROM demo_wallets WHERE user_id=$1 FOR UPDATE", [users[0]]);
        const pid = (await gate.query("SELECT pg_backend_pid() pid")).rows[0].pid;
        const call = post(100);
        pending = (pinned ? call.set("X-Demo-Expected-User", users[0]!) : call).then((response) => response);
        assert.match(await waitBlocked(pid), /demo_wallets/);
        if (mutation === "changed") await pool.query("UPDATE demo_sessions SET user_id=$2 WHERE token_hash=$1", [hashToken(tokens[0]!), users[1]]);
        else await pool.query("UPDATE demo_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE token_hash=$1", [hashToken(tokens[0]!)]);
        await gate.query("COMMIT");
        const response = await pending;
        assert.equal(response.status, mutation === "changed" ? 409 : 401, JSON.stringify(response.body));
        assert.equal(response.body.error.code, mutation === "changed" ? "account_changed" : "unauthorized");
        assert.deepEqual(await fundingSnapshot(), before); assert.deepEqual([creates, gets], calls);
      } finally {
        await gate.query("ROLLBACK"); gate.release(); await Promise.allSettled([pending]);
        await pool.query("UPDATE demo_sessions SET user_id=$2,expires_at=now()+interval '1 hour' WHERE token_hash=$1", [hashToken(tokens[0]!), users[0]]);
      }
    });
});
