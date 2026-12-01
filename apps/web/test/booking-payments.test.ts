import assert from "node:assert/strict";
import { test } from "node:test";
import { bookingSchema, type Booking } from "@demo/contracts";
import { BookingAttempt, bookingStatusDetail, bookingStatusLabel, canCancelBooking, checkoutQuote, parseSavedCheckout } from "../components/listing-booking-flow";

const listingId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const requestId = "00000000-0000-4000-8000-000000000003";
const base: Booking = bookingSchema.parse({
  id: requestId, listingId, listingTitle: "Fictional drill", renter: { id: userId, name: "Renter" }, owner: { id: listingId, name: "Owner" },
  startDate: "2027-01-02", endDate: "2027-01-02", days: 1, dailyPriceSek: 150, totalPriceSek: 150,
  status: "pending_payment", paymentStatus: "pending", environment: "mss", payment: null,
  totalOre: 15000, walletAppliedOre: 10000, swishAmountOre: 5000, walletReturnedOre: 0,
  fundingSource: "mixed", ownerCredited: false, approvedAt: null, holdExpiresAt: null, createdAt: "2026-11-27T12:00:00Z",
});

test("wallet checkout explicitly opts in, uses integer ore and never requests a zero-value Swish payment", () => {
  assert.deepEqual(checkoutQuote(150, 10000, false), { totalOre: 15000, walletAppliedOre: 0, swishAmountOre: 15000 });
  assert.deepEqual(checkoutQuote(150, 10000, true), { totalOre: 15000, walletAppliedOre: 10000, swishAmountOre: 5000 });
  assert.deepEqual(checkoutQuote(150, 50000, true), { totalOre: 15000, walletAppliedOre: 15000, swishAmountOre: 0 });
  assert.deepEqual(checkoutQuote(150, 9999, true), { totalOre: 15000, walletAppliedOre: 9999, swishAmountOre: 5001 });
});

test("payment confirmation and owner approval are visibly separate; legacy rows are never shown paid", () => {
  assert.equal(bookingStatusLabel(base), "Verifying test payment");
  assert.match(bookingStatusLabel({ ...base, paymentStatus: "unknown" }), /unknown/);
  assert.match(bookingStatusDetail(base), /not confirmed/);
  const funded = { ...base, status: "pending_approval", paymentStatus: "paid" } as Booking;
  assert.equal(bookingStatusLabel(funded), "Paid · awaiting owner approval");
  assert.match(bookingStatusDetail(funded), /24 hours/);
  assert.equal(canCancelBooking(funded), true);
  const confirmed = { ...funded, status: "confirmed", ownerCredited: true } as Booking;
  assert.equal(bookingStatusLabel(confirmed), "Booking confirmed");
  assert.equal(canCancelBooking(confirmed), false);
  assert.match(bookingStatusDetail(confirmed), /no automatic payout/);
  const legacy = { ...confirmed, paymentStatus: "not_paid", environment: null, ownerCredited: false } as Booking;
  assert.equal(bookingStatusLabel(legacy), "Legacy reservation · not paid");
  assert.match(bookingStatusDetail(legacy), /never paid/);
  assert.equal(canCancelBooking(legacy), true);
  assert.match(bookingStatusDetail({ ...base, status: "declined", paymentStatus: "credited", walletReturnedOre: 15000 }), /not refunded to a bank/);
  assert.equal(bookingStatusLabel({ ...base, status: "declined", paymentStatus: "refunded", originalRefundOre: 5000 }), "Declined · refund simulated");
});

test("a lost response or login interruption preserves the exact id and wallet quote for same-tab recovery", () => {
  const request = { listingId, requestId, startDate: base.startDate, endDate: base.endDate, useBalance: true, expectedWalletAppliedOre: 10000 };
  const saved = { request, userId, selection: { startDate: base.startDate, endDate: base.endDate }, bookingId: null };
  assert.deepEqual(parseSavedCheckout(JSON.stringify(saved), listingId), saved);
  assert.deepEqual(parseSavedCheckout(JSON.stringify({ ...saved, bookingId: requestId }), listingId)?.request, request);
  assert.equal(parseSavedCheckout(JSON.stringify(saved), userId), null, "never restore an attempt onto another listing");
  assert.equal(parseSavedCheckout(JSON.stringify({ ...saved, userId: null }), listingId), null, "submitted requests must identify their original renter");
  assert.equal(parseSavedCheckout(JSON.stringify({ ...saved, request: { ...request, expectedWalletAppliedOre: -1 } }), listingId), null);
  assert.equal(parseSavedCheckout("bad JSON", listingId), null);
  assert.equal(parseSavedCheckout(null, listingId), null);
  const guest = { ...saved, userId: null, request: null };
  assert.deepEqual(parseSavedCheckout(JSON.stringify(guest), listingId), guest, "dates survive login before a payment attempt starts");
  let next = 0;
  const attempt = new BookingAttempt(() => `attempt-${++next}`);
  const id = attempt.begin(); attempt.settle("unknown"); attempt.settle("login");
  assert.equal(attempt.begin(), id); assert.equal(attempt.pendingUnknown, true);
});
