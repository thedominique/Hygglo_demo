import assert from "node:assert/strict";
import { test } from "node:test";
import { ToastQueue } from "../lib/toast-queue";
import { PendingApprovalStore } from "../components/pending-approvals";
import type { Booking } from "@demo/contracts";

function clock() {
  let t = 0, seq = 0;
  const jobs = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: { set: (fn: () => void, ms: number) => { jobs.set(++seq, { at: t + ms, fn }); return seq; }, clear: (h: unknown) => { jobs.delete(h as number); }, now: () => t },
    advance(ms: number) { const end = t + ms; for (;;) { const next = [...jobs].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!next) break; jobs.delete(next[0]); t = next[1].at; next[1].fn(); } t = end; },
    pending: () => jobs.size,
  };
}

test("a toast auto-dismisses after 3 seconds", () => {
  const c = clock(), q = new ToastQueue(3000, 3, c.timers);
  q.show({ key: "a", text: "A" });
  c.advance(2999); assert.equal(q.current()?.key, "a");
  c.advance(1); assert.equal(q.current(), null);
});

test("duplicate keys are shown once (idempotent marker consumption)", () => {
  const c = clock(), q = new ToastQueue(3000, 3, c.timers);
  assert.equal(q.show({ key: "published:1", text: "x" }), true);
  assert.equal(q.show({ key: "published:1", text: "x" }), false);
  c.advance(3000);
  assert.equal(q.show({ key: "published:1", text: "x" }), false);
  assert.equal(q.current(), null);
});

test("rapid toasts cap at 3 with one visible at a time, in order", () => {
  const c = clock(), q = new ToastQueue(3000, 3, c.timers);
  for (const k of ["1", "2", "3", "4", "5"]) q.show({ key: k, text: k });
  assert.equal(q.size(), 3);
  assert.equal(q.current()?.key, "1");
  c.advance(3000); assert.equal(q.current()?.key, "4");
  c.advance(3000); assert.equal(q.current()?.key, "5");
  c.advance(3000); assert.equal(q.current(), null);
});

test("pointer hover pauses and resumes with the remaining time", () => {
  const c = clock(), q = new ToastQueue(3000, 3, c.timers);
  q.show({ key: "a", text: "A" });
  c.advance(1000); q.pause(); c.advance(10_000);
  assert.equal(q.current()?.key, "a");
  q.resume(); c.advance(1999); assert.equal(q.current()?.key, "a");
  c.advance(1); assert.equal(q.current(), null);
});

test("close cancels pending toasts and timers and ignores later shows (account switch)", () => {
  const c = clock(), q = new ToastQueue(3000, 3, c.timers);
  q.show({ key: "a", text: "A" }); q.show({ key: "b", text: "B" });
  q.close();
  assert.equal(q.current(), null); assert.equal(c.pending(), 0);
  assert.equal(q.show({ key: "c", text: "C" }), false);
});

const owner = { id: "owner", name: "Owner" }, renter = { id: "renter", name: "Renter" };
const req = (id: string, extra: Partial<Booking> = {}) => ({ id, status: "pending_approval", paymentStatus: "paid", owner, renter, holdExpiresAt: null,
  ownerCredited: false, walletAppliedOre: 0, swishAmountOre: 1000, walletReturnedOre: 0, ...extra }) as Booking;

test("first load baselines old pending requests; only newly seen incoming ones are announced once", async () => {
  let items: Booking[] = [req("old1"), req("old2")];
  const store = new PendingApprovalStore("owner", async () => ({ items }));
  const seen: string[][] = [];
  store.onArrival((ids) => seen.push(ids));
  store.start(); await store.refresh();
  assert.deepEqual(seen, []);
  items = [req("old1"), req("old2"), req("new1"), req("mine", { owner: renter, renter: owner })];
  await store.refresh(true);
  assert.deepEqual(seen, [["new1"]]);
  await store.refresh(true);
  assert.deepEqual(seen, [["new1"]], "the same request is not re-announced");
  items = [req("unfunded", { paymentStatus: "pending" })];
  await store.refresh(true);
  assert.deepEqual(seen, [["new1"]], "unfunded requests are not actionable");
});

test("a new identity's store baselines again instead of toasting the other account's requests", async () => {
  const items = [req("x")];
  const a = new PendingApprovalStore("owner", async () => ({ items }));
  const seen: string[][] = [];
  a.onArrival((ids) => seen.push(ids));
  a.start(); await a.refresh();
  a.stop();
  const b = new PendingApprovalStore("owner", async () => ({ items: [...items, req("y")] }));
  b.onArrival((ids) => seen.push(ids));
  b.start(); await b.refresh();
  assert.deepEqual(seen, []);
});
