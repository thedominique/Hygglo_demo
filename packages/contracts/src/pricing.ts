import { z } from "zod";

/** Verified Hygglo Sweden owner commission; this demo does not reproduce its variable renter fee. */
export const OWNER_SERVICE_FEE_BPS = 2000;
export const DEMO_FEE_POLICY = "owner20-v1" as const;
const ore = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const bookingPricingSchema = z.object({
  policyVersion: z.enum([DEMO_FEE_POLICY, "legacy-no-fee"]),
  rentalSubtotalOre: ore,
  renterBookingFeeOre: ore,
  ownerServiceFeeOre: ore,
  ownerNetOre: ore,
  totalChargeOre: ore,
});
export type BookingPricing = z.infer<typeof bookingPricingSchema>;

/** Integer-öre, half-up commission. Renter fee is deliberately zero, not a claimed Hygglo rate. */
export function calculateBookingPricing(rentalSubtotalOre: number): BookingPricing {
  if (!Number.isSafeInteger(rentalSubtotalOre) || rentalSubtotalOre < 0) throw new RangeError("Rental subtotal must be safe integer öre.");
  const ownerServiceFeeOre = Number((BigInt(rentalSubtotalOre) * BigInt(OWNER_SERVICE_FEE_BPS) + 5000n) / 10000n);
  return { policyVersion: DEMO_FEE_POLICY, rentalSubtotalOre, renterBookingFeeOre: 0, ownerServiceFeeOre,
    ownerNetOre: rentalSubtotalOre - ownerServiceFeeOre, totalChargeOre: rentalSubtotalOre };
}
