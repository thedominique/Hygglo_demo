import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import type pg from "pg";
import request from "supertest";
import { createRecommendationOutcomesRouter, statsSql } from "../../src/recommendationOutcomes.ts";
import { completedRentalSql } from "../../src/rentalHistory.ts";

test("outcome acquisition deadline bounds eight unresolved waiters and releases late clients", async () => {
  const waiters: Array<(client: pg.PoolClient) => void> = [];
  const pool = { connect: () => new Promise<pg.PoolClient>(resolve => waiters.push(resolve)) } as unknown as pg.Pool;
  const app = express(); app.use(createRecommendationOutcomesRouter({ pool }));
  const get = () => request(app).get("/recommendation-stats").set("Cookie", `demo_session=${"a".repeat(64)}`);
  const responses = await Promise.all(Array.from({ length: 8 }, get));
  assert.ok(responses.every(res => res.status === 503));
  assert.equal(waiters.length, 8);
  assert.equal((await get()).status, 503); assert.equal(waiters.length, 8);
  let released = 0;
  for (const resolve of waiters) resolve({ release: () => { released++; } } as unknown as pg.PoolClient);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(released, 8);
  const next = get().then(res => res);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(waiters.length, 9);
  assert.equal((await next).status, 503);
  waiters[8]!({ release: () => { released++; } } as unknown as pg.PoolClient);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(released, 9);
});

test("stats use shared completion qualification and booking creation attribution window", () => {
  assert.ok(statsSql.includes(completedRentalSql("b")));
  assert.ok(statsSql.includes("i.shown_at<c.created_at"));
  assert.ok(statsSql.includes("i.shown_at>=c.created_at-make_interval(days=>$2)"));
});
