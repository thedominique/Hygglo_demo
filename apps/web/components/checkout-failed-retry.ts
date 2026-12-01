import { bookingCreateSchema, type Availability, type Booking, type BookingCreate } from "@demo/contracts";
import { inclusiveDays, validateRange } from "./listing-dates";

/** Both fields must be authoritative: closed/refunded/unknown is not a failed payment. */
export function canRetryFailedPayment(booking: Pick<Booking, "status" | "paymentStatus"> | null, unresolved = false): boolean {
  return Boolean(!unresolved && booking?.status === "payment_failed" && booking.paymentStatus === "failed");
}

/** Build a new immutable attempt, not a replay of the old phone choice or capability. */
export function freshFailedPaymentRequest({ booking, original, availability, userId, balanceOre, requestId }: {
  booking: Booking; original: BookingCreate | null; availability: Availability; userId: string; balanceOre: number; requestId: string;
}): BookingCreate {
  const review = () => new Error("Payment details changed. Choose Payment options to review before paying.");
  if (!canRetryFailedPayment(booking) || booking.renter.id !== userId || !original || original.requestId === requestId || original.listingId !== booking.listingId || availability.listingId !== booking.listingId) throw review();
  if (original.startDate !== booking.startDate || original.endDate !== booking.endDate || original.paymentFlow !== "qr" || booking.paymentFlow !== "qr" || original.useBalance || booking.walletAppliedOre !== 0 || !availability.checkoutAvailable) throw review();
  const range = { startDate: booking.startDate, endDate: booking.endDate };
  if (validateRange(range, availability) || (availability.availableFrom && range.startDate < availability.availableFrom) || (availability.availableUntil && range.endDate > availability.availableUntil)) throw new Error("These dates are no longer available. Choose Payment options to review.");
  const totalOre = (availability.dailyPriceSek ?? 0) * inclusiveDays(range.startDate, range.endDate) * 100;
  if (totalOre !== booking.totalOre || totalOre > availability.checkoutMaxTotalSek * 100 || booking.swishAmountOre !== totalOre || (original.expectedTotalOre !== undefined && original.expectedTotalOre !== totalOre) || !Number.isSafeInteger(balanceOre)) throw review();
  if (original.paymentIdentity === "bankid-test" && availability.bankidTestAvailable !== true) throw new Error("BankID TEST is no longer available. Choose Payment options to review.");
  return bookingCreateSchema.parse({ listingId: booking.listingId, ...range, requestId, useBalance: false, expectedWalletAppliedOre: 0, expectedTotalOre: totalOre, paymentFlow: "qr", ...(original.paymentIdentity ? { paymentIdentity: original.paymentIdentity } : {}), ...(original.refundPreference ? { refundPreference: original.refundPreference } : {}), ...(original.note ? { note: original.note } : {}) });
}
