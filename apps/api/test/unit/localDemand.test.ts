import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateDemand, recognizeDemand, type DemandEvidence } from "../../src/localDemandRules.ts";
import { demandSignalRequestSchema, demandQuerySchema } from "@demo/contracts";
import express from "express";
import request from "supertest";
import type pg from "pg";
import { createLocalDemandRouter } from "../../src/localDemand.ts";
const now = Date.parse("2026-11-28T12:00:00Z");
const row = (actor: string, source: "search" | "wanted" = "search", days = 1): DemandEvidence => ({ actor, source, intentId: "car-jack", city: "Stockholm", seen: new Date(now - days * 86400000).toISOString() });
test("interpretable English and Swedish rules never return input text", () => {
  assert.equal(recognizeDemand("domkraft please call private@example.test")[0]?.id, "car-jack");
  assert.equal(recognizeDemand("car jack")[0]?.id, "car-jack");
  assert.equal(recognizeDemand("bildäck")[0]?.id, "tyres");
  assert.equal(recognizeDemand("tyres")[0]?.id, "tyres");
  assert.deepEqual(recognizeDemand("unknown private@example.test"), []);
});
test("threshold counts unique accounts across wanted and search, expires at 30 days", () => {
  const below = aggregateDemand([row("a"), row("a", "wanted"), row("b"), row("old", "search", 31)], now)[0]!;
  assert.equal(below.distinctAccounts, 2); assert.equal(below.promotable, false);
  assert.equal(below.searchAccounts, 2); assert.equal(below.wantedAccounts, 1);
  assert.equal(aggregateDemand([row("a"), row("b"), row("c")], now)[0]!.promotable, true);
  assert.ok(!JSON.stringify(below).includes('"actor"'));
});
test("locations separate support, equal counts rank by recency", () => {
  const other = { ...row("c"), city: "Malmö" };
  const groups = aggregateDemand([row("a", "search", 4), row("b", "wanted", 4), other], now);
  assert.equal(groups.length, 2); assert.equal(groups[0]!.city, "Stockholm");
  assert.ok(groups.every(group => !group.promotable));
});
test("strict schemas reject client result counts, identity, addresses, oversized pages", () => {
  assert.equal(demandSignalRequestSchema.safeParse({ query: { q: "domkraft", total: 0 } }).success, false);
  assert.equal(demandSignalRequestSchema.safeParse({ query: {}, userId: "fake" }).success, false);
  assert.equal(demandSignalRequestSchema.safeParse({ query: {}, source: "ai-search" }).success, true);
  assert.equal(demandQuerySchema.safeParse({ city: "Main Street 17" }).success, false);
  assert.equal(demandQuerySchema.safeParse({ limit: 25 }).success, false);
});
test("failed acquisition fails closed without recording or publishing a technical failure", async () => {
  const app = express(); let connects = 0;
  const pool = { connect: async () => { connects++; throw new Error("private connection detail"); } } as unknown as pg.Pool;
  app.use("/v1", createLocalDemandRouter({ pool }));
  const response = await request(app).post("/v1/demand-signals").set("Cookie", `demo_session=${"a".repeat(64)}`).send({ query: { q: "domkraft", city: "Stockholm" } });
  assert.equal(response.status, 503); assert.equal(connects, 1); assert.ok(!JSON.stringify(response.body).includes("private connection"));
  assert.equal((await request(app).get("/v1/demand")).status, 401); assert.equal(connects, 1);
});
