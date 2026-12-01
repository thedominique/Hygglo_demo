import { bookingCreateSchema, calculateBookingPricing, type BookingPricing, calendarDateSchema, type Booking, type BookingCreate } from "@demo/contracts";
import { formatOre } from "../lib/booking-ui";

// Pure booking-request rules, kept separate from React for unit tests.

export type BookingFailure = "login" | "conflict" | "rejected" | "unknown";

/**
 * status is the HTTP status of an API error response, or null when no response
 * arrived (network failure, abort, timeout). Without a definitive answer the
 * reservation may exist, so the outcome is "unknown": the same requestId must
 * be retried instead of submitting a new one.
 */
export function classifyBookingFailure(status: number | null): BookingFailure {
  if (status === null || status <= 0 || status >= 500) return "unknown";
  if (status === 401) return "login";
  if (status === 409) return "conflict";
  return "rejected";
}

/**
 * Keeps one requestId per attempt. A new id is issued only after a definitive
 * outcome; while an attempt is unresolved every retry reuses its id so the
 * server can deduplicate.
 */
export class BookingAttempt {
  private id: string | null = null;
  private unresolved = false;

  constructor(private readonly newId: () => string) {}

  /** The id to send for this submission. */
  begin(): string {
    if (!this.id) this.id = this.newId();
    this.unresolved = true;
    return this.id;
  }

  /** Call with the result of a submission. */
  settle(outcome: "success" | BookingFailure): void {
    if (outcome === "unknown" || outcome === "login") return;
    this.unresolved = false;
    this.id = null;
  }

  /** True while the last submission has no definitive answer. */
  get pendingUnknown(): boolean {
    return this.unresolved && this.id !== null;
  }

  /** Drop an unresolved attempt; only after the user explicitly chooses to. */
  abandon(): void {
    this.unresolved = false;
    this.id = null;
  }
}

export function checkoutQuote(totalSek: number, balanceOre: number, useBalance: boolean) {
  const totalOre = totalSek * 100;
  const walletAppliedOre = useBalance ? Math.min(balanceOre, totalOre) : 0;
  return { totalOre, walletAppliedOre, swishAmountOre: totalOre - walletAppliedOre };
}

export function bookingStatusLabel(booking: Booking): string {
  switch (booking.status) {
    case "pending_payment": return booking.paymentStatus === "unknown" ? "Payment outcome unknown" : "Verifying test payment";
    case "pending_approval": return "Paid · awaiting owner approval";
    case "confirmed": return booking.paymentStatus === "paid" ? "Booking confirmed" : "Legacy reservation · not paid";
    case "declined": return (booking.originalRefundOre ?? 0) > 0 ? "Declined · refund simulated" : "Declined · wallet credited";
    case "expired": return "Request expired";
    case "payment_failed": return "Test payment failed";
    case "cancelled": return "Cancelled";
  }
}
export function bookingStatusDetail(booking: Booking): string {
  if (booking.status === "pending_payment") return "The rental is not confirmed. An uncertain payment is never resubmitted or treated as paid. You can leave this page; the server keeps checking.";
  const v2 = booking.financialPolicyVersion === "original-source-v1";
  if (booking.status === "pending_approval") return v2
    ? `Your request is fully funded. The owner has 24 hours to approve it. ${declineRule(booking)}`
    : "Your request is fully funded. The owner has 24 hours to approve it. A decline or expiry credits the full rental total to your demo wallet, not to your bank account.";
  if (booking.status === "confirmed" && booking.paymentStatus === "paid") return v2
    ? (booking.ownerEarningsStatus === "available" ? "The owner approved your paid request. Their demo earnings are now available; a test withdrawal is separate."
      : "The owner approved your paid request. Their demo earnings stay pending until the rental is complete; nothing is credited yet.")
    : "The owner approved your paid request and received demo wallet credit. A test withdrawal is separate; no automatic payout was sent.";
  if (v2 && (booking.status === "declined" || booking.status === "expired" || booking.status === "payment_failed" || booking.status === "cancelled") && (booking.walletReturnedOre > 0 || (booking.originalRefundOre ?? 0) > 0))
    return `${booking.walletReturnedOre > 0 ? "Wallet balance used was restored to your demo wallet. " : ""}${(booking.originalRefundOre ?? 0) > 0 ? `${formatSek(booking.originalRefundOre ?? 0)} of the Swish-funded part was refunded to the original payment source (simulated; no real bank refund). ` : ""}`.trim();
  if (booking.walletReturnedOre > 0) return "The amount shown below was returned to your demo wallet, not refunded to a bank account.";
  if (booking.status === "confirmed") return "This older demo reservation was never paid. No payment or owner credit has been invented for it.";
  return "No booking is confirmed. You may choose available dates for a new request.";
}
/** What happens on decline/expiry, from the booking's saved refund preference. */
export function declineRule(booking: Pick<Booking, "refundPreference" | "swishAmountOre">): string {
  if (booking.swishAmountOre === 0) return "If declined or expired, the wallet balance used is restored (simulated).";
  return booking.refundPreference === "wallet"
    ? "If declined or expired, any wallet balance used and the Swish-funded part are returned to your demo wallet (your choice; simulated)."
    : "If declined or expired, any wallet balance used is restored and the Swish-funded part is refunded to the original payment source (simulated; no real bank refund).";
}
export function canCancelBooking(booking: Booking): boolean {
  return booking.status === "pending_approval" || (booking.status === "confirmed" && booking.paymentStatus === "not_paid");
}

