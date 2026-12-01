import assert from "node:assert/strict";
import { test } from "node:test";
import type { Availability, Listing } from "@demo/contracts";
import { buildRentalPreferences, isCompletedRental, personaliseRecommended, rentalPreferenceScore, stockholmToday, type RentalHistoryEntry } from "../lib/catalogue-personalization";
import { cityCentres, emptyFilters, excludeOwnListings, searchListings, sorts } from "../lib/catalogue-search";

const today = "2026-11-27";
const renter = { id: "me", name: "Renter" }, owner = { id: "other", name: "Owner" };
const rental = (overrides: Partial<RentalHistoryEntry> = {}): RentalHistoryEntry => ({ id: "booking", listingId: "camera", renter, owner, status: "confirmed", paymentStatus: "paid", endDate: "2026-11-26", ...overrides });
const listings: Listing[] = [
  { id: "drill", title: "Drill", description: "Tools", category: "tools", city: "Stockholm", dailyPriceSek: 100 },
  { id: "camera", title: "Camera", description: "Photo", category: "photo", city: "Malmö", dailyPriceSek: 150 },
  { id: "lens", title: "Lens", description: "Photo", category: "photo", city: "Stockholm", dailyPriceSek: 50 },
  { id: "own", title: "Own camera", description: "Photo", category: "photo", city: "Stockholm", dailyPriceSek: 20, owner: renter },
];
const ids = (items: Listing[]) => items.map((item) => item.id);

test("Stockholm calendar date includes local midnight, independent of UTC", () => {
  assert.equal(stockholmToday(new Date("2026-11-26T23:30:00Z")), today);
  assert.equal(stockholmToday(new Date("2026-07-01T22:30:00Z")), "2026-07-02");
});

test("only the current renter's confirmed paid or credited completed history qualifies", () => {
  assert.ok(isCompletedRental(rental(), "me", today));
  assert.ok(isCompletedRental(rental({ paymentStatus: "credited" }), "me", today));
  for (const status of ["pending_payment", "pending_approval", "payment_failed", "declined", "expired", "cancelled"] as const) {
    assert.equal(isCompletedRental(rental({ status }), "me", today), false, status);
  }
  for (const paymentStatus of ["not_paid", "pending", "failed", "unknown", "refunded"] as const) {
    assert.equal(isCompletedRental(rental({ paymentStatus }), "me", today), false, paymentStatus);
  }
  for (const endDate of [today, "2026-11-28", "2026-02-30", "invalid"]) assert.equal(isCompletedRental(rental({ endDate }), "me", today), false);
  assert.equal(isCompletedRental(rental({ renter: owner, owner: renter }), "me", today), false);
  assert.equal(isCompletedRental(rental({ owner: renter }), "me", today), false);
  assert.equal(isCompletedRental(rental(), "another-user", today), false);
});

test("only the explicit new-policy available milestone permits demo completion before end date", () => {
  const milestone = rental({ endDate: "2026-12-01", financialPolicyVersion: "original-source-v1", ownerEarningsStatus: "available" });
  assert.equal(isCompletedRental(milestone, "me", today), true);
  assert.equal(isCompletedRental({ ...milestone, financialPolicyVersion: "legacy-v1" }, "me", today), false);
  assert.equal(isCompletedRental({ ...milestone, financialPolicyVersion: undefined }, "me", today), false);
  assert.equal(isCompletedRental({ ...milestone, ownerEarningsStatus: "pending" }, "me", today), false);
  assert.equal(isCompletedRental({ ...milestone, paymentStatus: "not_paid" }, "me", today), false);
  assert.equal(isCompletedRental({ ...milestone, status: "cancelled" }, "me", today), false);
});

test("new, anonymous, missing-metadata and unqualified histories keep the neutral order", () => {
  for (const history of [[], [rental({ listingId: "removed-listing" })], [rental({ paymentStatus: "not_paid" })]]) {
    assert.equal(buildRentalPreferences(history, listings, "me", today), null);
  }
  assert.equal(buildRentalPreferences([rental()], listings, null, today), null);
  assert.equal(buildRentalPreferences([rental()], listings, "me", "invalid"), null);
  assert.equal(personaliseRecommended(listings, "recommended", null), listings);
});

