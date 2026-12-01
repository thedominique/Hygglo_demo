import assert from "node:assert/strict";
import { test } from "node:test";
import { listingPublishSchema } from "../../src/listingCreation.ts";
import { listingCalendarBounds, listingWindowBlocked, validateListingAvailabilityWindow } from "../../src/listingAvailability.ts";

const now = new Date("2026-11-28T18:30:00Z");
const today = "2026-11-28"; const maxDate = "2027-11-28";
test("optional owner window validates real inclusive dates with a 365-day horizon, not a 30-day duration", () => {
  assert.deepEqual(listingCalendarBounds(now), { today, maxDate });
  for (const window of [{}, { availableFrom: null, availableUntil: null }, { availableFrom: today, availableUntil: maxDate }, { availableFrom: maxDate, availableUntil: maxDate }]) {
    assert.equal(validateListingAvailabilityWindow(window, now), true);
  }
  for (const window of [
    { availableFrom: today }, { availableUntil: maxDate }, { availableFrom: today, availableUntil: null },
    { availableFrom: "2026-11-27", availableUntil: today }, { availableFrom: maxDate, availableUntil: today },
    { availableFrom: today, availableUntil: "2027-11-29" }, { availableFrom: "2027-02-30", availableUntil: maxDate },
  ]) assert.equal(validateListingAvailabilityWindow(window, now), false, JSON.stringify(window));
  const input = { title: "Drill", photoDataUrl: "x", description: "Drill", category: "tools", city: "Stockholm", dailyPriceSek: 100, requestId: "00000000-0000-4000-8000-000000000001" };
  for (const patch of [{ availableFrom: today }, { availableFrom: today, availableUntil: "2026-02-30" }, { availableFrom: maxDate, availableUntil: today }])
    assert.equal(listingPublishSchema.safeParse({ ...input, ...patch }).success, false);
});
test("owner complement is inclusive and fails closed at horizon edges, future and expired windows", () => {
  assert.deepEqual(listingWindowBlocked({}, today, maxDate), []);
  assert.deepEqual(listingWindowBlocked({ availableFrom: today, availableUntil: maxDate }, today, maxDate), []);
  assert.deepEqual(listingWindowBlocked({ availableFrom: "2026-12-01", availableUntil: "2026-12-10" }, today, maxDate), [
    { startDate: today, endDate: "2026-11-30" }, { startDate: "2026-12-11", endDate: maxDate },
  ]);
  for (const window of [{ availableFrom: "2020-01-01", availableUntil: "2020-02-01" }, { availableFrom: "2028-01-01", availableUntil: "2028-02-01" }, { availableFrom: today }])
    assert.deepEqual(listingWindowBlocked(window, today, maxDate), [{ startDate: today, endDate: maxDate }]);
  assert.deepEqual(listingWindowBlocked({ availableFrom: maxDate, availableUntil: maxDate }, today, maxDate), [{ startDate: today, endDate: "2027-11-27" }]);
  assert.deepEqual(listingWindowBlocked({ availableFrom: today, availableUntil: today }, today, maxDate), [{ startDate: "2026-11-29", endDate: maxDate }]);
});
