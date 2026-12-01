import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Booking } from "@demo/contracts";
import { bookingCreateSchema } from "@demo/contracts";
import { formatCheckoutRange } from "../components/listing-dates";
import { bookingStatusDetail, canStartAnotherRequest, ownPendingRequests, checkoutOutcome, isDeadBooking, parseSavedCheckout, refundPreferenceFor, scenarioFor, similarItemsHref } from "../components/listing-booking-flow";

registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  return nextLoad(url, context);
} });
const { CheckoutBody } = await import("../components/checkout-dialog");
const { CheckoutMethod } = await import("../components/checkout-method");

const noop = () => undefined;
const base = {
  listing: { title: "Drill", category: "tools", city: "Stockholm" }, range: { startDate: "2026-12-01", endDate: "2026-12-02" }, days: 2,
  totalOre: 30000, walletAppliedOre: 0, swishAmountOre: 30000, scenario: "success" as const, scenarioLocked: false, onScenario: noop, keepRefundInWallet: false, onKeepRefund: noop, note: "", onNote: noop,
  booking: null, unresolved: false, submitting: false, notice: null, onSubmit: noop, onNewAttempt: noop, onClose: noop,
};
const booking = (status: Booking["status"], paymentStatus: Booking["paymentStatus"], extra: Partial<Booking> = {}) =>
  ({ status, paymentStatus, totalOre: 30000, walletAppliedOre: 0, swishAmountOre: 30000, walletReturnedOre: 0, ...extra }) as Booking;
const html = (props: object) => renderToStaticMarkup(createElement(CheckoutBody, { ...base, ...props }));

test("explicit payment choice follows note and updates only the primary action", () => {
  for (const selected of [null, "swish", "wallet"] as const) {
    const choice = createElement(CheckoutMethod, { selected, onSelect: noop, balanceOre: 50000, totalOre: 30000, mobile: "", onMobile: noop });
    const out = html({ paymentMethod: selected, walletChoice: choice, paymentReady: selected === "wallet", swishAmountOre: selected === "wallet" ? 0 : 30000, walletAppliedOre: selected === "wallet" ? 30000 : 0 });
    const submit = out.slice(out.indexOf("data-payment-submit"), out.indexOf("</button>", out.indexOf("data-payment-submit")));
    assert.match(submit, new RegExp(`aria-label="${selected === "swish" ? "Pay with Swish" : selected === "wallet" ? "Pay with wallet" : "Pay"}"`));
    assert(out.indexOf('name="note"') < out.indexOf('data-payment-method="swish"'));
    assert(out.indexOf('data-payment-method="swish"') < out.indexOf('data-payment-submit'));
    assert(out.indexOf('data-payment-method="swish"') < out.indexOf('type="checkbox"') && out.indexOf('type="checkbox"') < out.indexOf('data-payment-submit'), "refund checkbox is below all fields and immediately above the primary action");
    assert.equal((out.match(/data-payment-submit=/g) ?? []).length, 1);
    assert.doesNotMatch(out, /demo-mobile-help|Use a fictional Swedish number|Kept only on this screen|flowFooter/);
    if (!selected) { assert.match(submit, /disabled=""/); assert.doesNotMatch(submit, /data-brand-logo|data-wallet-icon/); }
    else if (selected === "swish") { assert.doesNotMatch(submit, /data-brand-logo/); assert.match(submit, /Pay with Swish/); assert.doesNotMatch(submit, /data-wallet-icon/); }
    else { assert.match(submit, /data-wallet-icon/); assert.doesNotMatch(submit, /data-brand-logo/); }
    assert.match(out, /data-payment-method="swish"[^>]*>.*Swish<\/button>/);
    assert.match(out, /available\. Your wallet can cover the full amount\./);
    assert.doesNotMatch(out, /Wallet pays the full amount; no Swish payment/);
    assert.match(out, /data-checkout-reveal="phone" data-open="(?:true|false)"/);
  }
});

