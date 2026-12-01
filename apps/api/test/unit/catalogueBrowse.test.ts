import assert from "node:assert/strict";
import { test } from "node:test";
import request from "supertest";
import type pg from "pg";
import { createApp } from "../../src/app.ts";
import type { Repository } from "../../src/repository.ts";

const repository: Repository = {
  ping: async () => {}, listCategories: async () => [], searchListings: async () => ({ items: [], total: 0 }), getListing: async () => null,
};

test("catalogue app mounts validate before acquiring; owner pages require a valid cookie shape", async () => {
  const pool = { connect: async () => assert.fail("Invalid request must not acquire a database connection") } as unknown as pg.Pool;
  const app = createApp({ repository, marketplace: { pool } });
  for (const path of ["/v1/catalogue?limit=25", "/v1/catalogue?q=x&q=y", "/v1/my-listings?ownerId=anything"]) {
    assert.equal((await request(app).get(path)).status, 400);
  }
  for (const path of ["/v1/my-listings", "/v1/MY-LISTINGS/"]) {
    const response = await request(app).get(path);
    assert.equal(response.status, 401); assert.equal(response.headers["cache-control"], "private, no-store");
  }
  for (const cookie of ["demo_session=bad", "demo_session =bad", "demo_session", `demo_session=${"a".repeat(64)}; demo_session=${"b".repeat(64)}`]) {
    const response = await request(app).get("/v1/catalogue").set("Cookie", cookie);
    assert.equal(response.status, 401); assert.equal(response.headers["cache-control"], "private, no-store");
  }
});

test("connection failures do not masquerade as signed-out or empty catalogues and never leak internals", async () => {
  const pool = { connect: async () => { throw new Error("private fixture database hostname"); } } as unknown as pg.Pool;
  const app = createApp({ repository, marketplace: { pool } });
  for (const cookie of [undefined, `demo_session=${"a".repeat(64)}`]) {
    const req = request(app).get("/v1/catalogue"); if (cookie) req.set("Cookie", cookie);
    const response = await req;
    assert.equal(response.status, 503); assert.equal(response.headers["cache-control"], "private, no-store");
    assert.match(response.headers.vary ?? "", /Cookie/);
    assert.deepEqual(response.body, { error: { code: "catalogue_unavailable", message: "Catalogue is temporarily unavailable." } });
  }
});
