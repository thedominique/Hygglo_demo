import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { startBookingReconciler } from "../../src/bookingPayments.ts";

test("background booking reconciler bounds batches, never overlaps, and drains before stop", async () => {
  let calls = 0; let active = 0; let maxActive = 0; let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const stop = startBookingReconciler({ reconcileBatch: async (limit) => {
    assert.equal(limit, 3); calls++; active++; maxActive = Math.max(maxActive, active);
    await gate; active--;
  } }, () => assert.fail("unexpected failure"), 5);
  await delay(20); assert.equal(calls, 1); assert.equal(maxActive, 1);
  let stopped = false; const draining = stop().then(() => { stopped = true; });
  await delay(5); assert.equal(stopped, false);
  release(); await draining; await delay(15); assert.equal(calls, 1); assert.equal(active, 0);
});
