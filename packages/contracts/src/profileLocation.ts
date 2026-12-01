import { z } from "zod";

/** Coordinate centres are approximate; actual catalogue cities can extend these choices. */
export const PROFILE_CITY_CENTRES = ["Stockholm", "Göteborg", "Karlstad", "Malmö", "Uppsala", "Östersund"] as const;
/** Coarse city names only, never street addresses, postcodes or GPS strings.
 * The API additionally checks choices against its current active catalogue. */
export const profileCitySchema = z.string().regex(/^[^\u0000-\u001f\u007f]*$/u).trim().min(1).max(80).regex(/^[\p{L}\p{M}]+(?:[ '\u2019-][\p{L}\p{M}]+)*$/u);
export const profileLocationUpdateSchema = z.object({
  manualCity: profileCitySchema.nullable().optional(),
  deviceCity: profileCitySchema.nullable().optional(),
}).strict().refine(value => value.manualCity !== undefined || value.deviceCity !== undefined, {
  message: "Choose or clear a city.",
});
export const profileLocationSchema = z.object({
  manualCity: profileCitySchema.nullable(),
  deviceCity: profileCitySchema.nullable(),
  city: profileCitySchema.nullable(),
  source: z.enum(["manual", "device", "listings", "rentals", "none"]),
  confidence: z.enum(["explicit", "high", "medium", "low", "none"]),
  evidenceCount: z.number().int().nonnegative(),
  mismatch: z.boolean(),
  // Current supported choices, including this account's saved values.
  cities: z.array(profileCitySchema).max(10000),
}).strict();
export type ProfileCity = z.infer<typeof profileCitySchema>;
export type ProfileLocationUpdate = z.infer<typeof profileLocationUpdateSchema>;
export type ProfileLocation = z.infer<typeof profileLocationSchema>;
