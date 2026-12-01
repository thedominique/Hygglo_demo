import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkoutPricing, savedPricing, ownerFeeLabel, formatSek } from "../components/listing-booking-flow";

test("checkout pricing: fee deducted from owner, renter total unchanged", () => {
  const p = checkoutPricing(500);
  assert.equal(p.rentalSubtotalOre, 50000); assert.equal(p.totalChargeOre, 50000);
  assert.equal(p.renterBookingFeeOre, 0); assert.equal(p.ownerServiceFeeOre, 10000); assert.equal(p.ownerNetOre, 40000);
  assert.equal(ownerFeeLabel(p), "Owner service fee 20%: SEK\u00a0100"); assert.equal(formatSek(p.ownerNetOre), "SEK\u00a0400");
  assert.equal(formatSek(105), "SEK\u00a01.05");
});
test("saved bookings use stored pricing; legacy absent claims no fee", () => {
  assert.equal(savedPricing({}), null);
  const stored = { ...checkoutPricing(100), policyVersion: "legacy-no-fee" as const, ownerServiceFeeOre: 0, ownerNetOre: 10000 };
  assert.equal(savedPricing({ pricing: stored }), stored);
  assert.match(ownerFeeLabel(stored), /No owner service fee/);
});
test("fee receipt stays in checkout, not the persistent listing sidebar", () => {
  const src = readFileSync(new URL("../components/listing-booking.tsx", import.meta.url), "utf8");
  const dialog = readFileSync(new URL("../components/checkout-dialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /href="https:\/\/www\.hygglo\.se\/tos" target="_blank" rel="noopener noreferrer"/);
  assert.match(dialog, /Hygglo Sweden’s terms <span aria-hidden="true">↗<\/span>/);
  assert.match(dialog, /waived in this demo/); assert.match(dialog, /Total to pay/);
  assert.doesNotMatch(src, /FeeDetails|Request details|Swish test payment|previousRequests/);
  assert.match(src, /Awaiting owner response/); assert.match(src, /View booking/);
  assert.match(src, /bookingTab\(item, availability.today\) !== "history"/);
  assert.doesNotMatch(src, /Demo checkout limit/);
  assert.match(src, /exceeds the supported numeric storage range/);
  assert.match(src, /<CheckoutMethod selected=\{method\}/);
});
test("listing request links open the persisted request detail without replacing unknown recovery", () => {
  const src = readFileSync(new URL("../components/listing-booking.tsx", import.meta.url), "utf8");
  assert.ok(src.includes('const currentRequestHref = booking ? `/account/requests/${booking.id}` : "/account/requests";'));
  assert.ok(src.includes('<Link href={`/account/requests/${item.id}`}>'));
  assert.match(src, /Recover saved request/);
  assert.doesNotMatch(src, /#booking-/);
});
test("rental-request tip does not claim pending requests are uncancellable", () => {
  const src = readFileSync(new URL("../components/listing-booking.tsx", import.meta.url), "utf8");
  assert.match(src, /You can edit or cancel while pending; confirmed rentals cannot be cancelled\./);
  assert.doesNotMatch(src, /[^d] Paid rentals cannot be cancelled|\. Paid rentals cannot/);
});
