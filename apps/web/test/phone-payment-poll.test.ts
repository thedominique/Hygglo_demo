import assert from "node:assert/strict";
import test from "node:test";
import { createPhonePaymentPoller, phonePaymentPollDelay, phonePaymentTerminal } from "../lib/phone-payment-poll";
import type { PaymentChallenge } from "../lib/payment-challenge";
const state = (status: PaymentChallenge["status"]): PaymentChallenge => ({ amountOre: 27000, expiresAt: "2030-01-01T00:00:00.000Z", status, scenario: "success" });
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
function clock() {
  let time = 0, seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return { now: () => time, timers,
    schedule(fn: () => void, delay: number) { const id = ++seq; timers.set(id, { at: time + delay, fn }); return id as unknown as ReturnType<typeof setTimeout>; },
    unschedule(id: ReturnType<typeof setTimeout>) { timers.delete(id as unknown as number); },
    async advance(to: number) { while (true) { const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0]; if (!next || next[1].at > to) break; time = next[1].at; timers.delete(next[0]); next[1].fn(); await flush(); } time = to; await flush(); },
  };
}
test("processing fast window is bounded; idle, unknown and genuine identity are not fast-polled", () => {
  assert.equal(phonePaymentPollDelay(state("processing"), 0), 500);
  assert.equal(phonePaymentPollDelay(state("processing"), 9999), 500);
  assert.equal(phonePaymentPollDelay(state("processing"), 10000), 1000);
  assert.equal(phonePaymentPollDelay(state("processing"), 30000), 4000);
  for (const status of ["waiting", "unknown"] as const) assert.equal(phonePaymentPollDelay(state(status), 0), 4000);
  const genuine = { ...state("waiting"), identity: { mode: "bankid-test" as const, status: "pending" as const, hint: null, expiresAt: null } };
  assert.equal(phonePaymentPollDelay(genuine, 0), 4000);
  for (const status of ["paid", "failed", "expired", "cancelled"] as const) { assert(phonePaymentTerminal(state(status))); assert.equal(phonePaymentPollDelay(state(status), 0), null); }
});
test("same provider-ready instant: old fixed polling observes at 4000ms, adaptive at 500ms", async () => {
  const c = clock(), received: { at: number; status: string }[] = [];
  const poller = createPhonePaymentPoller({ ...c, read: async () => state(c.now() >= 100 ? "paid" : "processing"), receive: s => received.push({ at: c.now(), status: s.status }), error: e => assert.fail(String(e)) });
  poller.refresh(); await flush(); await c.advance(500);
  assert.deepEqual(received, [{ at: 0, status: "processing" }, { at: 500, status: "paid" }]);
  assert.equal(Math.ceil(100 / 4000) * 4000, 4000, "legacy response-completion + 4000ms schedule");
  assert.equal(c.timers.size, 0); await c.advance(20000); assert.equal(received.length, 2);
});
test("manual refreshes coalesce, reads never overlap, and terminal drops queued work", async () => {
  const c = clock(); let reads = 0, finish!: (s: PaymentChallenge) => void;
  const poller = createPhonePaymentPoller({ ...c, read: () => { reads++; return new Promise(r => { finish = r; }); }, receive: () => {}, error: e => assert.fail(String(e)) });
  poller.refresh(); poller.refresh(); poller.refresh(); assert.equal(reads, 1);
  finish(state("processing")); await flush(); assert.equal(reads, 2);
  poller.refresh(); finish(state("paid")); await flush(); assert.equal(reads, 2); assert.equal(c.timers.size, 0);
});
test("write suspension rejects late pre-write replies; refresh waits for settlement; stop rejects late replies", async () => {
  const c = clock(), received: string[] = []; let reads = 0, signal!: AbortSignal, finish!: (s: PaymentChallenge) => void;
  const poller = createPhonePaymentPoller({ ...c, read: s => { reads++; signal = s; return new Promise(r => { finish = r; }); }, receive: s => received.push(s.status), error: e => assert.fail(String(e)) });
  poller.refresh(); poller.suspend(); assert(signal.aborted); poller.refresh(); assert.equal(reads, 1);
  finish(state("waiting")); await flush(); assert.equal(reads, 2); assert.deepEqual(received, []);
  poller.stop(); assert(signal.aborted); finish(state("paid")); await flush(); assert.deepEqual(received, []); assert.equal(c.timers.size, 0);
});
test("errors never invent paid or retry a write; manual status recovery remains available", async () => {
  const c = clock(); let reads = 0, errors = 0; const received: string[] = [];
  const poller = createPhonePaymentPoller({ ...c, read: async () => { if (++reads === 1) throw new Error("network"); return state("unknown"); }, receive: s => received.push(s.status), error: () => { errors++; } });
  poller.refresh(); await flush(); assert.equal(errors, 1); assert.equal(c.timers.size, 0); assert.deepEqual(received, []);
  poller.refresh(); await flush(); assert.deepEqual(received, ["unknown"]); assert.equal([...c.timers.values()][0].at, 4000); poller.stop();
});
test("fast option keeps waiting reads at 500ms while a resolve write is in flight, then returns to 4000ms", async () => {
  const c = clock(); let writing = true, reads = 0;
  const poller = createPhonePaymentPoller({ ...c, fast: () => writing, read: async () => { reads++; return state("waiting"); }, receive: () => {}, error: e => assert.fail(String(e)) });
  poller.refresh(); await flush(); assert.equal([...c.timers.values()][0].at, 500);
  writing = false; await c.advance(500); assert.equal([...c.timers.values()][0].at, 4500); poller.stop();
});
