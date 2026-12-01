import assert from "node:assert/strict";
import test from "node:test";
import type { Booking } from "@demo/contracts";
import { checkoutCanCancel, checkoutCanClose } from "../components/checkout-close-guard";

const booking = (changes: Partial<Booking> = {}) => ({ status: "pending_payment", paymentStatus: "pending", paymentFlow: "qr", paymentChoice: null, ...changes }) as Booking;
test("drafts, in-flight and unknown operations cannot dismiss on backdrop", () => {
  assert.equal(checkoutCanClose(null, false, false), false);
  assert.equal(checkoutCanClose(null, true, false), false);
  assert.equal(checkoutCanClose(booking(), false, false), false);
  assert.equal(checkoutCanClose(booking({ paymentStatus: "unknown" }), false, false), false);
  assert.equal(checkoutCanClose(booking({ status: "pending_approval", paymentStatus: "paid" }), false, true), false);
});
test("only authoritative terminal results can dismiss", () => {
  for (const status of ["cancelled", "expired", "declined", "payment_failed"] as const) assert(checkoutCanClose(booking({ status }), false, false));
  assert(checkoutCanClose(booking({ status: "pending_approval", paymentStatus: "paid" }), false, false));
  assert(checkoutCanClose(booking({ status: "confirmed", paymentStatus: "paid" }), false, false));
});
test("cancel endpoint is only offered an unstarted pending QR request", () => {
  assert(checkoutCanCancel(booking()));
  assert.equal(checkoutCanCancel(null), false);
  for (const changes of [{ paymentChoice: "success" }, { paymentStatus: "unknown" }, { paymentFlow: "direct" }, { status: "pending_approval", paymentStatus: "paid" }, { status: "cancelled" }] as Partial<Booking>[]) assert.equal(checkoutCanCancel(booking(changes)), false);
});
