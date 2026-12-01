import { z } from "zod";

const text = (max: number) => z.string().trim().max(max).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "Control characters are not allowed.");
const date = z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]);
export const searchAssistFiltersSchema = z.object({
  q: text(100).default(""),
  category: text(64).default(""),
  city: text(100).default(""),
  startDate: date.default(""),
  endDate: date.default(""),
}).strict();
export const searchAssistInputSchema = z.object({
  message: z.string().trim().min(1).max(800).refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)),
  context: searchAssistFiltersSchema.optional(),
}).strict();
export const searchAssistResponseSchema = z.object({
  mode: z.enum(["ai", "rules"]),
  message: z.string().max(800),
  filters: searchAssistFiltersSchema,
  missing: z.array(z.enum(["item", "location", "dates"])).max(3),
  notice: z.string().max(300),
}).strict();
export type SearchAssistInput = z.infer<typeof searchAssistInputSchema>;
export type SearchAssistFilters = z.infer<typeof searchAssistFiltersSchema>;
export type SearchAssistResponse = z.infer<typeof searchAssistResponseSchema>;
