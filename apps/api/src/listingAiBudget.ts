import { listingSuggestionHash } from "./listingProvenance.ts";
import type pg from "pg";
import sharp from "sharp";
import { suggestListing, suggestionSchema, titleSuggestion, type ListingSuggestion, type SuggestionCategory, type VisionOptions } from "./listingCreationSuggestions.ts";

export type ListingAiLimits = { total: number; daily: number; userDaily: number };
/** Invalid explicit configuration disables paid suggestions, rather than widening a cap. */
export function listingAiLimits(env: NodeJS.ProcessEnv = process.env): ListingAiLimits | null {
  const read = (key: string, fallback: number, max: number): number | null => {
    const raw = env[key];
    if (raw === undefined) return fallback;
    if (!/^[1-9][0-9]*$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value <= max ? value : null;
  };
  const total = read("LISTING_AI_TOTAL_LIMIT", 50, 5000);
  const daily = read("LISTING_AI_DAILY_LIMIT", 20, 500);
  const userDaily = read("LISTING_AI_USER_DAILY_LIMIT", 5, 50);
  return total !== null && daily !== null && userDaily !== null ? { total, daily, userDaily } : null;
}

// Shared by all routers in this process. No queued provider work or automatic retries.
let inFlight = 0;
export async function budgetedListingSuggestion(pool: pg.Pool, userId: string, title: string, photo: Buffer, categories: SuggestionCategory[], opts: VisionOptions = {}): Promise<ListingSuggestion> {
  const fallback = () => titleSuggestion(title, categories);
  const limits = listingAiLimits();
  if (!opts.apiKey || !limits || inFlight >= 2) return fallback();
  inFlight++;
  try {
    const inputHash = listingSuggestionHash(title, photo, categories);
    const client = await pool.connect();
    let attemptId: string | undefined;
    let suggestionReceipt: string | undefined;
    let cached: ListingSuggestion | undefined;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '250ms'");
      await client.query("SET LOCAL statement_timeout = '1000ms'");
      const lock = await client.query("SELECT id FROM listing_ai_budget_lock WHERE id=1 FOR UPDATE");
      if (lock.rowCount !== 1) throw new Error("Budget unavailable");
      // This lock also coalesces identical requests across processes/restarts. A pending,
      // failed or ambiguous attempt stays reserved for 24h; never retry it automatically.
      const previous = await client.query<{ suggestion: unknown; suggestionReceipt: string }>(`SELECT suggestion,suggestion_receipt AS "suggestionReceipt" FROM listing_ai_attempts
        WHERE user_id=$1 AND input_hash=$2 AND reserved_at>now()-interval '24 hours'
        ORDER BY reserved_at DESC,id DESC LIMIT 1`, [userId, inputHash]);
      if (previous.rows[0]) {
        const parsed = suggestionSchema.safeParse(previous.rows[0].suggestion);
        if (parsed.success && categories.some((c) => c.slug === parsed.data.category)) cached = { ...parsed.data, source: "vision", suggestionReceipt: previous.rows[0].suggestionReceipt };
      } else {
        const counts = await client.query<{ total: number; daily: number; user_daily: number }>(`SELECT count(*)::int AS total,
          count(*) FILTER (WHERE reserved_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS daily,
          count(*) FILTER (WHERE user_id=$1 AND reserved_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS user_daily
          FROM listing_ai_attempts`, [userId]);
        const count = counts.rows[0]!;
        if (count.total < limits.total && count.daily < limits.daily && count.user_daily < limits.userDaily) {
          const inserted = await client.query<{ id: string; suggestionReceipt: string }>("INSERT INTO listing_ai_attempts(user_id,input_hash) VALUES($1,$2) RETURNING id,suggestion_receipt AS \"suggestionReceipt\"", [userId, inputHash]);
          attemptId = inserted.rows[0]!.id;
          suggestionReceipt = inserted.rows[0]!.suggestionReceipt;
        }
      }
      // A lost/ambiguous COMMIT response must NOT result in provider IO.
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
    if (cached) return cached;
    if (!attemptId) return fallback();
    // Vision-only derivative; published photos retain their original sanitized size.
    const metadata = await sharp(photo).metadata();
    const visionPhoto = (metadata.width! > 512 || metadata.height! > 512)
      ? await sharp(photo).resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer() : photo;
    const suggestion = await suggestListing(title, `data:image/jpeg;base64,${visionPhoto.toString("base64")}`, categories, opts);
    if (suggestion.source === "vision") {
      const { source: _source, ...draft } = suggestion;
      // Cache loss must never undo a reservation or trigger another provider request.
      const saved = await pool.query({ text: "UPDATE listing_ai_attempts SET suggestion=$1 WHERE id=$2", values: [JSON.stringify(draft), attemptId] }).catch(() => undefined);
      if (saved?.rowCount === 1 && suggestionReceipt) return { ...suggestion, suggestionReceipt };
    }
    return suggestion;
  } catch { return fallback(); }
  finally { inFlight--; }
}
