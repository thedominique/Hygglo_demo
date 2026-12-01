import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerPricingSummary } from "../components/account-dashboard-pricing";

const booking = { owner: { id: "owner", name: "Owner" }, ownerCredited: false,
  pricing: { policyVersion: "owner20-v1" as const, rentalSubtotalOre: 10000, renterBookingFeeOre: 0, ownerServiceFeeOre: 2000, ownerNetOre: 8000, totalChargeOre: 10000 } };
test("owner preview displays persisted fee and net only to owner, without changing renter totals", () => {
  assert.equal(ownerPricingSummary(booking, "renter"), null);
  assert.equal(ownerPricingSummary({ ...booking, pricing: undefined }, "owner"), null);
  assert.match(ownerPricingSummary(booking, "owner")!, /Owner service fee \(20%\) SEK\s20 · Owner net on approval SEK\s80/);
  assert.match(ownerPricingSummary({ ...booking, ownerCredited: true }, "owner")!, /Net earned SEK\s80/);
});
test("legacy fee-free and persisted non-derived values are not recomputed", () => {
  const legacy = { ...booking, pricing: { ...booking.pricing, policyVersion: "legacy-no-fee" as const, ownerServiceFeeOre: 0, ownerNetOre: 10000 } };
  assert.match(ownerPricingSummary(legacy, "owner")!, /legacy, no fee\) SEK\s0 · Owner net on approval SEK\s100/);
  assert.match(ownerPricingSummary({ ...booking, pricing: { ...booking.pricing, ownerServiceFeeOre: 1, ownerNetOre: 9999 } }, "owner")!, /SEK\s0\.01 · Owner net on approval SEK\s99\.99/);
});
test("new policy shows pending then earned net from persisted values", () => {
  const n = { ...booking, financialPolicyVersion: "original-source-v1" as const, ownerEarningsStatus: "pending" as const };
  assert.match(ownerPricingSummary(n, "owner")!, /Net pending SEK\s80/);
  assert.match(ownerPricingSummary({ ...n, ownerCredited: true, ownerEarningsStatus: "available" }, "owner")!, /Net earned SEK\s80/);
});
