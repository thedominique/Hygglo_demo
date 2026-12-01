import type { Booking } from "@demo/contracts";
import { formatOre } from "../lib/booking-ui";

/** Display the persisted snapshot, never apply today's fee policy to an old booking. */
export function ownerPricingSummary(booking: Pick<Booking, "pricing" | "ownerCredited" | "owner" | "financialPolicyVersion" | "ownerEarningsStatus">, userId: string): string | null {
  if (booking.owner.id !== userId || !booking.pricing) return null;
  const pricing = booking.pricing;
  const policy = pricing.policyVersion === "owner20-v1" ? "20%" : "legacy, no fee";
  return `Owner service fee (${policy}) ${formatOre(pricing.ownerServiceFeeOre)} · ${booking.ownerCredited ? "Net earned" : label(booking)} ${formatOre(pricing.ownerNetOre)}`;
}

/** The owner's one visible amount: their persisted net, never the renter's total. Null without a pricing snapshot. */
export function ownerAmount(booking: Pick<Booking, "pricing" | "ownerCredited" | "owner" | "financialPolicyVersion" | "ownerEarningsStatus">, userId: string): { label: string; ore: number } | null {
  if (booking.owner.id !== userId || !booking.pricing) return null;
  return { label: booking.ownerCredited ? "Net earned" : label(booking), ore: booking.pricing.ownerNetOre };
}

/** Fee line for the collapsed details only; a zero (legacy) fee gets no line. */
export function ownerFeeLine(booking: Pick<Booking, "pricing" | "owner">, userId: string): string | null {
  if (booking.owner.id !== userId || !booking.pricing || booking.pricing.ownerServiceFeeOre <= 0) return null;
  const policy = booking.pricing.policyVersion === "owner20-v1" ? " (20%)" : "";
  return `Owner service fee${policy} ${formatOre(booking.pricing.ownerServiceFeeOre)}`;
}

function label(b: Pick<Booking, "financialPolicyVersion" | "ownerEarningsStatus">): string {
  if (b.financialPolicyVersion !== "original-source-v1") return "Owner net on approval";
  return b.ownerEarningsStatus === "pending" ? "Net pending" : b.ownerEarningsStatus === "available" ? "Net earned" : "Owner net after completion";
}
