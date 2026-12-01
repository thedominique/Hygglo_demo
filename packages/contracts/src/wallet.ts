import { z } from "zod";
import { swishStatusSchema } from "./swish.js";

export const WALLET_PAYOUT_MAX_ORE = 100000;
const ore = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const walletPayoutCreateSchema = z.object({
  requestId: z.string().uuid(), amountOre: ore.min(1).max(WALLET_PAYOUT_MAX_ORE),
}).strict();
export const walletEntrySchema = z.object({
  id: z.string().uuid(), amountOre: z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
  kind: z.string(), bookingId: z.string().uuid().nullable(), createdAt: z.string().datetime(),
});
export const walletPayoutSchema = z.object({
  id: z.string().uuid(), requestId: z.string().uuid(), amountOre: ore.min(1).max(WALLET_PAYOUT_MAX_ORE),
  status: swishStatusSchema, environment: z.literal("mss"), createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
});
export const walletResponseSchema = z.object({
  balanceOre: ore, entries: z.array(walletEntrySchema), payouts: z.array(walletPayoutSchema),
  payoutAvailable: z.boolean(), maxPayoutOre: z.literal(WALLET_PAYOUT_MAX_ORE),
});
export type WalletPayout = z.infer<typeof walletPayoutSchema>;
export type WalletResponse = z.infer<typeof walletResponseSchema>;
