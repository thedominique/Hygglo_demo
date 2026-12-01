import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { AUTO_CLOSE_FINAL_MS, AUTO_CLOSE_MS, autoCloseDelayMs, autoCloseKey, createAutoClose } from "../components/checkout-auto-close";

const fake = () => {
  let now = 0; let next = 1; const jobs = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: { set: (fn: () => void, ms: number) => { jobs.set(next, { at: now + ms, fn }); return next++; }, clear: (h: unknown) => { jobs.delete(h as number); } },
    tick(ms: number) { now += ms; for (const [id, j] of [...jobs]) if (j.at <= now) { jobs.delete(id); j.fn(); } },
  };
};
const bk = (o: object = {}) => ({ id: "b1", status: "pending_approval", paymentStatus: "paid", walletReturnedOre: 0, originalRefundOre: 0, ...o });

const DEC = "b1:declined:100:0";
test("successful payment closes at 30000 ms, not 29999", () => {
  const c = fake(); let closed = 0; const a = createAutoClose(() => closed++, c.timers);
  a.arm(autoCloseKey(bk(), "sent", false)); c.tick(10000); c.tick(10000); c.tick(9999); assert.equal(closed, 0); c.tick(1); assert.equal(closed, 1);
  assert.equal(AUTO_CLOSE_MS, 30000);
});
test("declined/refunded closes at 10000 ms, not 9999", () => {
  const c = fake(); let closed = 0; const a = createAutoClose(() => closed++, c.timers);
  a.arm(DEC); c.tick(AUTO_CLOSE_FINAL_MS - 1); assert.equal(closed, 0); c.tick(1); assert.equal(closed, 1);
  assert.equal(autoCloseDelayMs(autoCloseKey(bk({ status: "declined", paymentStatus: "refunded", originalRefundOre: 5 }), "closed", false)!), 10000);
  for (const status of ["pending_approval", "confirmed"]) assert.equal(autoCloseDelayMs(autoCloseKey(bk({ status }), "sent", false)!), 30000);
});
test("keep open cancels the close", () => {
  const c = fake(); let closed = 0; const a = createAutoClose(() => closed++, c.timers);
  a.arm("b1:confirmed:paid"); c.tick(5000); a.keepOpen(); c.tick(60000); assert.equal(closed, 0); assert.equal(a.isKept(), true);
});
test("a new terminal state restarts the countdown and clears keep open", () => {
  const c = fake(); let closed = 0; const a = createAutoClose(() => closed++, c.timers);
  a.arm("b1:confirmed:paid"); c.tick(8000); a.keepOpen(); a.arm("b1:confirmed:paid"); a.arm(DEC); assert.equal(a.isKept(), false);
  c.tick(9999); assert.equal(closed, 0); c.tick(1); assert.equal(closed, 1);
});
test("restart drops the stale timer; dispose cancels", () => {
  const c = fake(); let closed = 0; const a = createAutoClose(() => closed++, c.timers);
  a.arm("b1:confirmed:paid"); c.tick(6000); a.arm(DEC); c.tick(9999); assert.equal(closed, 0); c.tick(1); assert.equal(closed, 1); closed = 0;
  a.arm("b1:confirmed:paid"); c.tick(6000); a.dispose(); c.tick(60000); assert.equal(closed, 0);
  a.arm("b1:confirmed:paid"); c.tick(6000); a.arm("b2:confirmed:paid"); c.tick(29999); assert.equal(closed, 0);
  a.dispose(); c.tick(60000); assert.equal(closed, 0);
});
test("null key (unknown, pending, submitting, failed) never closes", () => {
  const c = fake(); let closed = 0; const a = createAutoClose(() => closed++, c.timers);
  a.arm(null); c.tick(60000); assert.equal(closed, 0);
  assert.equal(autoCloseKey(null, "pending", false), null);
  assert.equal(autoCloseKey(bk({ status: "pending_payment", paymentStatus: "unknown" }), "pending", false), null);
  assert.equal(autoCloseKey(bk({ status: "payment_failed", paymentStatus: "failed" }), "failed", false), null);
  assert.equal(autoCloseKey(bk(), "sent", true), null);
  assert.equal(autoCloseKey(bk({ status: "declined", paymentStatus: "paid", originalRefundOre: 10000 }), "closed", false), null, "a partial figure alone is not settlement");
  assert.equal(autoCloseKey(bk({ status: "declined", paymentStatus: "unknown", originalRefundOre: 10000 }), "closed", false), null);
  assert.equal(autoCloseKey(bk({ status: "declined", paymentStatus: "paid" }), "closed", false), null, "declined without a persisted refund is not auto-closed");
});
test("paid and declined-with-refund have distinct keys", () => {
  const paid = autoCloseKey(bk(), "sent", false); const dec = autoCloseKey(bk({ status: "declined", paymentStatus: "refunded", originalRefundOre: 60000 }), "closed", false);
  assert.ok(paid && dec && paid !== dec);
});
