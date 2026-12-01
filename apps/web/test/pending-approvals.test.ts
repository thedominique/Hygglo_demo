import assert from "node:assert/strict";
import { test } from "node:test";
import type { Booking } from "@demo/contracts";
import { approvalAccountLabel, needsOwnerApproval, pendingApprovalCount, PendingApprovalStore } from "../components/pending-approvals";

const owner = { id: "owner", name: "Owner" }, renter = { id: "renter", name: "Renter" };
const now = Date.parse("2026-11-28T12:00:00Z");
const b = (extra: Partial<Booking> = {}) => ({ status: "pending_approval", paymentStatus: "paid", owner, renter, holdExpiresAt: "2026-11-29T12:00:00Z",
  ownerCredited: false, walletAppliedOre: 0, swishAmountOre: 1000, walletReturnedOre: 0, ...extra }) as Booking;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }

test("only a funded, unexpired request the user owns needs approval", () => {
  assert.equal(needsOwnerApproval(b(), "owner", now), true);
  assert.equal(needsOwnerApproval(b({ paymentStatus: "credited", holdExpiresAt: null }), "owner", now), true);
  assert.equal(needsOwnerApproval(b(), "renter", now), false, "own renter request is not an approval task");
  assert.equal(needsOwnerApproval(b({ holdExpiresAt: "2026-11-28T11:59:59Z" }), "owner", now), false, "expired hold");
  for (const paymentStatus of ["unknown", "pending", "failed", "not_paid", "refunded"] as const) assert.equal(needsOwnerApproval(b({ paymentStatus }), "owner", now), false, paymentStatus);
  for (const status of ["confirmed", "declined", "expired", "cancelled", "pending_payment", "payment_failed"] as const) assert.equal(needsOwnerApproval(b({ status }), "owner", now), false, status);
  assert.equal(pendingApprovalCount([b(), b({ owner: renter, renter: owner }), b({ status: "confirmed" })], "owner", now), 1);
});

test("label names the action, not unread messages", () => {
  assert.equal(approvalAccountLabel("Anna", 0), "My account for Anna");
  assert.equal(approvalAccountLabel("Anna", 1), "My account for Anna, 1 request needs your approval");
  assert.equal(approvalAccountLabel("Anna", 2), "My account for Anna, 2 requests need your approval");
});

test("dot stays while action is needed and clears after approval re-read", async () => {
  let items = [b()];
  const store = new PendingApprovalStore("owner", async () => ({ items }));
  store.start(); await store.refresh();
  assert.equal(store.count(now), 1);
  await store.refresh(true); assert.equal(store.count(now), 1, "viewing does not clear it");
  items = [b({ status: "confirmed" })]; await store.refresh(true);
  assert.equal(store.count(now), 0); store.stop();
});

test("stopped store (user switch/sign-out) aborts and ignores the old user's late result", async () => {
  const late = deferred<{ items: Booking[] }>(); let signal!: AbortSignal;
  const old = new PendingApprovalStore("owner", (s) => { signal = s; return late.promise; });
  old.start(); const pending = old.refresh(); old.stop();
  late.resolve({ items: [b()] }); await pending;
  assert.equal(signal.aborted, true); assert.equal(old.getSnapshot().items, null); assert.equal(old.count(now), 0);
});

test("concurrent consumers share one request; inactive store makes none", async () => {
  let requests = 0;
  const store = new PendingApprovalStore("owner", async () => { requests++; return { items: [] }; });
  await store.refresh(); assert.equal(requests, 0);
  store.start(); const p = store.refresh(); assert.equal(store.refresh(), p); await p; assert.equal(requests, 1); store.stop();
});
