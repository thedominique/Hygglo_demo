import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { SWISH_MAX_AMOUNT_ORE, swishConfigSchema, swishTransactionSchema } from "@demo/contracts";
import type { SwishCreate } from "@demo/contracts";
import { createApp } from "../../src/app.ts";
import { callbackToken, safeEqual } from "../../src/swish.ts";
import { unknownResult } from "../../src/swishProvider.ts";
import { catalogue, created, fixture, paid, settings } from "../swishFixtures.ts";

const input = (): SwishCreate => ({ requestId: randomUUID(), kind: "payment", amountOre: 100, scenario: "success" });
const auth = { "X-Demo-Api-Key": settings.apiKey };
function appFixture() {
  const f = fixture();
  return { ...f, app: createApp({ repository: catalogue, swish: f.service }) };
}

test("public config and disabled subsystem keep catalogue working and expose no secrets", async () => {
  const { app } = appFixture();
  const config = await request(app).get("/v1/swish/config");
  assert.equal(config.status, 200); assert.equal(swishConfigSchema.parse(config.body).available, true);
  assert.equal(config.headers["cache-control"], "no-store");
  assert.ok(!JSON.stringify(config.body).includes(settings.apiKey));
  const disabled = createApp({ repository: catalogue });
  assert.equal(swishConfigSchema.parse((await request(disabled).get("/v1/swish/config")).body).available, false);
  assert.equal((await request(disabled).post("/v1/swish/transactions").send(input())).status, 503);
  assert.equal((await request(disabled).get("/v1/listings")).status, 200);
});

test("transactions require server API key, reject personal input, invalid amount/kind/scenario, malformed and oversized JSON", async () => {
  const { app, repository } = appFixture();
  assert.equal((await request(app).post("/v1/swish/transactions").send(input())).status, 401);
  assert.equal((await request(app).get(`/v1/swish/transactions/${randomUUID()}`).set("X-Demo-Api-Key", "bad")).status, 401);
  for (const change of [
    { amountOre: 0 }, { amountOre: -1 }, { amountOre: SWISH_MAX_AMOUNT_ORE + 1 }, { amountOre: 1.5 }, { amountOre: "100" },
    { kind: "production" }, { scenario: "whatever" }, { requestId: "invalid" },
    { payerAlias: "46700000000" }, { payeeSSN: "personal" }, { upstreamUrl: "https://other.example" },
  ]) {
    const result = await request(app).post("/v1/swish/transactions").set(auth).send({ ...input(), ...change });
    assert.equal(result.status, 400, JSON.stringify(change));
    assert.equal(result.body.error.code, "invalid_body");
  }
  assert.equal((await request(app).post("/v1/swish/transactions").set(auth).set("Content-Type", "application/json").send("{")).status, 400);
  assert.equal((await request(app).post("/v1/swish/transactions").set(auth).send({ junk: "x".repeat(17000) })).status, 413);
  assert.equal((await request(app).post("/v1/swish/transactions").set(auth)).status, 400);
  assert.equal((await request(app).get("/v1/swish/transactions/notuuid").set(auth)).status, 400);
  assert.equal(repository.rows.size, 0);
});

test("persists before upstream call, concurrent/uppercase duplicate only creates once, different data conflicts", async () => {
  let creates = 0;
  const f = fixture({ create: async (_input, id) => {
    creates++;
    assert.equal(f.repository.rows.size, 1);
    assert.equal([...f.repository.rows.values()][0]!.status, "CREATING");
    assert.match(id, /^[0-9A-F]{32}$/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return created;
  }, get: async () => paid });
  const app = createApp({ repository: catalogue, swish: f.service });
  const body = input();
  const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => request(app).post("/v1/swish/transactions").set(auth).send({ ...body, requestId: i % 2 ? body.requestId.toUpperCase() : body.requestId })));
  for (const response of responses) {
    assert.equal(response.status, 200); assert.equal(swishTransactionSchema.parse(response.body).status, "CREATED");
  }
  assert.equal(creates, 1);
  assert.equal((await request(app).post("/v1/swish/transactions").set(auth).send({ ...body, amountOre: 101 })).status, 409);
  assert.equal(creates, 1);
});