test("recency-weighted category affinity is bounded, deduplicated and ignores text or locality", () => {
  const history = [rental(), rental(), rental({ id: "old", listingId: "drill", endDate: "2026-05-30" }), rental({ id: "missing", listingId: "removed" })];
  const profile = buildRentalPreferences(history, listings, "me", today)!;
  assert.equal(profile.completedRentals, 2);
  assert.deepEqual(profile.categories.map((item) => item.slug), ["photo", "tools"]);
  assert.ok(profile.categories[0]!.weight > profile.categories[1]!.weight);
  assert.ok(Math.abs(profile.categories.reduce((sum, item) => sum + item.weight, 0) - 1) < 1e-12);
  for (const listing of listings) assert.ok(rentalPreferenceScore(listing, profile) >= 0 && rentalPreferenceScore(listing, profile) <= 1);
  assert.equal(rentalPreferenceScore({ category: "unknown" }, profile), 0);
  assert.deepEqual(buildRentalPreferences(history, listings.map((item) => ({ ...item, description: "sensitive text", city: "Elsewhere" })), "me", today), profile);
});

test("exact score ties preserve original catalogue order without mutating input", () => {
  const profile = buildRentalPreferences([rental(), rental({ id: "drill-rental", listingId: "drill" })], listings, "me", today)!;
  assert.deepEqual(ids(personaliseRecommended(listings, "recommended", profile)), ids(listings));
  const photo = buildRentalPreferences([rental()], listings, "me", today)!;
  assert.deepEqual(ids(personaliseRecommended(listings, "recommended", photo)), ["camera", "lens", "own", "drill"]);
  assert.deepEqual(ids(listings), ["drill", "camera", "lens", "own"]);
});

test("all explicit sorts, hard filters, availability, counts and own-listing exclusions stay authoritative", () => {
  const profile = buildRentalPreferences([rental()], listings, "me", today)!;
  const visible = excludeOwnListings(listings, "me");
  const availability = Object.fromEntries(listings.map((listing) => [listing.id, { listingId: listing.id, owner, today, maxDate: "2026-12-27", blocked: listing.id === "camera" ? [{ startDate: today, endDate: today }] : [], checkoutAvailable: true, checkoutMaxTotalSek: 1000 } satisfies Availability]));
  for (const sort of sorts.filter((value) => value !== "recommended")) {
    const result = searchListings(visible, { ...emptyFilters, sort }, availability, cityCentres.Stockholm);
    assert.equal(personaliseRecommended(result, sort, profile), result, sort);
  }
  for (const filters of [{ ...emptyFilters, q: "drill" }, { ...emptyFilters, city: "Stockholm" }, { ...emptyFilters, category: "tools" }, { ...emptyFilters, occasion: "party" }, { ...emptyFilters, startDate: today, endDate: today }]) {
    const before = searchListings(visible, filters, availability);
    const after = personaliseRecommended(before, filters.sort, profile);
    assert.deepEqual(new Set(ids(after)), new Set(ids(before)));
    assert.equal(after.length, before.length);
    assert.equal(after.some((item) => item.id === "own"), false);
  }
});

test("occasion hard-filter runs before category preference and cannot be broadened by it", () => {
  const events: Listing[] = [
    { ...listings[0]!, id: "table", title: "Party table", category: "home" },
    { ...listings[1]!, id: "speaker", title: "Party speaker", category: "audio" },
    { ...listings[2]!, id: "mixer", title: "Mixer", category: "audio" },
    { ...listings[0]! },
  ];
  const profile = buildRentalPreferences([rental({ listingId: "speaker" })], events, "me", today)!;
  const party = searchListings(events, { ...emptyFilters, occasion: "party" });
  assert.deepEqual(ids(party), ["table", "speaker", "mixer"]);
  assert.deepEqual(ids(personaliseRecommended(party, "recommended", profile)), ["speaker", "mixer", "table"]);
  assert.deepEqual(personaliseRecommended(searchListings(events, { ...emptyFilters, occasion: "ski-trip" }), "recommended", profile), []);
});
