import { z } from "zod";

/** Capability travels only in a website URL fragment and JSON POST bodies, never paths/queries. */
export const bookingPaymentTokenSchema = z.string().regex(/^[a-f0-9]{64}$/);
const tokenInput = z.object({ token: bookingPaymentTokenSchema }).strict();
const nonceInput = z.object({ returnNonce: bookingPaymentTokenSchema }).strict();
export const bookingPaymentChallengeInspectSchema = z.union([tokenInput, nonceInput]);
export const bookingPaymentChallengeResolveSchema = z.union([
  tokenInput.extend({ scenario: z.enum(["success", "error"]) }).strict(),
  nonceInput.extend({ scenario: z.enum(["success", "error"]) }).strict(),
]);
export const bookingPaymentBankidStartSchema = tokenInput;
export const bookingPaymentBankidCollectSchema = bookingPaymentChallengeInspectSchema;
export const bookingPaymentBankidCancelSchema = bookingPaymentChallengeInspectSchema;
export const bookingPaymentIdentitySchema = z.object({
  mode: z.literal("bankid-test"),
  status: z.enum(["required", "starting", "pending", "verified", "failed", "cancelled", "expired", "unknown"]),
  hint: z.enum(["open_app", "confirm_in_app", "retry_status", "identity_mismatch", "device_mismatch"]).nullable(),
  expiresAt: z.iso.datetime().nullable(),
}).strict();
/** Anonymous, deliberately excludes booking/account/listing identifiers and private request data. */
export const bookingPaymentChallengeSchema = z.object({
  amountOre: z.number().int().positive(),
  expiresAt: z.iso.datetime(),
  status: z.enum(["waiting", "processing", "paid", "failed", "unknown", "expired", "cancelled"]),
  scenario: z.enum(["success", "error"]).nullable(),
  identity: bookingPaymentIdentitySchema.optional(),
}).strict();
export const bookingPaymentChallengeMintSchema = bookingPaymentChallengeSchema.extend({ token: bookingPaymentTokenSchema });
export const bookingPaymentBankidStartResponseSchema = bookingPaymentChallengeSchema.extend({
  autoStartUrl: z.string().regex(/^https:\/\/app\.bankid\.com\/\?autostarttoken=[A-Za-z0-9-]{1,128}$/).nullable(),
}).strict();
export type BookingPaymentIdentity = z.infer<typeof bookingPaymentIdentitySchema>;
export type BookingPaymentBankidStartResponse = z.infer<typeof bookingPaymentBankidStartResponseSchema>;
export type BookingPaymentChallenge = z.infer<typeof bookingPaymentChallengeSchema>;
export type BookingPaymentChallengeMint = z.infer<typeof bookingPaymentChallengeMintSchema>;
export type BookingPaymentChallengeResolve = z.infer<typeof bookingPaymentChallengeResolveSchema>;
