import assert from "node:assert/strict";
import { test } from "node:test";
import type { Availability, Booking, BookingCreate } from "@demo/contracts";
import { canRetryFailedPayment, freshFailedPaymentRequest } from "../components/checkout-failed-retry";

const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", listingId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const original: BookingCreate = { listingId, startDate: "2026-12-01", endDate: "2026-12-02", requestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", useBalance: false, expectedWalletAppliedOre: 0, expectedTotalOre: 30000, paymentFlow: "qr", paymentScenario: "error", refundPreference: "wallet", note: "Reviewed note" };
const booking = { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", listingId, renter: { id: userId }, startDate: original.startDate, endDate: original.endDate, status: "payment_failed", paymentStatus: "failed", paymentChoice: "error", paymentFlow: "qr", totalOre: 30000, walletAppliedOre: 0, swishAmountOre: 30000 } as Booking;
const availability: Availability = { listingId, owner: { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", name: "Owner" }, today: "2026-11-29", maxDate: "2027-11-29", blocked: [], dailyPriceSek: 150, checkoutAvailable: true, checkoutMaxTotalSek: 1000 };
const args = { booking, original, availability, userId, balanceOre: 0, requestId: "ffffffff-ffff-4fff-8fff-ffffffffffff" };

test("new failure retry is a fresh QR request with reviewed fields, never a failed phone choice", () => {
  const body = freshFailedPaymentRequest(args);
  assert.notEqual(body.requestId, original.requestId);
  assert.equal(body.paymentFlow, "qr"); assert.equal(body.expectedTotalOre, booking.totalOre);
  for (const key of ["startDate", "endDate", "note", "refundPreference"] as const) assert.equal(body[key], original[key]);
  assert.equal(body.paymentScenario, undefined); assert.equal("paymentChoice" in body, false); assert.equal("token" in body, false);
  assert.equal(original.paymentScenario, "error", "old payload stays untouched");
});

test("only authoritative FAILED status can offer fresh retry", () => {
  assert.equal(canRetryFailedPayment(booking), true);
  assert.equal(canRetryFailedPayment(booking, true), false); assert.equal(canRetryFailedPayment(null), false);
  for (const paymentStatus of ["unknown", "pending", "paid", "refunded", "credited", "not_paid"] as const) assert.equal(canRetryFailedPayment({ ...booking, paymentStatus }), false);
  for (const status of ["pending_payment", "pending_approval", "confirmed", "declined", "cancelled", "expired"] as const) assert.equal(canRetryFailedPayment({ ...booking, status }), false);
});

test("quote, dates, capabilities or identity drift returns review rather than a changed payment", () => {
  for (const change of [
    { dailyPriceSek: 151 }, { dailyPriceSek: undefined }, { checkoutAvailable: false }, { checkoutMaxTotalSek: 1 },
    { today: "2026-12-02" }, { maxDate: "2026-12-01" }, { blocked: [{ startDate: "2026-12-01", endDate: "2026-12-01" }] },
    { availableFrom: "2026-12-02" }, { availableUntil: "2026-12-01" },
  ]) assert.throws(() => freshFailedPaymentRequest({ ...args, availability: { ...availability, ...change } }));
  assert.throws(() => freshFailedPaymentRequest({ ...args, original: { ...original, paymentIdentity: "bankid-test" } }), /BankID TEST/);
  assert.equal(freshFailedPaymentRequest({ ...args, original: { ...original, paymentIdentity: "bankid-test" }, availability: { ...availability, bankidTestAvailable: true } }).paymentIdentity, "bankid-test");
});

test("other accounts, missing old review, duplicate ids, changed failure and old mixed requests cannot create retry", () => {
  for (const change of [
    { userId: listingId }, { original: null }, { requestId: original.requestId },
    { booking: { ...booking, paymentStatus: "unknown" as const } }, { booking: { ...booking, walletAppliedOre: 100 } },
    { booking: { ...booking, swishAmountOre: 29900 } }, { original: { ...original, startDate: "2026-12-02" } },
    { original: { ...original, expectedTotalOre: 29900 } }, { original: { ...original, useBalance: true } },
  ]) assert.throws(() => freshFailedPaymentRequest({ ...args, ...change }));
});
