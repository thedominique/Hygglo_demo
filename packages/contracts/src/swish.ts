import { z } from "zod";

/** Swish Payment Request and MSS amount spec: 0.01–999999999999.99 SEK.
 * https://developer.swish.nu/api/payment-request · https://developer.swish.nu/api/mss
 */
export const SWISH_PROVIDER_MAX_AMOUNT_ORE = 99999999999999;
/** Technical storage bound (PostgreSQL integer öre), not a Swish or demo-policy limit. */
export const SWISH_MAX_AMOUNT_ORE = Math.min(SWISH_PROVIDER_MAX_AMOUNT_ORE, 2147483647);

export const swishKindSchema = z.enum(["payment", "payout"]);
export const swishScenarioSchema = z.enum(["success", "error"]);
export const swishStatusSchema = z.enum(["CREATING", "CREATED", "PAID", "DECLINED", "ERROR", "CANCELLED", "UNKNOWN"]);

export const swishCreateSchema = z.object({
  requestId: z.string().uuid(),
  kind: swishKindSchema,
  amountOre: z.number().int().min(1).max(SWISH_MAX_AMOUNT_ORE),
  scenario: swishScenarioSchema,
}).strict();

export const swishTransactionSchema = z.object({
  id: z.string().uuid(),
  environment: z.literal("mss"),
  kind: swishKindSchema,
  amountOre: z.number().int().positive(),
  currency: z.literal("SEK"),
  scenario: swishScenarioSchema,
  status: swishStatusSchema,
  upstreamId: z.string().regex(/^[0-9A-F]{32}$/),
  paymentReference: z.string().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  callbackReceived: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const swishConfigSchema = z.object({
  environment: z.literal("mss"),
  available: z.boolean(),
  merchantAlias: z.literal("1234679304"),
  testPayerAlias: z.literal("4671234768"),
  testPayeeAlias: z.literal("46722334455"),
  testPayeeSsn: z.literal("197501088327"),
  maxAmountOre: z.literal(SWISH_MAX_AMOUNT_ORE),
  reason: z.string().optional(),
});

export type SwishKind = z.infer<typeof swishKindSchema>;
export type SwishScenario = z.infer<typeof swishScenarioSchema>;
export type SwishStatus = z.infer<typeof swishStatusSchema>;
export type SwishCreate = z.infer<typeof swishCreateSchema>;
export type SwishTransaction = z.infer<typeof swishTransactionSchema>;
export type SwishConfig = z.infer<typeof swishConfigSchema>;