test("short wallet remains selectable and reviews the Swish remainder before payment", () => {
  const choice = createElement(CheckoutMethod, { selected: "wallet", onSelect: noop, balanceOre: 10000, totalOre: 30000, mobile: "", onMobile: noop, bankidTestAvailable: true, onBankidTest: noop });
  const out = html({ paymentMethod: "wallet", walletChoice: choice, paymentReady: false, walletAppliedOre: 10000, swishAmountOre: 20000 });
  const walletButton = out.match(/<button[^>]*data-payment-method="wallet"[^>]*>/)?.[0] ?? "";
  assert(walletButton); assert.doesNotMatch(walletButton, /disabled/);
  assert.match(out, /remaining SEK\s*200 with Swish/);
  assert.match(out, /Wallet contribution/); assert.match(out, /Remaining with Swish/);
  assert.match(out, /data-checkout-reveal="phone" data-open="true"/);
  assert.doesNotMatch(out.match(/<input[^>]*name="demo-mobile"[^>]*>/)?.[0] ?? "", /disabled/);
  assert.doesNotMatch(out, /name="bankid-test"/);
  assert.match(out, /aria-label="Pay with wallet \+ Swish"/);
  assert.match(out.match(/<button[^>]*data-payment-submit[^>]*>/)?.[0] ?? "", /disabled/);
  const ready = html({ paymentMethod: "wallet", paymentReady: true, walletAppliedOre: 10000, swishAmountOre: 20000 });
  assert.doesNotMatch(ready.match(/<button[^>]*data-payment-submit[^>]*>/)?.[0] ?? "", /disabled/);
  assert.match(ready, /data-checkout-reveal="swish-refund" data-open="true"/);
});

test("another request requires a definitive funded receipt or closed attempt", () => {
  assert.equal(canStartAnotherRequest(null, true), false);
  assert.equal(canStartAnotherRequest(booking("pending_payment", "pending"), false), false);
  assert.equal(canStartAnotherRequest(booking("pending_payment", "unknown"), false), false);
  assert.equal(canStartAnotherRequest(booking("pending_approval", "unknown"), false), false);
  assert.equal(canStartAnotherRequest(booking("pending_approval", "paid"), true), false);
  assert.equal(canStartAnotherRequest(booking("pending_approval", "paid"), false), true);
  assert.equal(canStartAnotherRequest(booking("confirmed", "paid"), false), true);
  assert.equal(canStartAnotherRequest(booking("confirmed", "not_paid"), false), false);
  for (const status of ["declined", "expired", "cancelled", "payment_failed"] as const) {
    assert.equal(canStartAnotherRequest(booking(status, "refunded"), false), true);
  }
});

test("private pending calendar marks belong only to this renter and listing", () => {
  const own = { renter: { id: "renter-a" }, listingId: "listing-a" } as Partial<Booking>;
  const list = [
    booking("pending_approval", "paid", own), booking("pending_payment", "unknown", own),
    booking("confirmed", "paid", own), booking("expired", "refunded", own), booking("declined", "refunded", own),
    booking("pending_approval", "paid", { ...own, renter: { id: "renter-b", name: "Other" } }),
    booking("pending_approval", "paid", { ...own, listingId: "listing-b" }),
  ];
  assert.deepEqual(ownPendingRequests(list, "renter-a", "listing-a"), list.slice(0, 2));
  assert.deepEqual(ownPendingRequests(list, "signed-out", "listing-a"), []);
});

test("outcome: only pending_approval or paid confirmed is success", () => {
  assert.equal(checkoutOutcome(null, false), "none");
  assert.equal(checkoutOutcome(null, true), "pending");
  assert.equal(checkoutOutcome(booking("pending_payment", "unknown"), false), "pending");
  assert.equal(checkoutOutcome(booking("pending_approval", "paid"), false), "sent");
  assert.equal(checkoutOutcome(booking("pending_approval", "unknown"), false), "pending");
  assert.equal(checkoutOutcome(booking("confirmed", "paid"), false), "sent");
  assert.equal(checkoutOutcome(booking("confirmed", "not_paid"), false), "closed");
  assert.equal(checkoutOutcome(booking("payment_failed", "failed"), false), "failed");
});

test("scenario is frozen only for swish-funded requests and accepted by the contract", () => {
  assert.equal(scenarioFor(0, "error"), undefined);
  assert.equal(scenarioFor(100, "error"), "error");
  const id = "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001";
  assert.ok(bookingCreateSchema.safeParse({ listingId: id, requestId: id, startDate: "2026-12-01", endDate: "2026-12-02", useBalance: false, paymentScenario: "error" }).success);
});