test("UNKNOWN never automatically repeats create and GET reconciles from provider, terminals never regress", async () => {
  let creates = 0; let gets = 0;
  const f = fixture({ create: async () => { creates++; throw new Error("timeout PRIVATE KEY SECRET"); }, get: async () => { gets++; return paid; } });
  const app = createApp({ repository: catalogue, swish: f.service });
  const body = input();
  const first = await request(app).post("/v1/swish/transactions").set(auth).send(body);
  assert.equal(first.status, 200); assert.equal(first.body.status, "UNKNOWN");
  assert.ok(!JSON.stringify(first.body).includes("SECRET"));
  assert.equal((await request(app).post("/v1/swish/transactions").set(auth).send(body)).body.status, "UNKNOWN");
  assert.equal(creates, 1);
  const refreshed = await request(app).get(`/v1/swish/transactions/${body.requestId}`).set(auth);
  assert.equal(refreshed.body.status, "PAID"); assert.equal(gets, 1);
  await f.repository.update(body.requestId, unknownResult());
  assert.equal((await request(app).get(`/v1/swish/transactions/${body.requestId}`).set(auth)).body.status, "PAID");
  assert.equal(gets, 1);
});

test("callbacks only flag receipt; forged/cross-transaction tokens cannot alter status or claim success", async () => {
  let gets = 0;
  const f = fixture({ create: async () => created, get: async () => { gets++; return created; } });
  const app = createApp({ repository: catalogue, swish: f.service });
  const body = input();
  await request(app).post("/v1/swish/transactions").set(auth).send(body);
  const path = `/v1/swish/callbacks/${body.requestId}`;
  assert.equal((await request(app).post(`${path}/${"0".repeat(64)}`).send({ status: "PAID" })).status, 404);
  assert.equal((await request(app).post(`${path}/${callbackToken(randomUUID(), settings.callbackSecret)}`).send({ status: "PAID" })).status, 404);
  assert.equal((await f.repository.get(body.requestId))!.callbackReceived, false);
  const valid = `${path}/${callbackToken(body.requestId, settings.callbackSecret)}`;
  assert.equal((await request(app).post(valid).send({ status: "PAID", errorMessage: "IGNORE ME" })).status, 200);
  assert.equal((await request(app).post(valid).send({ status: "ERROR" })).status, 200);
  const row = await f.repository.get(body.requestId);
  assert.equal(row!.callbackReceived, true); assert.equal(row!.status, "CREATED"); assert.equal(gets, 0);
  assert.equal((await request(app).get(`/v1/swish/transactions/${body.requestId}`).set(auth)).body.status, "CREATED");
  assert.equal(gets, 1);
});

test("refreshes are bounded across concurrent reads and repeated pending polls", async () => {
  let gets = 0;
  const f = fixture({ create: async () => created, get: async () => { gets++; await new Promise((resolve) => setTimeout(resolve, 10)); return created; } });
  const body = input(); await f.service.create(body);
  await Promise.all(Array.from({ length: 10 }, () => f.service.get(body.requestId)));
  await f.service.get(body.requestId);
  assert.equal(gets, 1);
});

test("create rate limit is 10 per minute, while idempotent retrieval remains available", async () => {
  const { app } = appFixture(); const first = input();
  for (let i = 0; i < 10; i++) assert.equal((await request(app).post("/v1/swish/transactions").set(auth).send(i === 0 ? first : input())).status, 200);
  assert.equal((await request(app).post("/v1/swish/transactions").set(auth).send(input())).status, 429);
  assert.equal((await request(app).post("/v1/swish/transactions").set(auth).send(first)).status, 200);
});

test("safe comparison supports differing lengths without exceptions", () => {
  assert.equal(safeEqual("a", "a"), true); assert.equal(safeEqual("", "a"), false);
  assert.notEqual(callbackToken(randomUUID(), settings.callbackSecret), callbackToken(randomUUID(), settings.callbackSecret));
});
