import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import request from "supertest";
import { swishTransactionSchema } from "@demo/contracts";
import type { SwishCreate } from "@demo/contracts";
import { createApp } from "../../src/app.ts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { createSwishRepository } from "../../src/swishRepository.ts";
import { SwishService, callbackToken } from "../../src/swish.ts";
import { catalogue, configuration, created, paid, settings } from "../swishFixtures.ts";
import { unknownResult } from "../../src/swishProvider.ts";

const url = process.env.TEST_DATABASE_URL;
const input = (): SwishCreate => ({ requestId: randomUUID(), kind: "payment", amountOre: 100, scenario: "success" });
describe("Swish PostgreSQL persistence (no network)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_swish_${randomBytes(6).toString("hex")}`;
  let pool: pg.Pool; let admin: pg.Pool;
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    assert.ok((await runMigrations(pool)).includes("0002_swish"));
    assert.deepEqual(await runMigrations(pool), []);
  });
  after(async () => {
    await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end();
  });
  beforeEach(async () => { await pool.query("DELETE FROM swish_transactions"); });

  test("cross-instance concurrent idempotency persists before exactly one upstream create", async () => {
    let creates = 0;
    const provider = { create: async (body: SwishCreate) => {
      creates++;
      const row = await createSwishRepository(pool).get(body.requestId);
      assert.equal(row!.status, "CREATING");
      await new Promise((resolve) => setTimeout(resolve, 25)); return created;
    }, get: async () => paid };
    const services = Array.from({ length: 3 }, () => new SwishService(configuration, createSwishRepository(pool), provider));
    const body = input();
    const rows = await Promise.all(Array.from({ length: 15 }, (_, i) => services[i % 3]!.create(body)));
    assert.equal(creates, 1); assert.ok(rows.every((row) => row.id === body.requestId));
    const reloaded = swishTransactionSchema.parse(await createSwishRepository(pool).get(body.requestId));
    assert.equal(reloaded.status, "CREATED"); assert.equal(reloaded.amountOre, 100);
    await assert.rejects(services[0]!.create({ ...body, kind: "payout" }), { status: 409 });
    const updated = await services[1]!.get(body.requestId);
    assert.equal(updated.status, "PAID");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM swish_transactions")).rows[0].n, 1);
  });

  test("ambiguous create survives service restart and only authoritative read reconciles", async () => {
    const repository = createSwishRepository(pool); let creates = 0;
    const provider = { create: async () => { creates++; return unknownResult(); }, get: async () => paid };
    const body = input();
    assert.equal((await new SwishService(configuration, repository, provider).create(body)).status, "UNKNOWN");
    const restarted = new SwishService(configuration, createSwishRepository(pool), provider);
    assert.equal((await restarted.create(body)).status, "UNKNOWN"); assert.equal(creates, 1);
    assert.equal((await restarted.get(body.requestId)).status, "PAID");
    await repository.update(body.requestId, unknownResult());
    await repository.update(body.requestId, { ...created, status: "ERROR", errorCode: "RF07" });
    assert.equal((await repository.get(body.requestId))!.status, "PAID");
  });

  test("database refresh leases throttle concurrent reads and permit stale CREATING reconciliation", async () => {
    const repository = createSwishRepository(pool); const body = input();
    await repository.reserve(body);
    assert.equal(await repository.claimRefresh(body.requestId), null);
    await pool.query("UPDATE swish_transactions SET created_at=now()-interval '20 seconds' WHERE id=$1", [body.requestId]);
    const claims = await Promise.all(Array.from({ length: 12 }, () => repository.claimRefresh(body.requestId)));
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(await repository.claimRefresh(body.requestId), null);
    await pool.query("UPDATE swish_transactions SET last_refresh_at=now()-interval '13 seconds' WHERE id=$1", [body.requestId]);
    const restarted = new SwishService(configuration, createSwishRepository(pool), { create: async () => { throw new Error("must not create"); }, get: async () => paid });
    assert.equal((await restarted.get(body.requestId)).status, "PAID");
    assert.equal(await repository.claimRefresh(body.requestId), null);
  });

  test("refresh completion keeps a two-second throttle and stale workers cannot release successor leases", async () => {
    const repository = createSwishRepository(pool); const body = input();
    await repository.reserve(body); await repository.update(body.requestId, created);
    const first = await repository.claimRefresh(body.requestId); assert.ok(first);
    await pool.query("UPDATE swish_transactions SET last_refresh_at=clock_timestamp()-interval '13 seconds' WHERE id=$1", [body.requestId]);
    const successor = await repository.claimRefresh(body.requestId); assert.ok(successor); assert.notEqual(successor, first);
    await repository.finishRefresh(body.requestId, first, false);
    assert.equal((await pool.query("SELECT last_refresh_at::text AS claim FROM swish_transactions WHERE id=$1", [body.requestId])).rows[0].claim, successor);
    assert.equal(await repository.claimRefresh(body.requestId), null);
    await repository.finishRefresh(body.requestId, successor, false);
    const remaining = (await pool.query("SELECT extract(epoch FROM last_refresh_at+interval '12 seconds'-clock_timestamp())::float AS seconds FROM swish_transactions WHERE id=$1", [body.requestId])).rows[0].seconds;
    assert.ok(remaining > 1 && remaining <= 2, String(remaining));
    assert.equal(await repository.claimRefresh(body.requestId), null);
  });

  test("blocked provider reads retain the full durable lease across service instances; unknown completion backs off", async () => {
    let entered!: () => void; let release!: () => void; let gets = 0;
    const started = new Promise<void>((done) => { entered = done; });
    const barrier = new Promise<void>((done) => { release = done; });
    const provider = { create: async () => created, get: async () => { gets++; entered(); await barrier; return unknownResult(); } };
    const body = input();
    const first = new SwishService(configuration, createSwishRepository(pool), provider);
    const second = new SwishService(configuration, createSwishRepository(pool), provider);
    await first.create(body);
    const pending = first.get(body.requestId);
    try {
      await started;
      const remaining = (await pool.query("SELECT extract(epoch FROM last_refresh_at+interval '12 seconds'-clock_timestamp())::float AS seconds FROM swish_transactions WHERE id=$1", [body.requestId])).rows[0].seconds;
      assert.ok(remaining > 10, String(remaining));
      await Promise.all(Array.from({ length: 12 }, () => second.get(body.requestId)));
      assert.equal(gets, 1);
    } finally { release(); await pending; }
    await second.get(body.requestId); assert.equal(gets, 1);
    const remaining = (await pool.query("SELECT extract(epoch FROM last_refresh_at+interval '12 seconds'-clock_timestamp())::float AS seconds FROM swish_transactions WHERE id=$1", [body.requestId])).rows[0].seconds;
    assert.ok(remaining > 10, String(remaining));
  });

  test("global create budget spans service instances, but same id bypasses new-create budget", async () => {
    const repositories = Array.from({ length: 12 }, () => createSwishRepository(pool));
    const first = input();
    const results = await Promise.allSettled(repositories.map((repository, i) => repository.reserve(i === 0 ? first : input())));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 10);
    for (const result of results) if (result.status === "rejected") assert.equal(result.reason.status, 429);
    assert.equal((await repositories[0]!.reserve(first)).inserted, false);
  });

  test("callbacks persist receipt only; state is read via API from the provider", async () => {
    const repository = createSwishRepository(pool);
    const service = new SwishService(configuration, repository, { create: async () => created, get: async () => created });
    const app = createApp({ repository: catalogue, swish: service }); const body = input();
    await service.create(body);
    const response = await request(app).post(`/v1/swish/callbacks/${body.requestId}/${callbackToken(body.requestId, settings.callbackSecret)}`).send({ status: "PAID", paymentReference: "UNTRUSTED" });
    assert.equal(response.status, 200);
    const row = await createSwishRepository(pool).get(body.requestId);
    assert.equal(row!.callbackReceived, true); assert.equal(row!.status, "CREATED"); assert.equal(row!.paymentReference, null);
    assert.equal(swishTransactionSchema.parse((await request(app).get(`/v1/swish/transactions/${body.requestId}`).set("X-Demo-Api-Key", settings.apiKey)).body).status, "CREATED");
  });

  test("database constraints reject personal shapes, out-of-bounds amounts and invalid states", async () => {
    const repository = createSwishRepository(pool); const body = input(); await repository.reserve(body);
    await assert.rejects(pool.query("UPDATE swish_transactions SET amount_ore=0 WHERE id=$1", [body.requestId]), /check/);
    await assert.rejects(pool.query("UPDATE swish_transactions SET upstream_id='https://other.example' WHERE id=$1", [body.requestId]), /check/);
    await assert.rejects(pool.query("UPDATE swish_transactions SET status='SUCCESS' WHERE id=$1", [body.requestId]), /check/);
  });
});
