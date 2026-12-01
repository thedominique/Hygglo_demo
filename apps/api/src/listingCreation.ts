import { createHash, randomUUID } from "node:crypto";
import { Router, json, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import type pg from "pg";
import { z } from "zod";
import type { Listing } from "@demo/contracts";
import { listingAvailabilityFields, validListingAvailabilityPair, validateListingAvailabilityWindow } from "./listingAvailability.ts";
import { activeSession, hashToken, sessionToken } from "./auth.ts";
import { PhotoError, sanitizeListingPhoto } from "./listingCreationPhoto.ts";
import { type SuggestionCategory } from "./listingCreationSuggestions.ts";
import { budgetedListingSuggestion } from "./listingAiBudget.ts";
import { listingSuggestionHash, provenanceSql, publishedDescriptionProvenance } from "./listingProvenance.ts";

const photoFields = z.object({
  title: z.string().trim().min(1).max(160),
  photoDataUrl: z.string().min(1).max(1_400_000).optional(),
  photoDataUrls: z.array(z.string().min(1).max(1_400_000)).min(1).max(5).optional(),
}).strict();
const exactlyOnePhotoField = (input: { photoDataUrl?: string; photoDataUrls?: string[] }) => (input.photoDataUrl !== undefined) !== (input.photoDataUrls !== undefined);
const titlePhoto = photoFields.refine(exactlyOnePhotoField, "Provide either one photoDataUrl or 1–5 photoDataUrls.");
export const listingPublishSchema = photoFields.extend({
  ...listingAvailabilityFields,
  suggestionReceipt: z.string().uuid().optional(),
  description: z.string().trim().min(1).max(2000), category: z.string().min(1).max(64),
  city: z.string().trim().min(1).max(100), dailyPriceSek: z.number().int().min(1).max(10000), requestId: z.string().uuid(),
}).strict().refine(exactlyOnePhotoField, "Provide either one photoDataUrl or 1–5 photoDataUrls.")
  .refine(validListingAvailabilityPair, "Provide both availability dates in order, or leave both unset.");
const photoUrls = (input: { photoDataUrl?: string; photoDataUrls?: string[] }) => input.photoDataUrls ?? [input.photoDataUrl!];
async function sanitizePhotos(input: { photoDataUrl?: string; photoDataUrls?: string[] }) {
  // Decode sequentially to bound peak decoder memory to one 16MP source image.
  const photos = [];
  for (const url of photoUrls(input)) photos.push(await sanitizeListingPhoto(url));
  return photos;
}
class CreationError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const fail = (status: number, code: string, message: string): never => { throw new CreationError(status, code, message); };
const parse = <T>(schema: z.ZodType<T>, value: unknown) => {
  const result = schema.safeParse(value);
  return result.success ? result.data : fail(400, "invalid_request", "Check the title, photo and listing details. Price must be 1–10000 whole SEK per day.");
};
export type ListingCreationOptions = { pool: pg.Pool; corsOrigins?: string[]; aiApiKey?: string; aiFetch?: typeof fetch; logError?: (error: unknown) => void };
const selectListing = `SELECT l.id,l.title,l.description,c.slug AS category,l.city,l.daily_price_sek AS "dailyPriceSek",true AS "hasPhoto",
  l.available_from::text AS "availableFrom",l.available_until::text AS "availableUntil",${provenanceSql},
  to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
  1+(SELECT count(*)::int FROM listing_gallery_photos g WHERE g.listing_id=l.id) AS "photoCount"
  FROM listings l JOIN categories c ON c.id=l.category_id JOIN listing_photos p ON p.listing_id=l.id`;
/** Mount at /v1, before any general JSON parser. Only these exact routes are consumed. */
export function createListingCreationRouter(opts: ListingCreationOptions) {
  const { pool } = opts;
  const router = Router();
  const wrap = (fn: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
  const expectedUser = (req: Request, userId: string) => {
    const header = req.headers["x-demo-expected-user"];
    if (header === undefined) return;
    const parsed = z.string().uuid().safeParse(header);
    if (!parsed.success) fail(400, "invalid_request", "A valid expected account is required.");
    if (parsed.data!.toLowerCase() !== userId) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
  };
  router.use((req, res, next) => {
    const ownPost = req.method === "POST" && /^\/listings(?:\/suggestions)?\/?$/.test(req.path);
    const ownPhoto = ["GET", "HEAD"].includes(req.method) && /^\/listings\/[^/]+\/(?:photo|photos\/[^/]+)\/?$/.test(req.path);
    if (!ownPost && !ownPhoto) return next("router");
    res.setHeader("Cache-Control", "no-store");
    if (ownPost && req.headers.origin && !(opts.corsOrigins ?? []).includes(req.headers.origin)) return next(new CreationError(403, "origin_forbidden", "Request origin is not allowed."));
    next();
  });
  // Authenticate before accepting large photo bodies. Owner is always derived from the session.
  router.use(wrap(async (req, res, next) => {
    if (req.method !== "POST") return next();
    const token = sessionToken(req.headers.cookie);
    if (!token) return fail(401, "unauthorized", "Sign in to create a listing.");
    const result = await pool.query<{ id: string }>(`SELECT u.id FROM demo_sessions s JOIN demo_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.deleted_at IS NULL`, [hashToken(token)]);
    const user = result.rows[0] ?? fail(401, "unauthorized", "Sign in to create a listing.");
    expectedUser(req, user.id);
    res.locals.userId = user.id; next();
  }));
  router.use(json({ limit: "7mb", strict: true }));
  const categories = async (db: Pick<pg.PoolClient, "query"> = pool) => (await db.query<SuggestionCategory>("SELECT slug,name FROM categories ORDER BY id")).rows;
  const limits = new Map<string, { count: number; until: number }>();
  let global = { count: 0, until: 0 };
  router.post("/listings/suggestions", wrap(async (req, res) => {
    const now = Date.now();
    for (const [id, entry] of limits) if (entry.until <= now) limits.delete(id);
    if (global.until <= now) global = { count: 0, until: now + 60_000 };
    const key = String(res.locals.userId);
    const entry = limits.get(key) ?? { count: 0, until: now + 60_000 }; limits.set(key, entry);
    if (++entry.count > 10 || ++global.count > 30) { res.setHeader("Retry-After", "60"); fail(429, "rate_limited", "Too many suggestions. Try again in a minute."); }
    const input = parse(titlePhoto, req.body);
    const photos = await sanitizePhotos(input);
    // Suggestions inspect only the first sanitized photo; no other photo is sent to AI.
    res.json(await budgetedListingSuggestion(pool, key, input.title, photos[0]!.bytes, await categories(), { apiKey: opts.aiApiKey ?? process.env.LISTING_AI_API_KEY, fetch: opts.aiFetch }));
  }));
  router.post("/listings", wrap(async (req, res) => {
    const input = parse(listingPublishSchema, req.body);
    const photos = await sanitizePhotos(input);
    const photo = photos[0]!;
    const userId = String(res.locals.userId);
    const requestId = input.requestId.toLowerCase();
    // Preserve existing single-photo hashes so pre-gallery requests remain safely replayable.
    const hash = createHash("sha256").update(JSON.stringify({ title: input.title, description: input.description, category: input.category, city: input.city, dailyPriceSek: input.dailyPriceSek })).update(photo.bytes);
    for (const extra of photos.slice(1)) hash.update(`\u0000photo:${extra.bytes.length}:`).update(extra.bytes);
    // Only restricted windows extend the hash; omitted/null preserve all legacy hashes.
    if (input.availableFrom != null) hash.update(`\u0000availability:${input.availableFrom}:${input.availableUntil}`);
    const requestHash = hash.digest("hex");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM demo_users WHERE id=$1 FOR NO KEY UPDATE", [userId]);
      const currentUser = (await activeSession(client, req.headers.cookie)) ?? fail(401, "unauthorized", "Sign in to create a listing.");
      if (currentUser.id !== userId) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
      expectedUser(req, currentUser.id);
      const previous = await client.query<{ listing_id: string; request_hash: string }>("SELECT listing_id,request_hash FROM listing_photos WHERE user_id=$1 AND request_id=$2", [userId, requestId]);
      let id: string;
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== requestHash) fail(409, "request_conflict", "This publish request was already used for different details. Check your published listing.");
        id = previous.rows[0].listing_id;
      } else {
        if (!validateListingAvailabilityWindow(input)) fail(400, "invalid_dates", "Choose both availability dates from today through the next 365 days, with the end on or after the start.");
        const count = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM listing_photos WHERE user_id=$1", [userId]);
        if (count.rows[0]!.count >= 20) fail(409, "listing_limit", "This shared demo account has reached its limit of 20 created listings.");
        const category = await client.query<{ id: number }>("SELECT id FROM categories WHERE slug=$1", [input.category]);
        const categoryId = category.rows[0]?.id ?? fail(400, "invalid_category", "Choose an existing category.");
        id = randomUUID();
        const provenance = await publishedDescriptionProvenance(client, userId, input.suggestionReceipt, input.suggestionReceipt ? listingSuggestionHash(input.title, photo.bytes, await categories(client)) : "", input.description);
        await client.query("INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id,available_from,available_until,listing_source,description_origin,description_edited) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'user',$10,$11)", [id, input.title, input.description, categoryId, input.city, input.dailyPriceSek, userId, input.availableFrom ?? null, input.availableUntil ?? null, provenance.origin, provenance.edited]);
        await client.query("INSERT INTO listing_photos(listing_id,user_id,request_id,request_hash,mime_type,photo) VALUES($1,$2,$3,$4,$5,$6)", [id, userId, requestId, requestHash, photo.mime, photo.bytes]);
        for (let index = 1; index < photos.length; index++) {
          const extra = photos[index]!;
          await client.query("INSERT INTO listing_gallery_photos(listing_id,photo_index,mime_type,photo) VALUES($1,$2,$3,$4)", [id, index, extra.mime, extra.bytes]);
        }
      }
      const listing = await client.query<Listing>(`${selectListing} WHERE l.id=$1 AND l.removed_at IS NULL`, [id]);
      if (!listing.rows[0]) fail(404, "not_found", "Listing not found.");
      await client.query("COMMIT"); res.json(listing.rows[0]);
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }));
  router.get(["/listings/:id/photo", "/listings/:id/photos/:index"], wrap(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const index = req.params.index ?? "0";
    if (!id.success || !/^[0-4]$/.test(String(index))) return fail(404, "not_found", "Photo not found.");
    const result = await pool.query<{ photo: Buffer; mime_type: string }>(index === "0"
      ? "SELECT photo,mime_type FROM listing_photos WHERE listing_id=$1 AND EXISTS(SELECT 1 FROM listings WHERE id=$1 AND removed_at IS NULL)"
      : "SELECT photo,mime_type FROM listing_gallery_photos WHERE listing_id=$1 AND photo_index=$2 AND EXISTS(SELECT 1 FROM listings WHERE id=$1 AND removed_at IS NULL)", index === "0" ? [id.data] : [id.data, Number(index)]);
    const photo = result.rows[0] ?? fail(404, "not_found", "Photo not found.");
    res.setHeader("Content-Type", photo.mime_type); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Disposition", "inline"); res.send(photo.photo);
  }));
  const errors: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
    if (err instanceof CreationError) { res.status(err.status).json({ error: { code: err.code, message: err.message } }); return; }
    if (err instanceof PhotoError) { res.status(400).json({ error: { code: "invalid_photo", message: err.message } }); return; }
    const type = (err as { type?: string } | null)?.type;
    if (type === "entity.too.large" || type === "entity.parse.failed") { res.status(type === "entity.too.large" ? 413 : 400).json({ error: { code: "invalid_request", message: "The photo request is too large or malformed." } }); return; }
    opts.logError?.(err); res.status(500).json({ error: { code: "internal_error", message: "Could not complete this listing request." } });
  };
  router.use(errors); return router;
}
