import { createHash, randomUUID } from "node:crypto";
import { Router, json, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import type pg from "pg";
import { z } from "zod";
import { activeSession, hashToken, sessionToken } from "./auth.ts";
import { editedDescriptionProvenance, provenanceSql, type DescriptionOrigin } from "./listingProvenance.ts";
import { PhotoError, sanitizeListingPhoto } from "./listingCreationPhoto.ts";
import { listingAvailabilityFields, validListingAvailabilityPair, validateListingAvailabilityWindow } from "./listingAvailability.ts";

export const listingEditSchema = z.object({
  title: z.string().trim().min(1).max(160), description: z.string().trim().min(1).max(2000),
  category: z.string().min(1).max(64), city: z.string().trim().min(1).max(100),
  dailyPriceSek: z.number().int().min(1).max(10000),
  expectedRevision: z.number().int().min(1).max(2147483646), requestId: z.string().uuid(),
  photoDataUrls: z.array(z.string().min(1).max(1_400_000)).min(1).max(5).optional(),
  ...listingAvailabilityFields,
}).strict().refine(validListingAvailabilityPair, "Choose both availability dates or all dates.");
class EditError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const fail = (status: number, code: string, message: string): never => { throw new EditError(status, code, message); };
const selectListing = `SELECT l.id,l.title,l.description,c.slug AS category,l.city,l.daily_price_sek AS "dailyPriceSek",l.created_at AS "createdAt",${provenanceSql},
  json_build_object('id',u.id,'name',u.name) AS owner,l.available_from::text AS "availableFrom",l.available_until::text AS "availableUntil",l.edit_revision AS revision,
  EXISTS(SELECT 1 FROM listing_photos p WHERE p.listing_id=l.id) AS "hasPhoto",
  CASE WHEN EXISTS(SELECT 1 FROM listing_photos p WHERE p.listing_id=l.id)
  THEN 1+(SELECT count(*)::int FROM listing_gallery_photos g WHERE g.listing_id=l.id) ELSE 0 END AS "photoCount"
  FROM listings l JOIN categories c ON c.id=l.category_id JOIN demo_users u ON u.id=l.owner_id WHERE l.id=$1 AND l.removed_at IS NULL`;
export type ListingEditOptions = { pool: pg.Pool; corsOrigins?: string[]; logError?: (error: unknown) => void };
/** Mount at /v1 before general JSON parsers. Only exact GET/PUT owner-edit routes are consumed. */
export function createListingEditRouter(opts: ListingEditOptions) {
  const { pool } = opts; const router = Router();
  const wrap = (fn: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
  const expectedUser = (req: Request, userId: string) => {
    const header = req.headers["x-demo-expected-user"];
    if (header === undefined) return;
    const parsed = z.string().uuid().safeParse(header);
    if (!parsed.success) fail(400, "invalid_request", "A valid expected account is required.");
    if (parsed.data!.toLowerCase() !== userId) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
  };
  router.use((req, res, next) => {
    if (!["GET", "PUT", "HEAD"].includes(req.method) || !/^\/listings\/[^/]+\/edit\/?$/.test(req.path)) return next("router");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "PUT" && req.headers.origin && !(opts.corsOrigins ?? []).includes(req.headers.origin)) return fail(403, "origin_forbidden", "Request origin is not allowed.");
    next();
  });
  // Check identity and ownership before accepting or decoding large photo bodies.
  router.use(wrap(async (req, res, next) => {
    const token = sessionToken(req.headers.cookie);
    if (!token) return fail(401, "unauthorized", "Sign in to edit your listing.");
    const session = await pool.query<{ id: string }>(`SELECT u.id FROM demo_sessions s JOIN demo_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.deleted_at IS NULL`, [hashToken(token)]);
    const user = session.rows[0] ?? fail(401, "unauthorized", "Sign in to edit your listing.");
    if (req.method === "PUT") expectedUser(req, user.id);
    const id = req.path.split("/")[2];
    if (!z.string().uuid().safeParse(id).success) return fail(404, "not_found", "Listing not found.");
    const owner = await pool.query<{ owner_id: string }>("SELECT owner_id FROM listings WHERE id=$1 AND removed_at IS NULL", [id]);
    if (!owner.rows[0]) return fail(404, "not_found", "Listing not found.");
    if (owner.rows[0].owner_id !== user.id) return fail(403, "not_owner", "Only the owner can edit this listing.");
    res.locals.userId = user.id; next();
  }));
  router.use(json({ limit: "7mb", strict: true }));
  router.get("/listings/:id/edit", wrap(async (req, res) => {
    const result = await pool.query(`${selectListing} AND l.owner_id=$2`, [req.params.id, res.locals.userId]);
    res.json(result.rows[0] ?? fail(403, "not_owner", "Only the owner can edit this listing."));
  }));
  router.put("/listings/:id/edit", wrap(async (req, res) => {
    const parsed = listingEditSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, "invalid_request", "Check the listing details. Price must be 1–10000 whole SEK per day; choose both availability dates or all dates.");
    const input = parsed.data;
    const photos = [];
    for (const url of input.photoDataUrls ?? []) photos.push(await sanitizeListingPhoto(url));
    const hash = createHash("sha256").update(JSON.stringify({ ...input, requestId: undefined, photoDataUrls: undefined }));
    for (const photo of photos) hash.update(`\u0000photo:${photo.bytes.length}:`).update(photo.bytes);
    const requestHash = hash.digest("hex");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Same first lock as booking creation/approval: listing, then bookings; never wallets.
      const row = (await client.query<{ owner_id: string; edit_revision: number; description: string; listing_source: "mock" | "user"; description_origin: DescriptionOrigin; description_edited: boolean; availableFrom: string | null; availableUntil: string | null }>(`SELECT owner_id,edit_revision,description,listing_source,description_origin,description_edited,available_from::text AS "availableFrom",available_until::text AS "availableUntil" FROM listings WHERE id=$1 AND removed_at IS NULL FOR NO KEY UPDATE`, [req.params.id])).rows[0] ?? fail(404, "not_found", "Listing not found.");
      const currentUser = (await activeSession(client, req.headers.cookie, true)) ?? fail(401, "unauthorized", "Sign in to edit your listing.");
      if (currentUser.id !== res.locals.userId) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
      expectedUser(req, currentUser.id);
      if (row.owner_id !== res.locals.userId) fail(403, "not_owner", "Only the owner can edit this listing.");
      const previous = (await client.query<{ request_hash: string; response: unknown }>("SELECT request_hash,response FROM listing_edit_requests WHERE listing_id=$1 AND request_id=$2", [req.params.id, input.requestId.toLowerCase()])).rows[0];
      if (previous) {
        if (previous.request_hash !== requestHash) fail(409, "request_conflict", "This save request was already used for different details. Reload the listing before editing again.");
        await client.query("COMMIT"); res.json(previous.response); return;
      }
      if (row.edit_revision !== input.expectedRevision) fail(409, "stale_listing", "This listing changed in another session. Reload the latest listing before saving again.");
      const window = input.availableFrom === undefined && input.availableUntil === undefined ? { availableFrom: row.availableFrom, availableUntil: row.availableUntil }
        : { availableFrom: input.availableFrom ?? null, availableUntil: input.availableUntil ?? null };
      const changedWindow = window.availableFrom !== row.availableFrom || window.availableUntil !== row.availableUntil;
      if (changedWindow && !validateListingAvailabilityWindow(window)) fail(400, "invalid_availability", "Choose both availability dates from today through the next 365 days, or all dates.");
      if (changedWindow && window.availableFrom) {
        const conflicts = await client.query(`SELECT id FROM demo_bookings WHERE listing_id=$1
          AND (status IN ('pending_approval','confirmed') OR (status='pending_payment' AND (hold_expires_at>clock_timestamp() OR payment_started_at IS NOT NULL)))
          AND (start_date<$2::date OR end_date>$3::date) ORDER BY id FOR UPDATE`, [req.params.id, window.availableFrom, window.availableUntil]);
        if (conflicts.rowCount) fail(409, "booked_dates", "These dates would exclude an active rental request or confirmed booking. Keep those booked dates available.");
      }
      const category = (await client.query<{ id: number }>("SELECT id FROM categories WHERE slug=$1", [input.category])).rows[0] ?? fail(400, "invalid_category", "Choose an existing category.");
      const provenance = editedDescriptionProvenance(row, input.description);
      await client.query(`UPDATE listings SET title=$2,description=$3,category_id=$4,city=$5,daily_price_sek=$6,available_from=$7,available_until=$8,description_origin=$9,description_edited=$10,edit_revision=edit_revision+1 WHERE id=$1`, [req.params.id, input.title, input.description, category.id, input.city, input.dailyPriceSek, window.availableFrom, window.availableUntil, provenance.origin, provenance.edited]);
      if (photos.length) {
        const first = photos[0]!;
        // Do not replace creation idempotency metadata; creation retries still identify the original listing.
        await client.query(`INSERT INTO listing_photos(listing_id,user_id,request_id,request_hash,mime_type,photo) VALUES($1,$2,$3,$4,$5,$6)
          ON CONFLICT(listing_id) DO UPDATE SET mime_type=EXCLUDED.mime_type,photo=EXCLUDED.photo`, [req.params.id, res.locals.userId, randomUUID(), requestHash, first.mime, first.bytes]);
        await client.query("DELETE FROM listing_gallery_photos WHERE listing_id=$1", [req.params.id]);
        for (let index = 1; index < photos.length; index++) {
          const photo = photos[index]!;
          await client.query("INSERT INTO listing_gallery_photos(listing_id,photo_index,mime_type,photo) VALUES($1,$2,$3,$4)", [req.params.id, index, photo.mime, photo.bytes]);
        }
      }
      const listing = (await client.query(selectListing, [req.params.id])).rows[0];
      await client.query("INSERT INTO listing_edit_requests(listing_id,request_id,request_hash,response) VALUES($1,$2,$3,$4::jsonb)", [req.params.id, input.requestId.toLowerCase(), requestHash, JSON.stringify(listing)]);
      await client.query("COMMIT"); res.json(listing);
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }));
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    if (error instanceof EditError) { res.status(error.status).json({ error: { code: error.code, message: error.message } }); return; }
    if (error instanceof PhotoError) { res.status(400).json({ error: { code: "invalid_photo", message: error.message } }); return; }
    const type = (error as { type?: string } | null)?.type;
    if (type === "entity.too.large" || type === "entity.parse.failed") { res.status(type === "entity.too.large" ? 413 : 400).json({ error: { code: "invalid_request", message: "The photo request is too large or malformed." } }); return; }
    opts.logError?.(error); res.status(500).json({ error: { code: "internal_error", message: "Save could not be confirmed. Retry the same request safely." } });
  };
  router.use(errors); return router;
}
