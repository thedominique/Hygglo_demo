import { z } from "zod";
import { catalogueQuerySchema } from "./index.js";

export const demandCitySchema = z.string().trim().min(1).max(80).regex(/^[\p{L}\p{M}][\p{L}\p{M} '\u2019-]*$/u);
export const demandSearchSourceSchema = z.enum(["ai-search", "traditional"]);
export const demandSignalRequestSchema = z.object({ query: z.lazy(() => catalogueQuerySchema), source: demandSearchSourceSchema.default("traditional") }).strict();
export const demandSignalResponseSchema = z.object({
  recorded: z.boolean(),
  reason: z.enum(["recorded", "duplicate", "nonempty", "unsupported_location", "unclassified", "date_unavailable", "filter_mismatch"]),
}).strict();
const page = (fallback: number, min: number, max: number) => z.union([z.number(), z.string().regex(/^\d{1,6}$/).transform(Number)]).pipe(z.number().int().min(min).max(max)).default(fallback);
export const demandQuerySchema = z.object({ city: demandCitySchema.optional(), offset: page(0, 0, 100000), limit: page(24, 1, 24) }).strict();
export const demandGroupSchema = z.object({
  intentId: z.string().min(1).max(64), label: z.string().min(1).max(80), category: z.string().max(64),
  city: demandCitySchema, distinctAccounts: z.number().int().nonnegative(),
  searchAccounts: z.number().int().nonnegative(), wantedAccounts: z.number().int().nonnegative(),
  lastSeenAt: z.iso.datetime(), score: z.number().finite().nonnegative(), promotable: z.boolean(),
  explanation: z.string().max(300),
}).strict();
export const demandResponseSchema = z.object({
  items: z.array(demandGroupSchema).max(24), suggestions: z.array(demandGroupSchema).max(3),
  total: z.number().int().nonnegative(), nextOffset: z.number().int().nonnegative().nullable(),
  scope: z.enum(["city", "global"]), city: demandCitySchema.nullable(),
  diagnostics: z.object({ searches: z.array(z.object({ source: demandSearchSourceSchema, outcome: z.enum(["missing", "matches", "date_unavailable", "filter_mismatch", "unclassified"]), count: z.number().int().nonnegative() }).strict()).max(10) }).strict(),
  methodology: z.object({
    version: z.literal("rules-v1"), windowDays: z.literal(30), minimumDistinctAccounts: z.literal(3),
    signedInOnly: z.literal(true), sharedDemoAccounts: z.literal(true),
    description: z.string().max(1000),
  }).strict(),
}).strict();
export type DemandSignalRequest = z.infer<typeof demandSignalRequestSchema>;
export type DemandSignalResponse = z.infer<typeof demandSignalResponseSchema>;
export type DemandQuery = z.infer<typeof demandQuerySchema>;
export type DemandGroup = z.infer<typeof demandGroupSchema>;
export type DemandResponse = z.infer<typeof demandResponseSchema>;
