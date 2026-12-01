import { z } from "zod";
import { calendarDateSchema } from "./marketplace.js";
import { listingProvenanceFields } from "./listingProvenance.js";
export * from "./listingProvenance.js";
export * from "./swish.js";
export * from "./marketplace.js";
export * from "./bookingPaymentChallenge.js";
export * from "./rental-requests.js";
export * from "./wallet.js";
export * from "./pricing.js";
export * from "./search-assistant.js";
export * from "./demand.js";
export * from "./profileLocation.js";
export * from "./testRuns.js";

export const categorySchema = z.object({
  slug: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
});

export const listingSchema = z.object({
  ...listingProvenanceFields,
  id: z.string().uuid(),
  title: z.string().min(1).max(160),
  description: z.string().min(1).max(2000),
  category: z.string().min(1).max(64),
  city: z.string().min(1).max(100),
  dailyPriceSek: z.number().int().positive(),
  // Real persisted creation time; optional for compatibility with older APIs.
  createdAt: z.iso.datetime().optional(),
  // Rental history, not a quality or safety guarantee. New items are neutral at 50.
  rentalHistory: z.object({
    completedRentals: z.number().int().nonnegative(),
    trustScore: z.number().finite().min(50).max(100),
  }).optional(),
  // Inclusive owner window; absent/null on both fields means all dates.
  availableFrom: calendarDateSchema.nullable().optional(),
  availableUntil: calendarDateSchema.nullable().optional(),
  revision: z.number().int().positive().optional(),
  hasPhoto: z.boolean().optional(),
  photoCount: z.number().int().min(0).max(5).optional(),
  // Public display identity only (never an email). Optional for older APIs.
  owner: z.object({ id: z.string().uuid(), name: z.string().min(1).max(100) }).optional(),
});

export const favoritesResponseSchema = z.object({ items: z.array(listingSchema) });

// Private ranking hints only: no neighbouring accounts, histories or contributor counts.
export const recommendationsResponseSchema = z.object({
  items: z.array(z.object({
    listingId: z.string().uuid(),
    score: z.number().finite().min(0).max(1),
  }).strict()).max(500),
  source: z.enum(["collaborative", "none"]),
}).strict().refine((value) =>
  (value.source === "none" ? value.items.length === 0 : value.items.length > 0)
    && new Set(value.items.map((item) => item.listingId)).size === value.items.length,
  { message: "Recommendation source and unique candidates must agree." },
);
export type RecommendationsResponse = z.infer<typeof recommendationsResponseSchema>;

// Private, client-assisted visibility metrics. Attribution is descriptive, not causal proof.
export const recommendationImpressionsRequestSchema = z.object({
  rankingSource: z.enum(["none", "history", "collaborative", "hybrid"]),
  listingIds: z.array(z.string().uuid()).min(1).max(24),
}).strict().refine(value => new Set(value.listingIds).size === value.listingIds.length, {
  message: "Listing IDs must be unique.",
});
export const recommendationImpressionsResponseSchema = z.object({
  recorded: z.number().int().nonnegative(), ignored: z.number().int().nonnegative(),
}).strict();
export const recommendationStatsSchema = z.object({
  algorithmVersion: z.string().min(1).max(80),
  attributionWindowDays: z.literal(7),
  shownListings: z.number().int().nonnegative(),
  impressions: z.number().int().nonnegative(),
  attributedRentals: z.number().int().nonnegative(),
  attributedListings: z.number().int().nonnegative(),
  completedRentals: z.number().int().nonnegative(),
  conversionRate: z.number().finite().min(0).max(1).nullable(),
  label: z.literal("descriptive"),
}).strict();
export type RecommendationImpressionsRequest = z.infer<typeof recommendationImpressionsRequestSchema>;
export type RecommendationImpressionsResponse = z.infer<typeof recommendationImpressionsResponseSchema>;
export type RecommendationStats = z.infer<typeof recommendationStatsSchema>;

export const listingsResponseSchema = z.object({
  items: z.array(listingSchema),
  total: z.number().int().nonnegative(),
});

export const categoriesResponseSchema = z.object({ items: z.array(categorySchema) });

// Bounded catalogue pages. Optional identity comes from the session cookie, never a query user ID.
export const catalogueSortSchema = z.enum(["recommended", "price-asc", "price-desc", "availability", "nearest", "created-desc", "created-asc"]);
export const catalogueCitySchema = z.enum(["Stockholm", "Göteborg", "Karlstad", "Malmö", "Uppsala", "Östersund"]);
const pageNumber = (min: number, max: number, fallback: number) => z.union([
  z.number(), z.string().regex(/^\d{1,6}$/).transform(Number),
]).pipe(z.number().int().min(min).max(max)).default(fallback);
export const catalogueQuerySchema = z.object({
  q: z.string().trim().max(100).default(""),
  category: z.string().trim().max(64).default(""),
  city: z.string().trim().max(100).default(""),
  occasion: z.enum(["", "ski-trip", "hiking-trip", "garden-barbecue", "birthday-party", "party"]).default(""),
  startDate: calendarDateSchema.or(z.literal("")).default(""),
  endDate: calendarDateSchema.or(z.literal("")).default(""),
  sort: catalogueSortSchema.default("recommended"),
  nearCity: catalogueCitySchema.or(z.literal("")).default(""),
  offset: pageNumber(0, 100000, 0),
  limit: pageNumber(1, 24, 12),
}).strict().refine((value) => (!value.startDate && !value.endDate) ||
  (Boolean(value.startDate && value.endDate) && value.endDate >= value.startDate &&
    (Date.parse(value.endDate) - Date.parse(value.startDate)) / 86400000 < 30),
  { message: "Choose a complete date range of at most 30 days." });
export const catalogueResponseSchema = z.object({
  items: z.array(listingSchema).max(24),
  total: z.number().int().nonnegative(),
  nextOffset: z.number().int().positive().nullable(),
  cities: z.array(z.string().min(1).max(100)).max(100),
  nextAvailable: z.record(z.string().uuid(), calendarDateSchema.nullable()),
  ranking: z.object({
    source: z.enum(["none", "history", "collaborative", "hybrid"]),
    completedRentals: z.number().int().nonnegative(),
  }).strict(),
}).strict().refine((value) => {
  const ids = new Set(value.items.map((item) => item.id));
  return ids.size === value.items.length && value.total >= value.items.length &&
    (value.nextOffset === null || (value.items.length > 0 && value.nextOffset < value.total)) &&
    Object.keys(value.nextAvailable).every((id) => ids.has(id));
}, { message: "Catalogue metadata must match a unique bounded result page." });
export type CatalogueQuery = z.infer<typeof catalogueQuerySchema>;
export type CatalogueResponse = z.infer<typeof catalogueResponseSchema>;

export const listingQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(64).optional(),
});

export const errorResponseSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

export type Category = z.infer<typeof categorySchema>;
export type Listing = z.infer<typeof listingSchema>;
export type ListingQuery = z.infer<typeof listingQuerySchema>;
export type ListingsResponse = z.infer<typeof listingsResponseSchema>;
export type CategoriesResponse = z.infer<typeof categoriesResponseSchema>;
