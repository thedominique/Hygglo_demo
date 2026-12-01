import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import request from "supertest";
import { swishTransactionSchema } from "@demo/contracts";
import type { SwishTransaction } from "@demo/contracts";
import { createApp } from "../../src/app.ts";
import { loadSwishConfig } from "../../src/swishConfig.ts";
import { createSwishProvider } from "../../src/swishProvider.ts";
import { createSwishRepository, TERMINAL } from "../../src/swishRepository.ts";
import { SwishService } from "../../src/swish.ts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";

// Explicit opt-in only. Four real official MSS TEST transactions, never included in npm test/integration.
// TEST_DATABASE_URL must be a dedicated test database; an isolated schema is created and removed.
test("official Merchant Swish Simulator: payment/payout success and provider failures", { skip: process.env.SWISH_MSS_LIVE_TEST !== "true", timeout: 120_000 }, async () => {
  const config = loadSwishConfig();
  assert.ok(config.settings && config.public.available, "MSS configuration is unavailable");
  assert.ok(process.env.TEST_DATABASE_URL, "Dedicated TEST_DATABASE_URL is required");
  const schema = `test_mss_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
  let pool: pg.Pool | undefined;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${schema}` });
    await runMigrations(pool);
    const service = new SwishService(config, createSwishRepository(pool), createSwishProvider(config.settings));
    const app = createApp({ repository: { ping: async () => {}, listCategories: async () => [], searchListings: async () => ({ items: [], total: 0 }), getListing: async () => null }, swish: service });
    let rows: SwishTransaction[] = [];
    for (const kind of ["payment", "payout"] as const) for (const scenario of ["success", "error"] as const) {
      const response: request.Response = await request(app).post("/v1/swish/transactions").set("X-Demo-Api-Key", config.settings.apiKey).send({ requestId: randomUUID(), kind, scenario, amountOre: 100 });
      assert.equal(response.status, 200, "Local creation should persist a normalized transaction");
      const row = swishTransactionSchema.parse(response.body); rows.push(row);
      console.log(JSON.stringify({ stage: "create", id: row.id, upstreamId: row.upstreamId, kind, scenario, status: row.status, errorCode: row.errorCode }));
    }
    for (let attempt = 0; attempt < 5 && rows.some((row) => !TERMINAL.has(row.status)); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 12_500));
      rows = await Promise.all(rows.map(async (row) => {
        if (TERMINAL.has(row.status)) return row;
        const response = await request(app).get(`/v1/swish/transactions/${row.id}`).set("X-Demo-Api-Key", config.settings!.apiKey);
        assert.equal(response.status, 200);
        const next = swishTransactionSchema.parse(response.body);
        console.log(JSON.stringify({ stage: "authoritative-get", id: next.id, upstreamId: next.upstreamId, kind: next.kind, scenario: next.scenario, status: next.status, errorCode: next.errorCode }));
        return next;
      }));
    }
    for (const row of rows) {
      if (row.scenario === "success") assert.equal(row.status, "PAID", `${row.kind} success must be confirmed by MSS GET`);
      else {
        assert.ok(["ERROR", "DECLINED"].includes(row.status), `${row.kind} failure must be confirmed by MSS`);
        // MSS currently returns TA01 for the documented ACMT03 payout scenario; preserve its actual code.
        if (row.kind === "payment") assert.equal(row.errorCode, "RF07");
        else assert.ok(row.errorCode, "Payout error must retain the actual simulator error code");
      }
    }
  } finally {
    await pool?.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end();
  }
});
