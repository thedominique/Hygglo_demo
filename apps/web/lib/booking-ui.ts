import type { Booking } from "@demo/contracts";
import { formatCurrency } from "./currency";

export type BookingView = Pick<Booking, "status" | "paymentStatus" | "renter" | "owner" | "ownerCredited" | "walletAppliedOre" | "swishAmountOre" | "walletReturnedOre"> &
  Partial<Pick<Booking, "financialPolicyVersion" | "originalRefundOre" | "refundStatus" | "ownerEarningsStatus" | "pricing">>;

export function formatOre(ore: number): string {
  return formatCurrency(ore / 100);
}

export function statusLabel(b: Pick<Booking, "status">): string {
  switch (b.status) {
    case "pending_payment": return "Awaiting payment";
    case "pending_approval": return "Pending approval";
    case "confirmed": return "Confirmed";
    case "declined": return "Declined";
    case "payment_failed": return "Payment failed";
    case "expired": return "Expired";
    case "cancelled": return "Cancelled";
  }
}

/** Only bookings the API explicitly stamped with the current policy; everything else is legacy. */
export function isOriginalSourcePolicy(b: Pick<BookingView, "financialPolicyVersion">): boolean {
  return b.financialPolicyVersion === "original-source-v1";
}

const ended = (b: Pick<Booking, "status">) => b.status === "declined" || b.status === "cancelled" || b.status === "expired";

/** Separate fictional lines: simulated original-source refund vs. amount restored to the demo wallet. */
export function refundLines(b: BookingView): string[] {
  if (!isOriginalSourcePolicy(b) || !ended(b)) return [];
  const lines: string[] = [];
  const original = b.originalRefundOre ?? 0;
  if (original > 0) lines.push(`Original payment refund SIMULATED ${formatOre(original)} (fictional Swish test, no real money moves)`);
  if (b.walletReturnedOre > 0) lines.push(`Restored to demo wallet ${formatOre(b.walletReturnedOre)}`);
  return lines;
}

export function paymentLabel(b: BookingView): string {
  // New simulated original-source refunds may carry paymentStatus "refunded"; never call that wallet-credited.
  if (isOriginalSourcePolicy(b) && b.paymentStatus === "refunded" && !ended(b)) return (b.originalRefundOre ?? 0) > 0 ? "Original-source refund (simulated)" : "Refunded (simulated)";
  if (isOriginalSourcePolicy(b) && ended(b)) {
    const original = (b.originalRefundOre ?? 0) > 0, wallet = b.walletReturnedOre > 0;
    if (original && wallet) return "Original-source refund (simulated) and wallet restored";
    if (original) return "Original-source refund (simulated)";
    if (wallet) return "Restored to demo wallet";
    return "Not charged";
  }
  if (b.status === "declined" || b.status === "cancelled" || b.status === "expired") return b.walletReturnedOre > 0 ? "Returned to demo wallet" : "Not charged";
  switch (b.paymentStatus) {
    case "paid":
    case "credited":
      if (b.walletAppliedOre > 0 && b.swishAmountOre > 0) return "Paid with demo wallet and Swish test";
      if (b.walletAppliedOre > 0) return "Paid with demo wallet";
      if (b.swishAmountOre > 0) return "Paid with Swish test";
      return b.paymentStatus === "credited" ? "Returned to demo wallet" : "Paid";
    case "pending": return "Payment pending";
    case "failed": return "Payment failed";
    case "unknown": return "Payment status unknown";
    case "not_paid": return "Not paid";
    case "refunded": return "Refunded (simulated)";
  }
}

/** Changes whenever a booking change can alter the wallet balance. */
export function walletSignature(list: readonly (BookingView & Pick<Booking, "id">)[]): string {
  return list.map((b) => `${b.id}:${b.status}:${b.paymentStatus}:${b.walletAppliedOre}:${b.swishAmountOre}:${b.walletReturnedOre}:${b.ownerCredited ? 1 : 0}:${b.originalRefundOre ?? 0}:${b.refundStatus ?? ""}:${b.ownerEarningsStatus ?? ""}`).sort().join("|");
}

export function canDecide(b: BookingView, userId: string): boolean {
  return b.status === "pending_approval" && b.owner.id === userId;
}

export function canCancel(b: BookingView, userId: string): boolean {
  return b.status === "pending_approval" && b.renter.id === userId;
}

export function isPending(b: Pick<Booking, "status">): boolean {
  return b.status === "pending_approval" || b.status === "pending_payment";
}

/** Explicit demo milestone: new-policy, confirmed, paid, owner earnings still pending. */
export function canComplete(b: BookingView, userId: string): boolean {
  return isOriginalSourcePolicy(b) && b.owner.id === userId && b.status === "confirmed" && b.paymentStatus === "paid"
    && !b.ownerCredited && b.ownerEarningsStatus === "pending";
}

/** Sum of persisted owner nets still pending for this user; never recomputed from today's fees. */
export function pendingEarningsOre(list: readonly BookingView[], userId: string): number {
  let sum = 0;
  for (const b of list) {
    if (b.owner.id !== userId || !b.pricing) continue;
    if (!isOriginalSourcePolicy(b) || b.status !== "confirmed" || b.paymentStatus !== "paid" || b.ownerCredited || b.ownerEarningsStatus !== "pending") continue;
    sum += b.pricing.ownerNetOre;
  }
  return sum;
}

/** Only owner approval reserves dates; a funded request or an unpaid checkout does not. */
export const RENTER_PENDING_TIP = "Only owner approval reserves the dates. If another request gets them first, yours is declined and refunded (simulated).";

/** Neutral: the contract carries no decline reason, so never claim the owner personally chose it. */
export function declinedNote(b: BookingView, renting: boolean): string {
  const base = renting
    ? "The owner declined, or another request got the dates first. The reason is not recorded."
    : "You declined this, or it was declined when you approved another request for overlapping dates.";
  const money = refundLines(b);
  return money.length ? `${base} ${money.join(". ")}.` : base;
}

export function ownerNote(b: BookingView, userId: string): string | null {
  if (b.owner.id !== userId) return null;
  if (isOriginalSourcePolicy(b)) {
    if (b.status === "pending_approval") return "Approving declines and refunds other funded requests for these dates. Earnings stay pending until you complete the demo rental.";
    if (b.status === "confirmed" && b.ownerEarningsStatus === "pending") return "Dates confirmed. Earnings stay pending until you complete the demo rental.";
    if (b.status === "confirmed" && (b.ownerCredited || b.ownerEarningsStatus === "available")) return "Demo rental completed. Net earnings are available in your demo wallet.";
    return null;
  }
  if (b.status === "confirmed" && b.ownerCredited) return "Demo wallet credited. Payout to a bank is manual from your wallet.";
  if (b.status === "pending_approval") return "Funded request. Approve to confirm and credit your demo wallet.";
  return null;
}