export type SavedCheckout = {
  selection: { startDate: string | null; endDate: string | null };
  userId: string | null; request: CheckoutRequest | null; bookingId: string | null;
};
export type RefundPreference = NonNullable<BookingCreate["refundPreference"]>;
export type CheckoutRequest = BookingCreate;
/** No tokens or credentials: only a same-tab retry payload, bound to its original user. */
export function parseSavedCheckout(text: string | null, listingId: string): SavedCheckout | null {
  try {
    const value = JSON.parse(text ?? "null");
    if (!value || !value.selection || ![value.selection.startDate, value.selection.endDate].every((date) => date === null || calendarDateSchema.safeParse(date).success)) return null;
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
    if (value.userId !== null && (typeof value.userId !== "string" || !uuid.test(value.userId))) return null;
    if (value.bookingId !== null && (typeof value.bookingId !== "string" || !uuid.test(value.bookingId))) return null;
    const parsed = value.request === null ? null : bookingCreateSchema.safeParse(value.request);
    if (parsed && (!parsed.success || parsed.data.listingId !== listingId || !value.userId)) return null;
    return { selection: value.selection, userId: value.userId, request: parsed?.success ? parsed.data : null, bookingId: value.bookingId };
  } catch { return null; }
}


export const formatSek = formatOre;

/** Fee breakdown for a not-yet-created request: computed from the quote total. */
export function checkoutPricing(totalSek: number): BookingPricing {
  return calculateBookingPricing(totalSek * 100);
}

/** Saved bookings show their stored pricing only; absent (legacy) means no fee is claimed. */
export function savedPricing(booking: Pick<Booking, "pricing">): BookingPricing | null {
  return booking.pricing ?? null;
}

export function ownerFeeLabel(pricing: BookingPricing): string {
  return pricing.policyVersion === "legacy-no-fee" ? "No owner service fee recorded" : `Owner service fee 20%: ${formatSek(pricing.ownerServiceFeeOre)}`;
}

export type CheckoutOutcome = "none" | "pending" | "sent" | "failed" | "closed";
export type PaymentScenario = "success" | "error";

/**
 * What the pop-up may claim. Only the server's booking decides: "sent" requires
 * pending_approval or a confirmed, paid booking; a failed provider is the only
 * definitive failure; pending_payment (and no booking yet) is never success.
 */
export function checkoutOutcome(booking: Pick<Booking, "status" | "paymentStatus"> | null, unresolved: boolean): CheckoutOutcome {
  if (!booking) return unresolved ? "pending" : "none";
  if (["pending_approval", "confirmed"].includes(booking.status) && booking.paymentStatus === "paid") return "sent";
  if (booking.status === "pending_approval") return "pending";
  if (booking.status === "payment_failed") return "failed";
  if (booking.status === "pending_payment") return "pending";
  return "closed";
}

/** Unfunded and dead: must not take over the listing page when it is opened again. */
export function isDeadBooking(booking: Pick<Booking, "status">): boolean {
  return ["payment_failed", "declined", "cancelled", "expired"].includes(booking.status);
}

/** A funded receipt may be left behind deliberately; an ambiguous payment may not. */
export function canStartAnotherRequest(booking: Pick<Booking, "status" | "paymentStatus"> | null, unresolved: boolean): boolean {
  return Boolean(booking && !unresolved && (isDeadBooking(booking) || checkoutOutcome(booking, false) === "sent"));
}

/** Only this renter's live requests on this listing become private calendar marks. */
export function ownPendingRequests(bookings: Booking[], userId: string, listingId: string): Booking[] {
  return bookings.filter((booking) => booking.renter.id === userId && booking.listingId === listingId && ["pending_payment", "pending_approval"].includes(booking.status));
}

/** The scenario is part of the frozen request; wallet-only requests carry none. */
export function scenarioFor(swishAmountOre: number, scenario: PaymentScenario): PaymentScenario | undefined {
  return swishAmountOre > 0 ? scenario : undefined;
}

export function similarItemsHref(listing: { category?: string; city?: string }): string {
  if (listing.category === undefined || listing.city === undefined) return "#related-heading";
  return `/?category=${encodeURIComponent(listing.category)}&city=${encodeURIComponent(listing.city)}#catalogue`;
}

export const DEMO_NOTICE = "Demo only. You cannot pay with your real Swish app. No real money moves. Use the button below to test Swish’s simulator.";
export const FAILED_PAYMENT_TEXT = "Something went wrong. The test payment failed. Your request was not sent to the owner.";

/** Wallet-only requests have nothing to refund to a bank/Swish, so no preference is sent. */
export function refundPreferenceFor(swishAmountOre: number, keepInWallet: boolean): RefundPreference | undefined {
  return swishAmountOre > 0 ? (keepInWallet ? "wallet" : "original") : undefined;
}
export const REFUND_DEFAULT_TEXT = "If declined or expired: restore any wallet balance used and refund the Swish-funded part (simulated).";
export const REFUND_WALLET_ONLY_TEXT = "If declined or expired: restore the wallet balance used (simulated).";
export const REFUND_KEEP_LABEL = "Keep any Swish refund in my demo wallet instead";
