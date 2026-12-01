import { z } from "zod";
import { swishTransactionSchema, SWISH_MAX_AMOUNT_ORE } from "./swish.js";
import { bookingPricingSchema } from "./pricing.js";

/** Whole-SEK rental totals must fit PostgreSQL integer öre; no demo-policy price cap. */
export const BOOKING_MAX_TOTAL_SEK = Math.floor(SWISH_MAX_AMOUNT_ORE / 100);

export const publicUserSchema = z.object({ id: z.string().uuid(), name: z.string().min(1).max(80) });
export const demoUserSchema = publicUserSchema.extend({ email: z.string().email() });
export const sessionResponseSchema = z.object({ user: demoUserSchema.nullable() });
export const loginSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254), password: z.string().min(1).max(200) }).strict();
export const calendarDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Use a valid calendar date.");
export const dateRangeSchema = z.object({ startDate: calendarDateSchema, endDate: calendarDateSchema });
export const availabilitySchema = z.object({
  listingId: z.string().uuid(), owner: publicUserSchema,
  availableFrom: calendarDateSchema.nullable().optional(), availableUntil: calendarDateSchema.nullable().optional(),
  blocked: z.array(dateRangeSchema), today: calendarDateSchema, maxDate: calendarDateSchema,
  checkoutAvailable: z.boolean(), checkoutMaxTotalSek: z.number().int().positive(),
  /** Current listing price for an explicit replacement quote, not the old booking snapshot. */
  dailyPriceSek: z.number().int().positive().optional(),
  /** Authenticated renter capability; omitted for public/legacy clients. */
  bankidTestAvailable: z.boolean().optional(),
});
export const bookingCreateSchema = dateRangeSchema.extend({
  listingId: z.string().uuid(), requestId: z.string().uuid(), useBalance: z.boolean().default(false),
  expectedWalletAppliedOre: z.number().int().nonnegative().optional(),
  /** Optional reviewed total; older clients omit it. A mismatch must never charge a new price silently. */
  expectedTotalOre: z.number().int().positive().optional(),
  /** MSS test outcome only; omitted on older clients means success. */
  paymentScenario: z.enum(["success", "error"]).optional(),
  /** Opt-in camera/website demo; provider submission waits for a capability POST. */
  paymentFlow: z.literal("qr").optional(),
  /** Explicit TEST identity gate; absence preserves the existing checkout. */
  paymentIdentity: z.literal("bankid-test").optional(),
  /** New requests default to restoring each funding source; wallet credit requires opt-in. */
  refundPreference: z.enum(["original", "wallet"]).optional(),
  /** Private booking-request note, not a conversation or payment-provider message. */
  note: z.string().trim().max(1000).optional(),
}).strict().refine((value) => value.useBalance ? value.expectedWalletAppliedOre !== undefined : !value.expectedWalletAppliedOre,
  "Confirm the quoted wallet contribution before using balance.").refine((value) => value.paymentFlow !== "qr" || value.paymentScenario === undefined,
  "Choose the QR demo outcome on the phone page, not during booking creation.").refine((value) => !value.paymentIdentity || (value.paymentFlow === "qr" && !value.useBalance),
  "BankID TEST identity requires QR Swish checkout without wallet balance.");
/** Explicitly replace a pending request; historical dates, funding and note stay immutable. */
export const bookingReplacementSchema = z.object({
  request: bookingCreateSchema,
  expectedTotalOre: z.number().int().positive(),
}).strict();
export const bookingSchema = dateRangeSchema.extend({
  id: z.string().uuid(), listingId: z.string().uuid(), listingTitle: z.string(),
  paymentFlow: z.enum(["direct", "qr"]).optional(),
  paymentIdentity: z.literal("bankid-test").optional(),
  paymentChoice: z.enum(["success", "error"]).nullable().optional(),
  replacesBookingId: z.string().uuid().nullable().optional(),
  replacementBookingId: z.string().uuid().nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
  renter: publicUserSchema, owner: publicUserSchema, days: z.number().int().positive(),
  dailyPriceSek: z.number().int().positive(), totalPriceSek: z.number().int().positive(),
  status: z.enum(["pending_payment", "pending_approval", "confirmed", "declined", "payment_failed", "expired", "cancelled"]),
  paymentStatus: z.enum(["not_paid", "pending", "paid", "failed", "unknown", "credited", "refunded"]),
  environment: z.literal("mss").nullable(), payment: swishTransactionSchema.nullable(),
  pricing: bookingPricingSchema.optional(),
  /** Fictional product-policy simulation, not evidence of a regulated custodian. */
  financialPolicyVersion: z.enum(["legacy-v1", "original-source-v1"]).optional(),
  refundPreference: z.enum(["original", "wallet"]).optional(),
  originalRefundOre: z.number().int().nonnegative().optional(),
  refundStatus: z.enum(["not_needed", "simulated"]).optional(),
  ownerEarningsStatus: z.enum(["not_started", "pending", "available"]).optional(),
  totalOre: z.number().int().positive(), walletAppliedOre: z.number().int().nonnegative(),
  swishAmountOre: z.number().int().nonnegative(), walletReturnedOre: z.number().int().nonnegative(),
  fundingSource: z.enum(["swish", "wallet", "mixed"]).nullable(), ownerCredited: z.boolean(),
  approvedAt: z.string().nullable(), holdExpiresAt: z.string().nullable(), createdAt: z.string(),
});
export const bookingsResponseSchema = z.object({ items: z.array(bookingSchema) });
export const notificationSchema = z.object({
  id: z.string().uuid(), bookingId: z.string().uuid(),
  kind: z.enum(["request_received", "request_approved", "request_declined", "request_expired", "booking_confirmed"]),
  title: z.string(), body: z.string(), createdAt: z.string(), readAt: z.string().nullable(),
});
export const notificationsResponseSchema = z.object({ items: z.array(notificationSchema) });
export type Notification = z.infer<typeof notificationSchema>;

export const conversationCreateSchema = z.object({ listingId: z.string().uuid() }).strict();
export const conversationSchema = z.object({
  id: z.string().uuid(), listingId: z.string().uuid(), listingTitle: z.string(),
  otherUser: publicUserSchema, updatedAt: z.string(), lastMessage: z.string(),
  lastMessageSender: publicUserSchema.nullable(), lastMessageAt: z.string().nullable(),
  unreadCount: z.number().int().nonnegative(),
});
export const conversationsResponseSchema = z.object({ items: z.array(conversationSchema) });
export const messageCreateSchema = z.object({ body: z.string().trim().min(1).max(2000), requestId: z.string().uuid() }).strict();
export const messageSchema = z.object({
  id: z.string().uuid(), conversationId: z.string().uuid(), sender: publicUserSchema,
  body: z.string(), createdAt: z.string(), readAt: z.string().nullable(),
});
export const conversationReadSchema = z.object({ lastMessageId: z.string().uuid() }).strict();
export const messagesResponseSchema = z.object({ items: z.array(messageSchema) });

export type PublicUser = z.infer<typeof publicUserSchema>;
export type DemoUser = z.infer<typeof demoUserSchema>;
export type SessionResponse = z.infer<typeof sessionResponseSchema>;
export type Availability = z.infer<typeof availabilitySchema>;
export type BookingCreate = z.infer<typeof bookingCreateSchema>;
export type BookingReplacement = z.infer<typeof bookingReplacementSchema>;
export type Booking = z.infer<typeof bookingSchema>;
export type Conversation = z.infer<typeof conversationSchema>;
export type Message = z.infer<typeof messageSchema>;
