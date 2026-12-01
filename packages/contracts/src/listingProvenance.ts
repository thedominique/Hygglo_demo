import { z } from "zod";

/** Public provenance only; no provider receipt, identity or photo metadata. */
export const listingProvenanceFields = {
  listingSource: z.enum(["mock", "user"]).optional(),
  descriptionOrigin: z.enum(["manual", "ai", "ai_edited", "unknown"]).optional(),
  descriptionEdited: z.boolean().optional(),
};
export const listingProvenanceSummarySchema = z.object({
  mock: z.number().int().nonnegative(),
  user: z.number().int().nonnegative(),
  manual: z.number().int().nonnegative(),
  ai: z.number().int().nonnegative(),
  ai_edited: z.number().int().nonnegative(),
  unknown: z.number().int().nonnegative(),
}).strict();
export type ListingProvenanceSummary = z.infer<typeof listingProvenanceSummarySchema>;
