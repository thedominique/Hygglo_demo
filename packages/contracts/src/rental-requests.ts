import { z } from "zod";
import { calendarDateSchema, publicUserSchema } from "./marketplace.js";

export const rentalRequestCreateSchema = z.object({
  title: z.string().trim().min(5).max(160), description: z.string().trim().min(10).max(2000),
  city: z.string().trim().min(2).max(100), category: z.string().trim().min(1).max(64).optional(),
  startDate: calendarDateSchema, endDate: calendarDateSchema, requestId: z.string().uuid(),
  /** Client-reported search interface, not proof of a paid model call. Omitted for legacy/direct posts. */
  searchSource: z.enum(["traditional", "ai-search"]).optional(),
}).strict();
export const rentalRequestSchema = rentalRequestCreateSchema.omit({ requestId: true }).extend({
  id: z.string().uuid(), owner: publicUserSchema, createdAt: z.string(),
});
export const rentalRequestsResponseSchema = z.object({ items: z.array(rentalRequestSchema) });
export const rentalReplyCreateSchema = z.object({
  body: z.string().trim().min(1).max(2000), requestId: z.string().uuid(),
  threadId: z.string().uuid().optional(), listingId: z.string().uuid().optional(),
}).strict();
export const rentalReplySchema = z.object({
  id: z.string().uuid(), threadId: z.string().uuid(), sender: publicUserSchema,
  body: z.string(), listingId: z.string().uuid().nullable(), createdAt: z.string(),
});
export const rentalThreadSchema = z.object({
  id: z.string().uuid(), otherUser: publicUserSchema, unread: z.number().int().nonnegative(),
  updatedAt: z.string(), lastMessage: z.string(),
});
export const rentalRepliesResponseSchema = z.object({ threads: z.array(rentalThreadSchema), items: z.array(rentalReplySchema) });
export const rentalInboxSchema = z.object({ items: z.array(z.object({
  request: rentalRequestSchema, role: z.enum(["requester", "responder"]), unread: z.number().int().nonnegative(),
})) });
export const rentalRegisterSchema = z.object({
  name: z.string().trim().min(2).max(80), email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(10).max(200),
}).strict();
export type RentalRequest = z.infer<typeof rentalRequestSchema>;
export type RentalRequestCreate = z.infer<typeof rentalRequestCreateSchema>;
export type RentalReply = z.infer<typeof rentalReplySchema>;
export type RentalThread = z.infer<typeof rentalThreadSchema>;
export type RentalInbox = z.infer<typeof rentalInboxSchema>;
