import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import express from "express";
import request from "supertest";
import type pg from "pg";
import { createRecommendationsRouter } from "../../src/recommendations.ts";

const cookie = `demo_session=${"a".repeat(64)}`;
function server(pool: unknown) { const app = express(); app.use("/v1", createRecommendationsRouter({ pool: pool as pg.Pool })); return app; }
function fakePool(options: { unauthenticated?: boolean; fail?: "session" | "listings"; overflow?: "rentals" } = {}) {
  const commands: pg.QueryConfig[] = []; const releases: boolean[] = [];
  const client = {
    release(discard: boolean) { releases.push(discard); },
    async query(config: pg.QueryConfig & { query_timeout?: number }) {
      commands.push(config); assert.equal(config.query_timeout, 1000);
      const sql = config.text;
      if (sql.includes("FROM demo_sessions")) {
        if (options.fail === "session") throw new Error("private database detail");
        assert.equal(config.values?.length, 1); assert.notEqual(config.values?.[0], "a".repeat(64));
        return { rows: options.unauthenticated ? [] : [{ userId: "current" }] };
      }
      if (sql.includes("FROM listings")) {
        if (options.fail === "listings") throw new Error("private database detail");
        assert.deepEqual(config.values, [501]); return { rows: [] };
      }
      if (sql.includes("FROM demo_bookings")) {
        assert.deepEqual(config.values, [20001]); return { rows: options.overflow === "rentals" ? Array(20001).fill({}) : [] };
      }
      return { rows: [] };
    },
  };
  return { pool: { connect: async () => client }, commands, releases };
}
test("one repeatable-read read-only snapshot, parameterized limits, deadline per SQL command, no mutation modules", async () => {
  const f = fakePool(); const response = await request(server(f.pool)).get("/v1/recommendations").set("Cookie", cookie);
  assert.equal(response.status, 200); assert.deepEqual(response.body, { items: [], source: "none" });
  assert.equal(f.commands[0]!.text, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.equal(f.commands.at(-1)!.text, "COMMIT"); assert.equal(f.commands.length, 7);
  assert.ok(f.commands.every((q) => !q.text.includes("demo_favorites")));
  assert.ok(f.commands.every((q) => /^(BEGIN|SET LOCAL|SELECT|COMMIT)/.test(q.text)));
  assert.deepEqual(f.releases, [false]);
});
test("unavailable auth remains503; invalid session401; post-auth read failure falls back without private error details", async () => {
  for (const [options, status] of [[{ fail: "session" }, 503], [{ unauthenticated: true }, 401], [{ fail: "listings" }, 200]] as const) {
    const f = fakePool(options); const response = await request(server(f.pool)).get("/v1/recommendations").set("Cookie", cookie);
    assert.equal(response.status, status); assert.ok(!JSON.stringify(response.body).includes("private database detail"));
    assert.equal(response.headers["cache-control"], "private, no-store"); assert.match(response.headers.vary ?? "", /Cookie/i);
    if (status === 200) assert.deepEqual(response.body, { items: [], source: "none" });
    assert.deepEqual(f.releases, [Boolean(options.fail)]);
  }
});
test("rental row overflow never computes partial vectors", async () => {
  const f = fakePool({ overflow: "rentals" }); const response = await request(server(f.pool)).get("/v1/recommendations").set("Cookie", cookie);
  assert.equal(response.status, 200); assert.deepEqual(response.body, { items: [], source: "none" });
});
test("250ms connection deadline, at most8 unresolved pg waiters, and late connections are released", async () => {
  const resolutions: ((client: unknown) => void)[] = []; let released = 0;
  const app = server({ connect: () => new Promise((resolve) => { resolutions.push(resolve); }) });
  const start = Date.now();
  const results = await Promise.all(Array.from({ length: 8 }, () => request(app).get("/v1/recommendations").set("Cookie", cookie).then((r) => r)));
  assert.ok(results.every((r) => r.status === 503)); assert.equal(resolutions.length, 8);
  assert.ok(Date.now() - start < 2000);
  assert.equal((await request(app).get("/v1/recommendations").set("Cookie", cookie)).status, 503);
  assert.equal(resolutions.length, 8, "timed-out waiters must still count against the queue bound");
  for (const resolve of resolutions) resolve({ release() { released++; } });
  await delay(0); assert.equal(released, 8);
});