test("similar items link", () => {
  assert.equal(similarItemsHref({ category: "tools", city: "Göteborg & co" }), "/?category=tools&city=G%C3%B6teborg%20%26%20co#catalogue");
  assert.equal(similarItemsHref({}), "#related-heading");
});

test("initial form: no decorative QR or desktop scenario; refund settings stay visible", () => {
  const out = html({});
  assert.match(out, /Demo payment\. No real money moves\./);
  assert.doesNotMatch(out, /demo-payment-qr|Successful|Unsuccessful|Simulate payment|Saved privately with this request/);
  assert.match(out, /data-payment-submit[^>]*disabled=""[^>]*aria-label="Pay"/);
  assert.match(out, /Keep any Swish refund/);
});

test("wallet-only: no QR or toggle, honest action", () => {
  const out = html({ walletAppliedOre: 30000, swishAmountOre: 0 });
  assert.doesNotMatch(out, /demo-payment-qr|Successful/);
  assert.match(out, /data-payment-submit[^>]*aria-label="Pay"/);
  assert.match(out, /Wallet contribution/);
});

test("frozen legacy scenario never becomes a desktop choice", () => {
  assert.doesNotMatch(html({ scenarioLocked: true, scenario: "error" }), /payment-scenario|Simulate payment/);
  assert.match(html({ scenarioLocked: true }), /<textarea[^>]*disabled/);
});

test("sent state", () => {
  const out = html({ booking: booking("pending_approval", "paid") });
  assert.match(out, /Request sent/); assert.match(out, /Awaiting owner approval/);
  assert.match(out, /href="\/account#requests"/); assert.match(out, /View my requests/);
  assert.match(out, /Explore similar items/); assert.match(out, /href="\/\?category=tools&amp;city=Stockholm#catalogue"/);
  const confirmed = html({ booking: booking("confirmed", "paid") });
  assert.match(confirmed, /Booking confirmed/); assert.doesNotMatch(confirmed, /Awaiting owner approval/);
});

test("failed state is an alert with wallet truth and no success claim", () => {
  const out = html({ booking: booking("payment_failed", "failed", { walletAppliedOre: 10000, walletReturnedOre: 10000, swishAmountOre: 20000 }) });
  assert.match(out, /role="alert"[\s\S]*Payment failed[\s\S]*Request not sent\./);
  assert.match(out, /Try again/); assert.match(out, /Payment options/);
  assert.match(out, /Returned to wallet/); assert.doesNotMatch(out, /Request sent/);
});

