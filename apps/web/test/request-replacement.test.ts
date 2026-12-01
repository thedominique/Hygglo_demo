import assert from "node:assert/strict";
import { test } from "node:test";
import type { Availability, Booking } from "@demo/contracts";
import { canReplaceRequest, parseSavedReplacement, projectedReplacementWallet, replacementQuote, replacementRangeError, replacementStorageKey, type RequestDraft } from "../lib/request-replacement";
const id = "10000000-0000-4000-8000-000000000001", userId = "10000000-0000-4000-8000-000000000002", listingId = "10000000-0000-4000-8000-000000000003", ownerId = "10000000-0000-4000-8000-000000000004";
const booking = { id, listingId, renter: { id: userId, name: "Renter" }, owner: { id: ownerId, name: "Owner" }, status: "pending_approval", paymentStatus: "paid", holdExpiresAt: "2030-12-20T12:00:00.000Z", totalOre: 10000, walletAppliedOre: 3000, swishAmountOre: 7000, financialPolicyVersion: "original-source-v1", refundPreference: "original" } as Booking;
const draft: RequestDraft = { startDate: "2030-12-01", endDate: "2030-12-02", note: "Preserve this draft", useBalance: true, refundPreference: "wallet", paymentScenario: "error" };
const availability: Availability = { listingId, owner: booking.owner, today: "2030-12-01", maxDate: "2031-12-01", blocked: [], checkoutAvailable: true, checkoutMaxTotalSek: 1000, dailyPriceSek: 150 };

test("only own funded unexpired pending requests are editable, never owners or later states", () => {
  assert.equal(canReplaceRequest(booking, userId, Date.parse("2030-12-01")), true);
  for (const status of ["pending_payment", "confirmed", "expired", "declined", "cancelled", "payment_failed"] as const) assert.equal(canReplaceRequest({ ...booking, status }, userId, 0), false, status);
  assert.equal(canReplaceRequest(booking, ownerId, 0), false);
  assert.equal(canReplaceRequest({ ...booking, paymentStatus: "unknown" }, userId, 0), false);
  assert.equal(canReplaceRequest(booking, userId, Date.parse("2030-12-21")), false);
  assert.equal(canReplaceRequest({ ...booking, holdExpiresAt: null }, userId, 0), false);
  assert.equal(canReplaceRequest({ ...booking, replacementBookingId: ownerId }, userId, 0), false);
});

test("projected balance returns only wallet funds for original-source policy and all funding for wallet/legacy", () => {
  assert.equal(projectedReplacementWallet(5000, booking), 8000);
  assert.equal(projectedReplacementWallet(5000, { ...booking, refundPreference: "wallet" }), 15000);
  assert.equal(projectedReplacementWallet(5000, { ...booking, financialPolicyVersion: "legacy-v1" }), 15000);
  assert.equal(projectedReplacementWallet(5000, { ...booking, swishAmountOre: 0, walletAppliedOre: 10000 }), 15000);
  assert.equal(projectedReplacementWallet(5000, { ...booking, refundPreference: undefined }), 8000);
  assert.deepEqual(replacementQuote(draft, 150, 5000, booking), { days: 2, totalOre: 30000, projectedWalletOre: 8000, walletAppliedOre: 0, swishAmountOre: 30000 });
  assert.equal(replacementQuote({ ...draft, useBalance: false }, 150, 5000, booking).walletAppliedOre, 0);
  assert.equal(replacementQuote(draft, 10, 5000, booking).walletAppliedOre, 2000);
});

test("date validation enforces real dates, 1–30 days, 365-day horizon and current availability", () => {
  assert.equal(replacementRangeError(draft, availability), null);
  for (const patch of [{ endDate: "2030-11-30" }, { startDate: "2030-02-31" }, { startDate: "2030-11-30" }, { endDate: "2031-01-01" }, { endDate: "2031-12-02" }]) assert.ok(replacementRangeError({ ...draft, ...patch }, availability));
  assert.ok(replacementRangeError(draft, { ...availability, blocked: [{ startDate: draft.endDate, endDate: draft.endDate }] }));
  assert.ok(replacementRangeError(draft, { ...availability, availableFrom: draft.endDate }));
  assert.ok(replacementRangeError(draft, { ...availability, availableUntil: draft.startDate }));
});

test("unknown replacement round-trips every exact field and identity, never another account draft", () => {
  const attempt = { oldId: id, payload: { expectedTotalOre: 30000, request: { listingId, requestId: ownerId, startDate: draft.startDate, endDate: draft.endDate, note: draft.note, useBalance: true, expectedWalletAppliedOre: 8000, refundPreference: "wallet", paymentScenario: "error" } } };
  const saved = { userId, oldId: id, draft, attempt, replacementId: null };
  const text = JSON.stringify(saved);
  assert.deepEqual(parseSavedReplacement(text, userId, id, listingId), saved);
  assert.equal(parseSavedReplacement(text, ownerId, id, listingId), null);
  assert.equal(parseSavedReplacement(text, userId, ownerId, listingId), null);
  assert.equal(parseSavedReplacement(text, userId, id, ownerId), null);
  assert.equal(parseSavedReplacement(text.replace('"expectedTotalOre":30000', '"expectedTotalOre":-1'), userId, id, listingId), null);
  assert.notEqual(replacementStorageKey(userId, id), replacementStorageKey(ownerId, id));
  assert.deepEqual(parseSavedReplacement(JSON.stringify({ ...saved, attempt: null }), userId, id, listingId)?.draft, draft);
  assert.equal(parseSavedReplacement("not json", userId, id, listingId), null);
});
