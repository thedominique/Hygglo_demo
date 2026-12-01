import type { Booking } from "@demo/contracts";
import { checkoutOutcome } from "./listing-booking-flow";

/** A backdrop must never dismiss a draft or an unresolved payment. */
export function checkoutCanClose(booking: Booking | null, unresolved: boolean, submitting: boolean): boolean {
  if (!booking || unresolved || submitting) return false;
  return ["sent", "failed", "closed"].includes(checkoutOutcome(booking, false));
}

/** Only an unstarted QR operation can be cancelled without risking a refund. */
export function checkoutCanCancel(booking: Booking | null): boolean {
  return Boolean(booking && booking.status === "pending_payment" && booking.paymentStatus === "pending" && booking.paymentFlow === "qr" && !booking.paymentChoice);
}
