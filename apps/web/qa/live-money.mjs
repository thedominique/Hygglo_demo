// Explicit, fictional MSS-only smoke test. Creates four demo requests and one test payout.
// RUN_LIVE_DEMO_MONEY=1 node apps/web/qa/live-money.mjs
// Never accepts a target override, real identities, credentials or production payment settings.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { bookingSchema, walletResponseSchema, walletPayoutSchema } from "../../../packages/contracts/dist/index.js";
if (process.env.RUN_LIVE_DEMO_MONEY !== "1") {
  console.log("Not run: set RUN_LIVE_DEMO_MONEY=1 to create fictional records against the fixed demo website.");
  process.exit(0);
}
const origin = "https://dominique-hygglo-demo.fly.dev";
const sessions = [];
async function login(name) {
  const response = await fetch(origin + "/api/market/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ email: name.toLowerCase() + "@demo.example", password: `Demo-${name}-2026!` }), signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, 200, `${name} login`);
  const cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join(";");
  assert.ok(cookie); sessions.push(cookie); return cookie;
}
async function request(cookie, path, body, expected = 200) {
  const response = await fetch(origin + "/api/market" + path, {
    method: body === undefined ? "GET" : "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000),
  });
  const value = await response.json(); assert.equal(response.status, expected, `${path}: ${JSON.stringify(value)}`); return value;
}
const wallet = async (cookie) => walletResponseSchema.parse(await request(cookie, "/wallet"));
async function waitFor(read, predicate, label) {
  // Read-only reconciliation of the SAME instruction, never a repeated payment creation.
  for (let attempt = 0; attempt < 12; attempt++) { const value = await read(); if (predicate(value)) return value; await delay(3000); }
  throw new Error(`${label} did not resolve within 36 seconds; inspect the saved request, do not resubmit.`);
}
try {
  const config = await (await fetch(origin + "/api/swish/config", { signal: AbortSignal.timeout(15000) })).json();
  assert.equal(config.environment, "mss"); assert.equal(config.available, true);
  const renter = await login("Anna"), owner = await login("Erik");
  const renterBefore = await wallet(renter), ownerBefore = await wallet(owner);
  assert.equal(renterBefore.balanceOre, 0, "This exact 100+50 scenario requires Anna's starting balance to be zero; never reset it automatically.");
  const firstListing = "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0016";
  const secondListing = "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0030";
  const availability = await Promise.all([firstListing, secondListing].map((id) => request(renter, `/listings/${id}/availability`)));
  const today = Date.parse(availability[0].today);
  let date;
  for (let offset = 60; offset < 90; offset++) {
    const candidate = new Date(today + offset * 86400000).toISOString().slice(0, 10);
    if (availability.every((a) => !a.blocked.some((b) => candidate >= b.startDate && candidate <= b.endDate))) { date = candidate; break; }
  }
  assert.ok(date, "Need one free fictional test day 60–89 days ahead.");
  const overEnd = new Date(Date.parse(date) + 30 * 86400000).toISOString().slice(0, 10);
  const over = await request(renter, "/bookings", { listingId: secondListing, startDate: date, endDate: overEnd, requestId: randomUUID() }, 400);
  assert.equal(over.error.code, "invalid_dates"); assert.match(over.error.message, /1–30 inclusive days/);
  const firstBody = { listingId: firstListing, startDate: date, endDate: date, requestId: randomUUID(), useBalance: false, paymentScenario: "success", refundPreference: "wallet" };
  const first = bookingSchema.parse(await request(renter, "/bookings", firstBody));
  console.log(JSON.stringify({ stage: "created-first", id: first.id, date }));
  const funded = await waitFor(async () => bookingSchema.parse(await request(renter, `/bookings/${first.id}`)), (b) => b.status === "pending_approval", "first MSS payment");
  assert.equal(funded.paymentStatus, "paid"); assert.equal(funded.swishAmountOre, 10000);
  assert.equal(funded.pricing.ownerServiceFeeOre, 2000); assert.equal(funded.pricing.ownerNetOre, 8000);
  assert.equal(bookingSchema.parse(await request(renter, "/bookings", firstBody)).id, first.id, "same request replay");
  const declined = bookingSchema.parse(await request(owner, `/bookings/${first.id}/decline`, {}));
  assert.equal(declined.walletReturnedOre, 10000); assert.equal((await wallet(renter)).balanceOre, 10000);
  assert.equal((await wallet(owner)).balanceOre, ownerBefore.balanceOre, "decline credits no owner earnings");
  const secondBody = { listingId: secondListing, startDate: date, endDate: date, requestId: randomUUID(), useBalance: true, expectedWalletAppliedOre: 10000, paymentScenario: "success", refundPreference: "original" };
  const second = bookingSchema.parse(await request(renter, "/bookings", secondBody));
  console.log(JSON.stringify({ stage: "created-mixed", id: second.id }));
  const mixed = await waitFor(async () => bookingSchema.parse(await request(renter, `/bookings/${second.id}`)), (b) => b.status === "pending_approval", "mixed MSS payment");
  assert.equal(mixed.walletAppliedOre, 10000); assert.equal(mixed.swishAmountOre, 5000); assert.equal(mixed.totalOre, 15000);
  assert.equal(mixed.pricing.ownerServiceFeeOre, 3000); assert.equal(mixed.pricing.ownerNetOre, 12000);
  const confirmed = bookingSchema.parse(await request(owner, `/bookings/${second.id}/approve`, {}));
  assert.equal(confirmed.status, "confirmed"); assert.equal(confirmed.ownerEarningsStatus, "pending");
  await request(owner, `/bookings/${second.id}/approve`, {});
  assert.equal((await wallet(owner)).balanceOre, ownerBefore.balanceOre, "approval does not release pending earnings");
  await request(renter, `/bookings/${second.id}/complete`, {}, 403);
  const completed = bookingSchema.parse(await request(owner, `/bookings/${second.id}/complete`, {}));
  assert.equal(completed.ownerEarningsStatus, "available"); assert.equal(completed.ownerCredited, true);
  await request(owner, `/bookings/${second.id}/complete`, {});
  assert.equal((await wallet(owner)).balanceOre, ownerBefore.balanceOre + 12000, "completion replay credits exactly once, net of fee");
  assert.equal((await wallet(renter)).balanceOre, 0);
  const blocked = await request(renter, "/bookings", { listingId: secondListing, startDate: date, endDate: date, requestId: randomUUID() }, 409);
  assert.equal(blocked.error.code, "dates_unavailable");
  const updated = await request(renter, `/listings/${secondListing}/availability`);
  assert.ok(updated.blocked.some((b) => date >= b.startDate && date <= b.endDate));
  const payout = walletPayoutSchema.parse(await request(owner, "/wallet/payouts", { requestId: randomUUID(), amountOre: 12000 }));
  await waitFor(async () => walletPayoutSchema.parse(await request(owner, `/wallet/payouts/${payout.id}`)), (p) => p.status === "PAID", "MSS payout");
  assert.equal((await wallet(owner)).balanceOre, ownerBefore.balanceOre, "withdrawal spends only new test net earnings");
  const original = bookingSchema.parse(await request(renter, "/bookings", { listingId: firstListing, startDate: date, endDate: date, requestId: randomUUID(), useBalance: false, paymentScenario: "success" }));
  console.log(JSON.stringify({ stage: "created-original-refund", id: original.id }));
  const originalPaid = await waitFor(async () => bookingSchema.parse(await request(renter, `/bookings/${original.id}`)), (b) => b.status === "pending_approval", "original-source test payment");
  assert.equal(originalPaid.financialPolicyVersion, "original-source-v1"); assert.equal(originalPaid.refundPreference, "original");
  const originalDeclined = bookingSchema.parse(await request(owner, `/bookings/${original.id}/decline`, {}));
  assert.equal(originalDeclined.paymentStatus, "refunded"); assert.equal(originalDeclined.refundStatus, "simulated");
  assert.equal(originalDeclined.originalRefundOre, 10000); assert.equal(originalDeclined.walletReturnedOre, 0);
  assert.equal((await wallet(renter)).balanceOre, 0, "default original-source refund does not force wallet credit");
  const failed = bookingSchema.parse(await request(renter, "/bookings", { listingId: firstListing, startDate: date, endDate: date, requestId: randomUUID(), useBalance: false, paymentScenario: "error", refundPreference: "original" }));
  console.log(JSON.stringify({ stage: "created-unsuccessful-test", id: failed.id }));
  const failure = await waitFor(async () => bookingSchema.parse(await request(renter, `/bookings/${failed.id}`)), (b) => b.status === "payment_failed", "unsuccessful MSS payment");
  assert.equal(failure.paymentStatus, "failed"); assert.equal(failure.ownerCredited, false);
  assert.equal(failure.payment.scenario, "error"); assert.notEqual(failure.payment.status, "PAID");
  assert.equal((await wallet(renter)).balanceOre, 0); assert.equal((await wallet(owner)).balanceOre, ownerBefore.balanceOre);
  assert.ok(!(await request(owner, "/notifications")).items.some((n) => n.bookingId === failed.id), "failed payment does not notify owner of a funded request");
  const freed = await request(renter, `/listings/${firstListing}/availability`);
  assert.ok(!freed.blocked.some((b) => date >= b.startDate && date <= b.endDate), "failed payment releases dates");
  console.log(JSON.stringify({ pass: true, firstBooking: first.id, mixedBooking: second.id, originalRefundBooking: original.id, failedBooking: failed.id, payout: payout.id, testDate: date,
    verified: ["1000 SEK intentional limit", "Swish paid", "idempotent request", "opt-in decline credits100", "100 wallet +50 Swish", "30 fee /120 owner", "approval stays pending", "owner-only completion exactly once", "booked-date overlap rejected", "120 test payout paid", "default original-source simulated refund", "unsuccessful MSS outcome releases dates and creates no funded-owner notification"] }));
} finally {
  for (const cookie of sessions) await request(cookie, "/auth/logout", {}).catch(() => undefined);
}
