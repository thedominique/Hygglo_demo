import { createHash } from "node:crypto";
import { Router, type RequestHandler } from "express";
import type pg from "pg";
import { hashToken, sessionToken } from "./auth.ts";
import { suggestionSchema, VISION_MODEL, VISION_PROMPT_VERSION, type SuggestionCategory } from "./listingCreationSuggestions.ts";

export type DescriptionOrigin = "manual" | "ai" | "ai_edited" | "unknown";
export const provenanceSql = `l.listing_source AS "listingSource",l.description_origin AS "descriptionOrigin",l.description_edited AS "descriptionEdited"`;
export const normalizeDescription = (text: string) => text.normalize("NFC").trim().replace(/\s+/gu, " ");
export function listingSuggestionHash(title: string, photo: Buffer, categories: SuggestionCategory[]): string {
  return createHash("sha256").update(JSON.stringify({ title, categories, model: VISION_MODEL, prompt: VISION_PROMPT_VERSION })).update(photo).digest("hex");
}
/** Receipts are random server-issued UUIDs, not client assertions of AI use. */
export async function publishedDescriptionProvenance(client: Pick<pg.PoolClient, "query">, userId: string, receipt: string | undefined, inputHash: string, description: string): Promise<{ origin: DescriptionOrigin; edited: boolean }> {
  if (!receipt) return { origin: "manual", edited: false };
  const result = await client.query<{ suggestion: unknown }>(`SELECT suggestion FROM listing_ai_attempts
    WHERE suggestion_receipt=$1::uuid AND user_id=$2 AND input_hash=$3 AND reserved_at>now()-interval '24 hours'`, [receipt, userId, inputHash]);
  const draft = suggestionSchema.safeParse(result.rows[0]?.suggestion);
  // Missing, forged, expired or another user's receipt must never confer AI lineage.
  if (!draft.success) return { origin: "unknown", edited: false };
  const edited = normalizeDescription(draft.data.description) !== normalizeDescription(description);
  return { origin: edited ? "ai_edited" : "ai", edited };
}
export function editedDescriptionProvenance(previous: { description: string; listing_source: "mock" | "user"; description_origin: DescriptionOrigin; description_edited: boolean }, description: string): { origin: DescriptionOrigin; edited: boolean } {
  const changed = normalizeDescription(previous.description) !== normalizeDescription(description);
  const origin = !changed ? previous.description_origin : (previous.description_origin === "ai" || previous.description_origin === "ai_edited") ? "ai_edited"
    : previous.listing_source === "mock" ? "manual" : previous.description_origin;
  return { origin, edited: previous.description_edited || changed };
}
/** Private demo diagnostics: aggregate active catalogue counts, never raw drafts/receipts. */
export function createListingProvenanceRouter({ pool }: { pool: pg.Pool }) {
  const router = Router();
  const wrap = (fn: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
  router.get("/listing-provenance-summary", wrap(async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.vary("Cookie");
    res.vary("X-Demo-Expected-User-Id");
    const token = sessionToken(req.headers.cookie);
    if (!token) { res.status(401).json({ error: { code: "unauthorized", message: "Sign in to view demo provenance counts." } }); return; }
    try {
      const session = await pool.query(`SELECT s.user_id FROM demo_sessions s JOIN demo_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND u.deleted_at IS NULL`, [hashToken(token)]);
      if (!session.rows[0]) { res.status(401).json({ error: { code: "unauthorized", message: "Sign in to view demo provenance counts." } }); return; }
      if (req.get("x-demo-expected-user-id") !== session.rows[0].user_id) { res.status(409).json({ error: { code: "identity_changed", message: "Account changed. Refresh before reading demo provenance counts." } }); return; }
      const result = await pool.query(`SELECT count(*) FILTER(WHERE l.listing_source='mock')::int AS mock,
        count(*) FILTER(WHERE l.listing_source='user')::int AS "user",
        count(*) FILTER(WHERE l.description_origin='manual')::int AS manual,
        count(*) FILTER(WHERE l.description_origin='ai')::int AS ai,
        count(*) FILTER(WHERE l.description_origin='ai_edited')::int AS ai_edited,
        count(*) FILTER(WHERE l.description_origin='unknown')::int AS unknown
        FROM listings l LEFT JOIN demo_users u ON u.id=l.owner_id WHERE l.removed_at IS NULL AND (u.id IS NULL OR u.deleted_at IS NULL)`);
      res.json(result.rows[0]);
    } catch { res.status(503).json({ error: { code: "provenance_unavailable", message: "Demo provenance counts are temporarily unavailable." } }); }
  }));
  return router;
}