test("pending/unknown is not success and offers the same-request retry", () => {
  const out = html({ unresolved: true });
  assert.doesNotMatch(out, /Request sent/); assert.match(out, /Retry the same request/); assert.doesNotMatch(out, /href="\/account|View my requests/);
  assert.doesNotMatch(html({ booking: booking("pending_payment", "unknown") }), /Request sent/);
});

test("refund preference: default original, wallet-only none, shown even without wallet", () => {
  assert.equal(refundPreferenceFor(100, false), "original");
  assert.equal(refundPreferenceFor(100, true), "wallet");
  assert.equal(refundPreferenceFor(0, true), undefined);
  const out = html({});
  assert.match(out, /If declined or expired: restore any wallet balance used and refund the Swish-funded part \(simulated\)\./);
  assert.match(out, /Keep any Swish refund in my demo wallet instead/);
  const walletOnly = html({ walletAppliedOre: 30000, swishAmountOre: 0 });
  assert.match(walletOnly, /restore the wallet balance used/); assert.match(walletOnly, /data-checkout-reveal="swish-refund" data-open="false" aria-hidden="true" inert=""/);
  assert.match(html({ keepRefundInWallet: true, scenarioLocked: true }), /checked=""[^>]*disabled=""|disabled=""[^>]*checked=""/);
});

test("saved checkout round-trips the frozen refund preference", () => {
  const id = "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001";
  const request = { listingId: id, requestId: id, startDate: "2026-12-01", endDate: "2026-12-02", useBalance: false, paymentScenario: "error", refundPreference: "wallet" };
  const saved = parseSavedCheckout(JSON.stringify({ selection: { startDate: "2026-12-01", endDate: "2026-12-02" }, userId: id, request, bookingId: null }), id);
  assert.equal(saved?.request?.refundPreference, "wallet");
  assert.equal(saved?.request?.requestId, id);
  assert.equal(parseSavedCheckout(JSON.stringify({ selection: { startDate: null, endDate: null }, userId: id, request: { ...request, refundPreference: "x" }, bookingId: null }), id), null);
});

test("v2 copy: pending earnings, original-source refund, legacy fallback", () => {
  const v2 = (extra: object) => booking("confirmed", "paid", { financialPolicyVersion: "original-source-v1", ownerEarningsStatus: "pending", ...extra });
  assert.match(bookingStatusDetail(v2({})), /pending until the rental is complete; nothing is credited yet/);
  assert.match(bookingStatusDetail(booking("declined", "credited", { financialPolicyVersion: "original-source-v1", originalRefundOre: 20000, walletReturnedOre: 10000 })), /original payment source \(simulated.*\)/);
  assert.match(bookingStatusDetail(booking("pending_approval", "paid", { financialPolicyVersion: "original-source-v1", refundPreference: "wallet" })), /your choice; simulated/);
  assert.match(bookingStatusDetail(booking("pending_approval", "paid", { financialPolicyVersion: "original-source-v1", refundPreference: "original" })), /original payment source/);
  assert.match(bookingStatusDetail(booking("confirmed", "paid", { financialPolicyVersion: "legacy-v1" })), /received demo wallet credit/);
  assert.match(bookingStatusDetail(booking("pending_approval", "paid")), /credits the full rental total to your demo wallet/);
  assert.match(html({ booking: booking("payment_failed", "failed", { originalRefundOre: 5000 }) }), /Refunded to original source \(simulated\)/);
});


test("note and payment details are collapsed; fee breakdown only inside details; no chat", () => {
  const out = html({});
  assert.doesNotMatch(out, /Add a note/);
  assert(out.indexOf("Message to the owner (optional)") > -1 && out.indexOf("Message to the owner (optional)") < out.indexOf("data-payment-submit"), "note is open before the pay button");
  const keep = out.indexOf("Keep any Swish refund"), detailsEnd = out.indexOf("</details>", out.lastIndexOf("<summary>Payment details</summary>"));
  assert(keep > detailsEnd && detailsEnd > -1 && keep < out.indexOf("data-payment-submit"), "refund-to-wallet choice is visible, outside details, after all other content and just above Pay"); assert.match(out, /<textarea[^>]*maxLength="1000"/);
  assert.match(out, /<details class="paymentOptions"><summary>Payment details<\/summary>/);
  assert.doesNotMatch(out, /<details[^>]*open|Next step|04\/04|Contact owner|conversation/i);
  assert(out.indexOf("Rental amount") > out.indexOf("<summary>Payment details</summary>"), "fee breakdown is not upfront");
  assert.doesNotMatch(out, /Demo QR illustration|demo-payment-qr/);
});

test("typed note stays in the open message box; frozen note is read-only and honestly described", () => {
  assert.match(html({ note: "Pick-up 9am" }), /<textarea[^>]*>Pick-up 9am<\/textarea>/);
  assert.match(html({ note: "x", scenarioLocked: true }), /<textarea[^>]*disabled=""/);
  const pending = html({ note: "Pick-up 9am", unresolved: true });
  assert.match(pending, /retry resends the same note unchanged/); assert.doesNotMatch(pending, /note was saved/);
  assert.doesNotMatch(html({ note: "typed", booking: booking("pending_approval", "paid", { note: null }) }), /note was saved/);
  assert.match(html({ booking: booking("pending_approval", "paid", { note: "Pick-up 9am" }) }), /note was saved with the request/);
});

test("saved request keeps its note through sessionStorage recovery", () => {
  const request = { requestId: "11111111-1111-4111-8111-111111111111", listingId: "22222222-2222-4222-8222-222222222222", startDate: "2026-12-01", endDate: "2026-12-01", useBalance: false, note: "Pick-up 9am" };
  const saved = parseSavedCheckout(JSON.stringify({ selection: { startDate: request.startDate, endDate: request.endDate }, userId: "33333333-3333-4333-8333-333333333333", request, bookingId: null }), request.listingId);
  assert.equal(saved?.request?.note, "Pick-up 9am");
  assert.equal(bookingCreateSchema.safeParse({ ...request, note: "x".repeat(1001) }).success, false);
});

test("verified success is green, unknown and declined stay neutral with persisted refund truth", () => {
  assert.match(html({ booking: booking("pending_approval", "paid") }), /hd-pay__status--success/);
  for (const b of [booking("pending_payment", "unknown"), booking("declined", "refunded", { originalRefundOre: 30000, refundPreference: "original" }), booking("expired", "credited", { walletReturnedOre: 30000, refundPreference: "wallet" })]) {
    const out = html({ booking: b }); assert.doesNotMatch(out, /hd-pay__status--success|hd-pay__status--error/);
    assert.doesNotMatch(out, /You haven't been charged/);
  }
});


test("wrong-account or expired-session recovery cannot submit a no-op retry", () => {
  const out = html({ unresolved: true, retryDisabled: true });
  assert.match(out, /disabled=""[^>]*>Retry the same request/);
  assert.doesNotMatch(out, /hd-pay__status--success/);
});


test("unpaid and failed outcomes never prompt opening requests, verified funding still does", () => {
  for (const b of [booking("payment_failed", "failed"), booking("pending_payment", "unknown"), booking("pending_payment", "pending"), booking("confirmed", "not_paid"), booking("pending_approval", "failed"), booking("cancelled", "not_paid")]) {
    assert.doesNotMatch(html({ booking: b }), /href="\/account|View my requests/);
  }
  assert.doesNotMatch(html({ unresolved: true }), /href="\/account|View my requests/);
  for (const b of [booking("pending_approval", "paid"), booking("confirmed", "paid"), booking("declined", "refunded"), booking("expired", "credited")]) {
    assert.match(html({ booking: b }), /href="\/account#requests"/);
  }
});

test("failed attempt shows in-flow, but a dead attempt is not restored on a fresh load", () => {
  assert.equal(checkoutOutcome({ status: "payment_failed", paymentStatus: "failed" } as never, false), "failed");
  for (const status of ["payment_failed", "declined", "cancelled", "expired"] as const) assert.equal(isDeadBooking({ status }), true);
  for (const status of ["pending_payment", "pending_approval", "confirmed"] as const) assert.equal(isDeadBooking({ status }), false);
});

const { formatReceiptTime } = await import("../components/payment-status-visual");
const visibleText = (out: string) => out.replace(/<[^>]*>/g, "").trim();

test("pre-choice QR remains visible; only a known processing choice becomes the full loader", () => {
  const qrPayment = createElement("section", { "data-payment-qr": true }, "Scan with your normal camera");
  const waiting = booking("pending_payment", "pending", { paymentFlow: "qr", paymentChoice: null });
  const out = html({ booking: waiting, qrPayment });
  assert.match(out, /data-payment-qr="true"[\s\S]*Scan with your normal camera/);
  assert.doesNotMatch(out, /class="processing"|Waiting for payment confirmation/);
  assert.doesNotMatch(html({ booking: waiting }), /class="processing"/, "no spinner for a QR with no choice even if its link is unavailable");
  assert.equal(visibleText(html({ booking: { ...waiting, paymentChoice: "success" } })), "Waiting for payment confirmation.");
  for (const props of [{ booking: { ...waiting, paymentChoice: "success", paymentStatus: "unknown" } }, { booking: { ...waiting, paymentChoice: "success" }, notice: "Could not check the saved payment. Try again." }, { booking: { ...waiting, paymentChoice: "success" }, unresolved: true }]) {
    const recovery = html(props);
    assert.doesNotMatch(recovery, /class="processing"/);
    assert.match(recovery, /Payment status not confirmed yet|Could not check/);
    assert.match(recovery, /Close payment details/);
  }
});

test("submitting replaces the form immediately with one waiting line, never a paid check", () => {
  const out = html({ submitting: true });
  assert.match(out, /class="processing" data-payment-state="submitting"/); assert.match(out, /data-animate="true"/);
  assert.equal(visibleText(out), "Waiting for payment confirmation.");
  assert.doesNotMatch(out, /<dl|textarea|data-payment-submit|simulator|Demo payment/);
  assert.doesNotMatch(out, /hd-pay__status--success|Payment received|progressbar|aria-valuenow|%|<svg|\d{1,2}:\d{2}/);
  assert.match(html({}), /Demo payment\. No real money moves\.[\s\S]*Swish simulator only/, "demo explanation stays before paying");
  assert.doesNotMatch(html({}), /data-payment-state/);
  assert.match(html({ submitting: true, walletAppliedOre: 30000, swishAmountOre: 0 }), /Sending your request…/);
});

test("pending and UNKNOWN: visible waiting, accurate text, no checkmark, progress or timestamp; retry unchanged", () => {
  const unknown = html({ unresolved: true });
  assert.match(unknown, /data-payment-state="unknown"/); assert.match(unknown, /data-animate="false"/, "nothing checks an unresolved network outcome until a retry");
  assert.match(unknown, /Payment outcome unknown/); assert.match(unknown, /Retry the same request/); assert.match(unknown, /No new payment will be created/);
  const checking = html({ booking: booking("pending_payment", "pending", { createdAt: "2026-11-28T16:47:00.000Z" }) });
  assert.match(checking, /data-payment-state="checking"/); assert.match(checking, /data-animate="true"/);
  assert.equal(visibleText(checking), "Waiting for payment confirmation.");
  assert.doesNotMatch(checking, /<dl|Listing|Dates|Total|Payment details/);
  assert.match(checking, /role="status">Waiting for payment confirmation\.</);
  assert.doesNotMatch(checking, /Swish test simulator — no real money|not confirmed yet|No new payment will be created|Payment outcome unknown/);
  const unknownBooking = html({ booking: booking("pending_payment", "unknown") });
  assert.match(unknownBooking, /Payment outcome unknown/); assert.doesNotMatch(unknownBooking, /Waiting for payment confirmation/, "unknown never looks like ordinary waiting");
  for (const out of [unknown, unknownBooking, html({ unresolved: true, submitting: true })]) {
    assert.match(out, /role="status">Payment status not confirmed yet\. Not sent to the owner until it is verified\./);
    assert.match(out, /Swish test simulator — no real money/); assert.match(out, /No new payment will be created/);
  }
  for (const out of [unknown, checking, html({ unresolved: true, submitting: true })]) {
    assert.doesNotMatch(out, /hd-pay__status--success|Payment received|Requested |17:47|\d+ ?%|<svg/);
    assert.doesNotMatch(out, /Awaiting owner approval/);
  }
  assert.match(html({ unresolved: true, submitting: true }), /data-payment-state="submitting"[\s\S]*Checking safely…/);
});

test("paid receipt: green hero, persisted Swish amount and metadata, yellow pending approval", () => {
  const b = booking("pending_approval", "paid", { totalOre: 30000, walletAppliedOre: 10000, swishAmountOre: 20000, createdAt: "2026-11-28T16:47:00.000Z" });
  const out = html({ booking: b, totalOre: 99900, swishAmountOre: 99900 });
  assert.match(out, /class="receipt"/); assert.match(out, /hd-pay__status hd-pay__status--success hero /);
  assert.match(out, /Payment received/); assert.match(out, /Requested 28 Nov 2026, 17:47/);
  assert.match(out, /amountLabel">Total<\/p><p class="amount">SEK\s*300/, "headline is the canonical booking total, not the Swish portion");
  assert.doesNotMatch(out, /999/); assert.match(out, /Payment details[\s\S]*Balance reserved[\s\S]*Swish test payment[\s\S]*SEK\s*200/);
  assert.equal(out.split("Swish test payment").length, 2, "Swish amount appears once, in collapsed details");
  assert.equal((out.match(/Drill/g) ?? []).length, 1, "title not duplicated on the receipt");
  assert.match(out, /Swish test simulator — no real money/);
  assert.match(out, /approvalNote[\s\S]*hd-badge approvalBadge[\s\S]*Awaiting owner approval[\s\S]*not booked or confirmed until the owner approves/);
  assert.doesNotMatch(out, /Booked · owner approved|BankID/);
  assert.doesNotMatch(out, /aria-live="polite"[^>]*>[^<]*<span class="sparkles"/, "animation is outside the live region");
  const wallet = html({ booking: booking("pending_approval", "paid", { walletAppliedOre: 30000, swishAmountOre: 0 }) });
  assert.match(wallet, /Demo balance — no real money/); assert.doesNotMatch(wallet, /Swish test payment/); assert.match(wallet, /amountLabel">Total<\/p><p class="amount">SEK\s*300/);
});

test("confirmed is distinct from awaiting approval", () => {
  const out = html({ booking: booking("confirmed", "paid") });
  assert.match(out, /heroConfirmed/); assert.match(out, /Booking confirmed/); assert.match(out, /Booked · owner approved/);
  assert.doesNotMatch(out, /approvalBadge|Awaiting owner approval|Requested /);
});

test("failed and refunded are visibly distinct and keep their status", () => {
  const failed = html({ booking: booking("payment_failed", "failed") });
  assert.match(failed, /data-payment-failure/); assert.doesNotMatch(failed, /waiting|receipt"|approvalBadge/);
  const refunded = html({ booking: booking("declined", "refunded", { originalRefundOre: 30000 }) });
  assert.match(refunded, /hd-pay__status closed/); assert.match(refunded, /↩/); assert.match(refunded, /Your request was declined/); assert.match(refunded, /SEK\s*300 refunded to your original payment source/); assert.doesNotMatch(refunded, /Listing|Total|Dates/); assert.match(refunded, /Keep open/);
  assert.doesNotMatch(refunded, /data-payment-state|hd-pay__status--success|approvalBadge/);
});

test("receipt time is deterministic Stockholm time and rejects invalid input", () => {
  assert.equal(formatReceiptTime("2026-07-01T10:05:00.000Z"), "1 Jul 2026, 12:05");
  assert.equal(formatReceiptTime("nope"), null);
});

test("checkout dates: single day once, same year omits year, cross-year shows both", () => {
  assert.equal(formatCheckoutRange("2026-07-03", "2026-07-03", 1), "Fri 3 Jul · 1 day".replace("Fri ", "Fri "));
  assert.equal(formatCheckoutRange("2026-07-03", "2026-07-05", 3), "Fri 3 Jul – Sun 5 Jul · 3 days");
  assert.equal(formatCheckoutRange("2026-12-30", "2027-01-02", 4), "Wed, 30 Dec 2026 – Sat, 2 Jan 2027 · 4 days");
  assert.equal(formatCheckoutRange("2028-02-28", "2028-03-01", 3), "Mon 28 Feb – Wed 1 Mar · 3 days");
  assert.equal(formatCheckoutRange("2028-02-29", "2028-02-29", 1), "Tue 29 Feb · 1 day");
});

test("wallet-only success uses the neutral blue check; Swish and mixed keep the green receipt", () => {
  const wallet = html({ booking: booking("pending_approval", "paid", { swishAmountOre: 0, walletAppliedOre: 30000 }), walletAppliedOre: 0, swishAmountOre: 30000 });
  assert.match(wallet, /data-receipt-kind="wallet"/);
  assert.match(wallet, /data-wallet-success/);
  assert.doesNotMatch(wallet, /data-receipt-badge|sparkles/);
  assert.match(wallet, /Payment received/);
  for (const extra of [{}, { swishAmountOre: 10000, walletAppliedOre: 20000 }]) {
    const other = html({ booking: booking("pending_approval", "paid", extra), swishAmountOre: 0 });
    assert.match(other, /data-receipt-kind="swish"/);
    assert.match(other, /data-receipt-badge/);
  }
  for (const [status, pay] of [["pending_payment", "unknown"], ["pending_approval", "unknown"], ["payment_failed", "failed"]] as const) {
    assert.doesNotMatch(html({ booking: booking(status, pay, { swishAmountOre: 0, walletAppliedOre: 30000 }) }), /data-wallet-success|Payment received/);
  }
});
