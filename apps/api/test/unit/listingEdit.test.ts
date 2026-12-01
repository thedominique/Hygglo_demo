import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import request from "supertest";
import type pg from "pg";
import { createListingEditRouter, listingEditSchema } from "../../src/listingEdit.ts";

const valid = { title: "  Drill  ", description: "  Two batteries  ", category: "tools", city: "  Stockholm  ", dailyPriceSek: 100, expectedRevision: 1, requestId: "20000000-0000-4000-8000-000000000001" };
test("owner edit schema trims core text and supports preserving photos and dates", () => {
  const parsed = listingEditSchema.parse(valid);
  assert.equal(parsed.title, "Drill"); assert.equal(parsed.city, "Stockholm"); assert.equal(parsed.description, "Two batteries");
  assert.equal(parsed.photoDataUrls, undefined); assert.equal(parsed.availableFrom, undefined);
  assert(listingEditSchema.safeParse({ ...valid, availableFrom: null, availableUntil: null }).success);
  assert(listingEditSchema.safeParse({ ...valid, availableFrom: "2027-01-01", availableUntil: "2027-01-31" }).success);
});
test("owner edit schema rejects hidden owner fields, stale-version omissions and malformed data", () => {
  for (const patch of [{ ownerId: "spoof" }, { revision: 1 }, { expectedRevision: undefined }, { expectedRevision: 0 }, { dailyPriceSek: 10001 }, { dailyPriceSek: 1.5 }, { title: " " }, { photoDataUrls: [] }, { photoDataUrls: Array(6).fill("x") }, { availableFrom: "2027-02-30", availableUntil: "2027-03-01" }, { availableFrom: "2027-02-03", availableUntil: "2027-02-01" }, { availableFrom: "2027-01-01" }]) assert(!listingEditSchema.safeParse({ ...valid, ...patch }).success, JSON.stringify(patch));
});
test("edit router consumes only exact routes and authenticates before parsing bodies", async () => {
  let queries = 0;
  const pool = { query: async () => { queries++; throw new Error("must not query"); } } as unknown as pg.Pool;
  const app = express(); app.use("/v1", createListingEditRouter({ pool }));
  app.use((_req, res) => res.status(418).json({ downstream: true }));
  const path = "/v1/listings/20000000-0000-4000-8000-000000000001/edit";
  for (const method of ["get", "put"] as const) {
    const response = await request(app)[method](path).set("Content-Type", "application/json").send("{bad");
    assert.equal(response.status, 401); assert.equal(response.headers["cache-control"], "no-store");
  }
  assert.equal((await request(app).put(path).set("Origin", "https://evil.example")).status, 403);
  assert.equal((await request(app).post(path)).status, 418);
  assert.equal((await request(app).get(path + "/extra")).status, 418);
  assert.equal((await request(app).get(path.replace("/edit", ""))).status, 418);
  assert.equal(queries, 0);
});
