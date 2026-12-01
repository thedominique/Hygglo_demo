import assert from "node:assert/strict";
import { test } from "node:test";
import type pg from "pg";
import { budgetedListingSuggestion, listingAiLimits } from "../../src/listingAiBudget.ts";

const categories = [{ slug: "tools", name: "Tools" }];
test("listing AI limits have conservative defaults, explicit positive integers and hard maxima", () => {
  assert.deepEqual(listingAiLimits({}), { total: 50, daily: 20, userDaily: 5 });
  assert.deepEqual(listingAiLimits({ LISTING_AI_TOTAL_LIMIT: "1", LISTING_AI_DAILY_LIMIT: "500", LISTING_AI_USER_DAILY_LIMIT: "50" }), { total: 1, daily: 500, userDaily: 50 });
  for (const [key, max] of [["LISTING_AI_TOTAL_LIMIT", 5000], ["LISTING_AI_DAILY_LIMIT", 500], ["LISTING_AI_USER_DAILY_LIMIT", 50]] as const) {
    for (const value of ["", "0", "-1", "1.5", " 1", "01", "1e2", "Infinity", String(max + 1), "9007199254740993"]) assert.equal(listingAiLimits({ [key]: value }), null, `${key}=${value}`);
    assert.notEqual(listingAiLimits({ [key]: String(max) }), null);
  }
});
test("missing key and broken database fail closed without provider calls and release process slots", async () => {
  let connections = 0; let calls = 0;
  const pool = { connect: async () => { connections++; throw new Error("database down"); } } as unknown as pg.Pool;
  const fetch: typeof globalThis.fetch = async () => { calls++; throw new Error("must not call"); };
  assert.equal((await budgetedListingSuggestion(pool, "user", "Drill", Buffer.from("photo"), categories, { fetch })).source, "title");
  assert.equal(connections, 0);
  for (let n = 0; n < 4; n++) assert.equal((await budgetedListingSuggestion(pool, "user", "Drill", Buffer.from("photo"), categories, { apiKey: "mock", fetch })).source, "title");
  assert.equal(connections, 4); assert.equal(calls, 0);
});
test("ambiguous COMMIT never sends provider IO and always releases the client", async () => {
  let calls = 0; let releases = 0; let inserts = 0;
  const client = {
    query: async (sql: string) => {
      if (sql === "COMMIT") throw new Error("commit response lost");
      if (sql.startsWith("SELECT id")) return { rowCount: 1, rows: [{ id: 1 }] };
      if (sql.startsWith("SELECT suggestion")) return { rows: [] };
      if (sql.startsWith("SELECT count")) return { rows: [{ total: 0, daily: 0, user_daily: 0 }] };
      if (sql.startsWith("INSERT")) { inserts++; return { rows: [{ id: "1" }] }; }
      return { rows: [] };
    },
    release: () => { releases++; },
  };
  const pool = { connect: async () => client } as unknown as pg.Pool;
  assert.equal((await budgetedListingSuggestion(pool, "user", "Drill", Buffer.from("photo"), categories, { apiKey: "mock", fetch: async () => { calls++; throw Error("must not call"); } })).source, "title");
  assert.equal(inserts, 1); assert.equal(calls, 0); assert.equal(releases, 1);
});
