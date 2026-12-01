import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import pg from "pg";
import sharp from "sharp";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_USERS, SEED_LISTINGS } from "../../src/db/seed.ts";
import { hashToken } from "../../src/auth.ts";
import { createListingCreationRouter } from "../../src/listingCreation.ts";
import { createListingEditRouter } from "../../src/listingEdit.ts";
import { createRentalRequestsRouter } from "../../src/rentalRequests.ts";

const url = process.env.TEST_DATABASE_URL;
describe("content mutations expected account postgres", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_content_account_${randomBytes(6).toString("hex")}`;
  const ownerId = SEED_USERS[0]!.id; const otherId = SEED_USERS[1]!.id;
  const listingId = SEED_LISTINGS[0]!.id;
  let admin: pg.Pool; let pool: pg.Pool; let app: express.Express; let cookie: string; let photo: string;
  let providerCalls = 0;
  const makeApp = (db: pg.Pool = pool) => {
    const result = express();
    result.use("/v1", createListingCreationRouter({ pool: db, aiApiKey: "injected-test-provider-only", aiFetch: async () => {
      providerCalls++;
      return Response.json({ choices: [{ message: { content: JSON.stringify({ description: "A fictional drill for rental.", category: "tools", dailyPriceSek: 150 }) } }] });
    } }));
    result.use("/v1", createListingEditRouter({ pool: db }));
    result.use("/v1", createRentalRequestsRouter({ pool: db }));
    return result;
  };
  const session = async () => {
    const token = randomBytes(32).toString("hex");
    await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", [hashToken(token), ownerId]);
    return { cookie: `demo_session=${token}`, tokenHash: hashToken(token) };
  };
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); await seed(pool);
    await pool.query("UPDATE listings SET owner_id=$2 WHERE id=$1", [listingId, ownerId]);
    cookie = (await session()).cookie;
    const bytes = await sharp({ create: { width: 30, height: 20, channels: 3, background: "red" } }).jpeg().toBuffer();
    photo = `data:image/jpeg;base64,${bytes.toString("base64")}`;
    app = makeApp();
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  const snapshot = async () => {
    const state: Record<string, unknown> = {};
    for (const table of ["listings", "listing_photos", "listing_gallery_photos", "listing_edit_requests", "listing_ai_attempts", "demo_rental_requests"]) {
      state[table] = (await pool.query(`SELECT to_jsonb(t) AS data FROM ${table} t ORDER BY to_jsonb(t)::text`)).rows;
    }
    return state;
  };
  const publishBody = () => ({ title: "Fictional drill", description: "A fictional rental draft.", category: "tools", city: "Stockholm", dailyPriceSek: 150, requestId: randomUUID(), photoDataUrl: photo });
  const wantedBody = () => ({ title: "Looking for a drill", description: "A fictional drill for a demo project.", city: "Stockholm", startDate: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10), endDate: new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10), requestId: randomUUID() });
  const editBody = async () => {
    const row = (await pool.query("SELECT title,description,city,daily_price_sek,edit_revision FROM listings WHERE id=$1", [listingId])).rows[0];
    return { title: "Updated fictional drill", description: row.description, category: "tools", city: row.city, dailyPriceSek: row.daily_price_sek, expectedRevision: row.edit_revision, requestId: randomUUID() };
  };
  type Action = "publish" | "suggest" | "edit" | "wanted";
  const endpoint = (action: Action) => action === "edit" ? `/v1/listings/${listingId}/edit` : action === "wanted" ? "/v1/rental-requests" : action === "suggest" ? "/v1/listings/suggestions" : "/v1/listings";
  const bodyFor = async (action: Action) => action === "edit" ? editBody() : action === "wanted" ? wantedBody() : action === "suggest" ? { title: "Fictional drill", photoDataUrl: photo } : publishBody();
  const send = (target: express.Express, action: Action, body: object, pin?: string, auth = cookie) => {
    const call = request(target)[action === "edit" ? "put" : "post"](endpoint(action)).set("Cookie", auth);
    if (pin !== undefined) call.set("X-Demo-Expected-User", pin);
    return call.send(body);
  };

  for (const action of ["publish", "suggest", "edit", "wanted"] as const) {
    test(`${action}: mismatched/malformed account rejects with no listing, wanted or budget effect`, async () => {
      const initial = await snapshot(); const calls = providerCalls; const body = await bodyFor(action);
      for (const pin of [otherId, "not-a-uuid", "", `${ownerId}, ${otherId}`]) {
        const response = await send(app, action, body, pin);
        assert.equal(response.status, pin === otherId ? 409 : 400, JSON.stringify(response.body));
        assert.equal(response.body.error.code, pin === otherId ? "account_changed" : "invalid_request");
      }
      assert.deepEqual(await snapshot(), initial); assert.equal(providerCalls, calls);
    });
  }
  for (const action of ["publish", "suggest", "edit", "wanted"] as const) {
    test(`${action}: correct uppercase pin and missing pin preserve success and idempotency`, async () => {
      const body = await bodyFor(action); const calls = providerCalls;
      const pinned = await send(app, action, body, ownerId.toUpperCase());
      assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
      const stored = await snapshot();
      const legacy = await send(app, action, body);
      assert.equal(legacy.status, 200, JSON.stringify(legacy.body)); assert.deepEqual(legacy.body, pinned.body);
      assert.deepEqual(await snapshot(), stored);
      if (action === "suggest") {
        assert.equal(pinned.body.source, "vision"); assert.equal(providerCalls, calls + 1);
        assert.equal((await pool.query("SELECT count(*)::int AS n FROM listing_ai_attempts")).rows[0].n, 1);
      }
    });
  }

  for (const action of ["publish", "edit", "wanted"] as const) {
    for (const mode of ["pinned", "legacy", "expired"] as const) {
      test(`${action}: ${mode} reauth after existing lock rejects a late account switch/expiry without effects`, async () => {
        const auth = await session(); const body = await bodyFor(action);
        const initial = await snapshot(); const calls = providerCalls; let changed = false;
        // Inject the switch immediately after the real existing row lock completes,
        // before the real transaction reauthentication; no locks are added/reordered.
        const db = {
          query: pool.query.bind(pool),
          connect: async () => {
            const client = await pool.connect();
            return {
              query: async (sql: string, values?: unknown[]) => {
                const result = await client.query(sql, values);
                const locked = action === "edit" ? sql.includes("FROM listings") && sql.endsWith("FOR NO KEY UPDATE") : sql.startsWith("SELECT id FROM demo_users WHERE id=$1 FOR");
                if (locked && !changed) {
                  changed = true;
                  if (mode === "expired") await pool.query("UPDATE demo_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE token_hash=$1", [auth.tokenHash]);
                  else await pool.query("UPDATE demo_sessions SET user_id=$2 WHERE token_hash=$1", [auth.tokenHash, otherId]);
                }
                return result;
              },
              release: () => client.release(),
            };
          },
        } as unknown as pg.Pool;
        const response = await send(makeApp(db), action, body, mode === "legacy" ? undefined : ownerId, auth.cookie);
        assert.equal(changed, true);
        assert.equal(response.status, mode === "expired" ? 401 : 409, JSON.stringify(response.body));
        assert.equal(response.body.error.code, mode === "expired" ? "unauthorized" : "account_changed");
        assert.deepEqual(await snapshot(), initial); assert.equal(providerCalls, calls);
      });
    }
  }
});
