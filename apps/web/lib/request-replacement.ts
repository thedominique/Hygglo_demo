import { bookingReplacementSchema, calendarDateSchema, type Availability, type Booking, type BookingReplacement } from "@demo/contracts";
import { addDays, inclusiveDays, validateRange } from "../components/listing-dates";

export const REPLACEMENT_WARNING = "Submitting replaces your current request. Its payment is returned using its original refund choice, and a new test payment may be needed. If that payment fails, the old request stays withdrawn.";
export type RequestDraft = { startDate: string; endDate: string; note: string; useBalance: boolean; refundPreference: "original" | "wallet"; paymentScenario: "success" | "error"; paymentIdentity?: "bankid-test" };
export type ReplacementAttempt = { oldId: string; payload: BookingReplacement };
export type SavedReplacement = { userId: string; oldId: string; draft: RequestDraft; attempt: ReplacementAttempt | null; replacementId: string | null };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const replacementStorageKey = (userId: string, oldId: string) => `request-replacement:v1:${userId}:${oldId}`;
export function canReplaceRequest(booking: Booking, userId: string, now = Date.now()): boolean {
  return booking.renter.id === userId && booking.owner.id !== userId && booking.status === "pending_approval" && booking.paymentStatus === "paid" && !booking.replacementBookingId && Boolean(booking.holdExpiresAt && Date.parse(booking.holdExpiresAt) > now);
}
/** Original-source Swish refunds are never available wallet money. */
export function projectedReplacementWallet(walletOre: number, booking: Booking): number {
  return walletOre + booking.totalOre - (booking.financialPolicyVersion === "original-source-v1" && booking.refundPreference !== "wallet" ? booking.swishAmountOre : 0);
}
export function replacementQuote(draft: RequestDraft, dailyPriceSek: number, walletOre: number, booking: Booking) {
  const days = inclusiveDays(draft.startDate, draft.endDate);
  const totalOre = dailyPriceSek * days * 100;
  const projectedWalletOre = projectedReplacementWallet(walletOre, booking);
  const walletAppliedOre = draft.useBalance && projectedWalletOre >= totalOre ? totalOre : 0;
  return { days, totalOre, projectedWalletOre, walletAppliedOre, swishAmountOre: totalOre - walletAppliedOre };
}
export function replacementRangeError(draft: RequestDraft, availability: Availability): string | null {
  if (!calendarDateSchema.safeParse(draft.startDate).success || !calendarDateSchema.safeParse(draft.endDate).success) return "Choose valid pick-up and return dates.";
  const error = validateRange(draft, { ...availability, maxDate: availability.maxDate < addDays(availability.today, 365) ? availability.maxDate : addDays(availability.today, 365) });
  if (error) return error;
  if ((availability.availableFrom && draft.startDate < availability.availableFrom) || (availability.availableUntil && draft.endDate > availability.availableUntil)) return "Those dates are outside the listing’s availability.";
  return null;
}
export function parseSavedReplacement(text: string | null, userId: string, oldId: string, listingId: string): SavedReplacement | null {
  try {
    const v = JSON.parse(text ?? "null");
    if (!v || v.userId !== userId || v.oldId !== oldId || !uuid.test(userId) || !uuid.test(oldId)) return null;
    const d = v.draft;
    if (!d || !calendarDateSchema.safeParse(d.startDate).success || !calendarDateSchema.safeParse(d.endDate).success || typeof d.note !== "string" || d.note.length > 1000 || typeof d.useBalance !== "boolean" || !["original", "wallet"].includes(d.refundPreference) || !["success", "error"].includes(d.paymentScenario)) return null;
    if (d.paymentIdentity !== undefined && (d.paymentIdentity !== "bankid-test" || d.useBalance)) return null;
    if (v.replacementId !== null && (typeof v.replacementId !== "string" || !uuid.test(v.replacementId))) return null;
    if (v.attempt !== null) {
      if (v.attempt?.oldId !== oldId) return null;
      const parsed = bookingReplacementSchema.safeParse(v.attempt.payload);
      if (!parsed.success || parsed.data.request.listingId !== listingId) return null;
      // Retain the exact submitted object, not schema defaults or a reconstructed payload.
    }
    return v;
  } catch { return null; }
}
