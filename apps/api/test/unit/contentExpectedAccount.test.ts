import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import request from "supertest";
import type pg from "pg";
import { createListingCreationRouter } from "../../src/listingCreation.ts";
import { createListingEditRouter } from "../../src/listingEdit.ts";
import { createRentalRequestsRouter } from "../../src/rentalRequests.ts";

const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const otherId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const listingId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const cookie = `demo_session=${"a".repeat(64)}`;
for (const action of ["publish", "suggest", "edit", "wanted"] as const) {
  test(`${action}: optional expected account validates before body effects without inferring from body`, async () => {
    let connections = 0; let queries = 0; let providerCalls = 0;
    const pool = {
      query: async (sql: string) => {
        queries++;
        if (sql.includes("FROM demo_sessions")) return { rows: [{ id: userId }] };
        if (sql.includes("SELECT owner_id FROM listings")) return { rows: [{ owner_id: userId }] };
        throw new Error("Unexpected database effect");
      },
      connect: async () => { connections++; throw new Error("Must reject before a transaction"); },
    } as unknown as pg.Pool;
    const app = express();
    if (action === "edit") app.use("/v1", createListingEditRouter({ pool }));
    else if (action === "wanted") app.use("/v1", createRentalRequestsRouter({ pool }));
    else app.use("/v1", createListingCreationRouter({ pool, aiApiKey: "mock-only", aiFetch: async () => { providerCalls++; throw new Error("Must not call provider"); } }));
    const path = action === "edit" ? `/v1/listings/${listingId}/edit` : action === "wanted" ? "/v1/rental-requests" : action === "suggest" ? "/v1/listings/suggestions" : "/v1/listings";
    const send = (header?: string) => {
      const call = request(app)[action === "edit" ? "put" : "post"](path).set("Cookie", cookie);
      if (header !== undefined) call.set("X-Demo-Expected-User", header);
      return call.send({ expectedUserId: otherId });
    };
    for (const header of [otherId, "not-a-uuid", "", `${userId}, ${otherId}`]) {
      const response = await send(header);
      assert.equal(response.status, header === otherId ? 409 : 400);
      assert.equal(response.body.error.code, header === otherId ? "account_changed" : "invalid_request");
      assert.equal(response.body.error.message, header === otherId ? "Your signed-in account changed. Reload before continuing." : "A valid expected account is required.");
    }
    // No body account inference: the strict payload validation, not a pin error, rejects this body.
    for (const header of [undefined, userId, userId.toUpperCase()]) {
      const response = await send(header);
      assert.equal(response.status, 400);
      assert.equal(response.body.error.code, "invalid_request");
      assert.notEqual(response.body.error.message, "A valid expected account is required.");
    }
    assert(queries >= 7); assert.equal(connections, 0); assert.equal(providerCalls, 0);
  });
}

test("owner edit GET remains read scope and ignores mutation account pins", async () => {
  const pool = { query: async (sql: string) => ({ rows: sql.includes("FROM demo_sessions") ? [{ id: userId }] : sql.includes("SELECT owner_id") ? [{ owner_id: userId }] : [{ id: listingId }] }) } as unknown as pg.Pool;
  const app = express(); app.use("/v1", createListingEditRouter({ pool }));
  const response = await request(app).get(`/v1/listings/${listingId}/edit`).set("Cookie", cookie).set("X-Demo-Expected-User", "not-a-uuid");
  assert.equal(response.status, 200); assert.equal(response.body.id, listingId);
});
