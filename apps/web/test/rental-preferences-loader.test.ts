import assert from "node:assert/strict";
import { test } from "node:test";
import type { Booking } from "@demo/contracts";
import { anonymousRentalHistory, loadRentalHistory, visibleRentalHistory, type RentalHistoryState } from "../components/rental-preferences-loader";

const me = "00000000-0000-4000-8000-000000000001", other = "00000000-0000-4000-8000-000000000002";
const user = (id: string) => ({ id, name: "Demo" });
const booking: Booking = {
  id: "00000000-0000-4000-8000-000000000003", listingId: "00000000-0000-4000-8000-000000000004", listingTitle: "Camera",
  renter: user(me), owner: user(other), startDate: "2026-11-20", endDate: "2026-11-21", days: 2, dailyPriceSek: 100, totalPriceSek: 200,
  status: "confirmed", paymentStatus: "paid", environment: "mss", payment: null,
  totalOre: 20000, walletAppliedOre: 0, swishAmountOre: 20000, walletReturnedOre: 0, fundingSource: "swish", ownerCredited: false,
  approvedAt: null, holdExpiresAt: null, createdAt: "2026-11-19T12:00:00Z",
};
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("single private cancellable request validates contract and removes owner-only rows", async () => {
  const states: RentalHistoryState[] = [];
  let count = 0;
  const cancel = loadRentalHistory(me, async (path, options) => {
    count++;
    assert.equal(path, "/bookings");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
    return { items: [booking, { ...booking, renter: user(other), owner: user(me) }] };
  }, (state) => states.push(state));
  await flush();
  assert.equal(count, 1);
  assert.deepEqual(states.map((state) => state.status), ["loading", "ready"]);
  assert.deepEqual(states[1]!.items, [booking]);
  cancel();
});

test("failures and invalid response use neutral error state, not a fictional profile", async () => {
  for (const request of [async () => { throw new Error("offline"); }, async () => ({ items: [{ ...booking, status: "imaginary" }] })]) {
    const states: RentalHistoryState[] = [];
    loadRentalHistory(me, request, (state) => states.push(state));
    await flush();
    assert.equal(states.at(-1)!.status, "error");
    assert.deepEqual(states.at(-1)!.items, []);
  }
});

test("logout or account switch hides old history synchronously before cleanup", () => {
  const old: RentalHistoryState = { userId: me, status: "ready", items: [booking] };
  assert.equal(visibleRentalHistory(old, null), anonymousRentalHistory);
  assert.deepEqual(visibleRentalHistory(old, other), { userId: other, status: "loading", items: [] });
  assert.equal(visibleRentalHistory(old, me), old);
});

test("abort rejects stale completions even when the transport ignores cancellation", async () => {
  const states: RentalHistoryState[] = [];
  let resolveOld!: (value: unknown) => void;
  let oldSignal: AbortSignal | undefined;
  const cancelOld = loadRentalHistory(me, async (_path, options) => {
    oldSignal = options.signal as AbortSignal;
    return new Promise((resolve) => { resolveOld = resolve; });
  }, (state) => states.push(state));
  cancelOld();
  assert.equal(oldSignal!.aborted, true);
  const cancelNew = loadRentalHistory(other, async () => ({ items: [{ ...booking, renter: user(other), owner: user(me) }] }), (state) => states.push(state));
  await flush();
  resolveOld({ items: [booking] });
  await flush();
  assert.equal(states.at(-1)!.userId, other);
  assert.equal(states.filter((state) => state.userId === me).length, 1);
  cancelNew();
});

test("aborted failures do not publish errors after unmount", async () => {
  const states: RentalHistoryState[] = [];
  let reject!: (error: Error) => void;
  const cancel = loadRentalHistory(me, async () => new Promise((_resolve, fail) => { reject = fail; }), (state) => states.push(state));
  cancel();
  reject(new Error("aborted"));
  await flush();
  assert.deepEqual(states.map((state) => state.status), ["loading"]);
});
