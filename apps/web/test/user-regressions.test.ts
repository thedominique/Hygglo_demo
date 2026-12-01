import assert from "node:assert/strict";
import test from "node:test";
import type { Booking } from "@demo/contracts";
import { emptyFilters } from "../lib/catalogue-search";
import { resolveSearchDefaults } from "../lib/catalogue-defaults";
import { inclusiveDays, nextSelection, resolveRange, validateRange } from "../components/listing-dates";
import { needsOwnerApproval } from "../components/pending-approvals";

// These exercise application helpers. Rendered copy, layout and interactions are
// tested against the production app in qa/user-regressions.cjs, not source greps.
test("regression: a fresh catalogue never silently selects rental dates", () => {
  for (const today of ["2026-11-30", "2026-12-31", "2028-02-29"]) {
    const filters = resolveSearchDefaults(emptyFilters, { city: false, dates: false }, today, ["Stockholm"], null, null);
    assert.equal(filters.startDate, "");
    assert.equal(filters.endDate, "");
    assert.equal(filters.sort, "recommended");
  }
  const saved = { city: "Stockholm", startDate: "2027-01-04", endDate: "2027-01-05" };
  const restored = resolveSearchDefaults(emptyFilters, { city: false, dates: false }, "2026-11-28", ["Stockholm"], saved, null);
  assert.equal(restored.city, "Stockholm", "saved city remains useful");
  assert.equal(restored.startDate, "", "old session dates must not silently filter results");
  assert.equal(restored.endDate, "");
  const explicit = { ...emptyFilters, ...saved };
  assert.deepEqual(resolveSearchDefaults(explicit, { city: true, dates: true }, "2026-11-28", ["Stockholm"], null, null), explicit);
});

test("regression: one calendar click is one day; a later click extends inclusively", () => {
  const first = nextSelection({ startDate: null, endDate: null }, "2026-12-01");
  const one = resolveRange(first)!;
  assert.deepEqual(one, { startDate: "2026-12-01", endDate: "2026-12-01" });
  const two = resolveRange(nextSelection(first, "2026-12-02"))!;
  assert.equal(inclusiveDays(two.startDate, two.endDate), 2);
  const window = { today: "2026-12-01", maxDate: "2027-01-01", blocked: [{ startDate: "2026-12-03", endDate: "2026-12-03" }] };
  assert.equal(validateRange(one, window), null);
  assert.equal(validateRange(two, window), null);
  assert.match(validateRange({ ...two, endDate: "2026-12-03" }, window)!, /unavailable/);
});

test("regression: approval dot means a funded owner action, not an unread chat", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const booking = { owner: { id: "owner", name: "Owner" }, renter: { id: "renter", name: "Renter" }, status: "pending_approval", paymentStatus: "paid", holdExpiresAt: "2026-11-29T12:00:00Z", walletAppliedOre: 0, swishAmountOre: 1000, walletReturnedOre: 0, ownerCredited: false } as Booking;
  assert.equal(needsOwnerApproval(booking, "owner", now), true);
  assert.equal(needsOwnerApproval(booking, "renter", now), false);
  assert.equal(needsOwnerApproval({ ...booking, paymentStatus: "unknown" }, "owner", now), false);
  assert.equal(needsOwnerApproval({ ...booking, status: "confirmed" }, "owner", now), false);
  assert.equal(needsOwnerApproval({ ...booking, holdExpiresAt: "2026-11-28T11:59:59Z" }, "owner", now), false);
});
