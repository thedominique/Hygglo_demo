import { json, Router, type NextFunction, type Request, type Response } from "express";
import type pg from "pg";
import { recommendationImpressionsRequestSchema, recommendationStatsSchema, type RecommendationStats } from "@demo/contracts";
export { recommendationImpressionsRequestSchema, recommendationImpressionsResponseSchema, recommendationStatsSchema } from "@demo/contracts";
import { completedRentalSql } from "./rentalHistory.ts";
import { hashToken, sessionToken } from "./auth.ts";

/**
 * Private, descriptive recommendation outcome telemetry for the demo. NOT causal proof.
 *
 * POST /recommendation-impressions records which Recommended-sort cards a signed-in user's
 * browser reports as actually visible. This is client-assisted: the server cannot prove a
 * card was on screen or came from a Recommended page, so it only re-validates that each
 * listing is active, public and not the user's own. Fabricated reports could only inflate
 * the reporting user's OWN private stats; they never change ranking, bookings or payments.
 *
 * GET /recommendation-stats is computed READ ONLY from existing bookings. No triggers,
 * callbacks, wallet/ledger/payment access or external calls.
 */
export const RECOMMENDATION_ALGORITHM_VERSION = "recommended-v4-rental-only";
export const ATTRIBUTION_WINDOW_DAYS = 7;
export const IMPRESSION_LIMITS = { perRequest: 24, perUserDay: 600, bodyBytes: 4096 } as const;

/**
 * Each qualified booking is attributed at most once, to the user's LAST impression of the same
 * listing that strictly pre-dates booking creation and lies within the window.
 */
export const statsSql = `WITH completed AS (
    SELECT b.id,b.listing_id,b.created_at FROM demo_bookings b WHERE b.renter_id=$1 AND ${completedRentalSql("b")}
  ), attributed AS (
    SELECT c.id,c.listing_id,last.shown_at FROM completed c CROSS JOIN LATERAL (
      SELECT i.shown_at FROM recommendation_impressions i
      WHERE i.user_id=$1 AND i.listing_id=c.listing_id AND i.shown_at<c.created_at
        AND i.shown_at>=c.created_at-make_interval(days=>$2)
      ORDER BY i.shown_at DESC LIMIT 1) last
  )
  SELECT (SELECT count(*)::int FROM recommendation_impressions WHERE user_id=$1) AS impressions,
    (SELECT count(DISTINCT listing_id)::int FROM recommendation_impressions WHERE user_id=$1) AS "shownListings",
    (SELECT count(*)::int FROM completed) AS "completedRentals",
    (SELECT count(*)::int FROM attributed) AS "attributedRentals",
    (SELECT count(DISTINCT listing_id)::int FROM attributed) AS "attributedListings"`;

type Fail = (res: Response, status: number, code: string, message: string) => void;
const fail: Fail = (res, status, code, message) => { res.status(status).json({ error: { code, message } }); };
const MAX_ACTIVE = 8;

/** Timed-out pool waiters stay counted until settled and release any late connection. */
async function acquire(pool: pg.Pool, settled: () => void): Promise<pg.PoolClient> {
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = pool.connect().then(client => {
    if (expired) { client.release(); throw new Error("Impression acquisition deadline"); }
    return client;
  }).finally(settled);
  try { return await Promise.race([pending, new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { expired = true; reject(new Error("Impression acquisition deadline")); }, 300);
  })]); } finally { clearTimeout(timer); }
}

export function createRecommendationOutcomesRouter({ pool, corsOrigins = [] }: { pool: pg.Pool; corsOrigins?: string[] }): Router {
  const router = Router();
  let active = 0, acquiring = 0;
  const paths = /^\/(recommendation-impressions|recommendation-stats)\/?$/;
  router.use((req: Request, res: Response, next: NextFunction) => {
    const match = paths.exec(req.path);
    if (!match) return next("router");
    res.setHeader("Cache-Control", "private, no-store");
    res.vary("Cookie");
    const method = match[1] === "recommendation-impressions" ? "POST" : "GET";
    if (req.method !== method && !(method === "GET" && req.method === "HEAD")) { res.setHeader("Allow", method); return fail(res, 405, "method_not_allowed", "Method not allowed."); }
    if (method === "POST") {
      if (req.headers.origin && !corsOrigins.includes(req.headers.origin)) return fail(res, 403, "origin_forbidden", "Request origin is not allowed.");
      if (!req.is("application/json")) return fail(res, 415, "unsupported_media_type", "Send application/json.");
    } else if (Object.keys(req.query).length) return fail(res, 400, "invalid_query", "Recommendation stats do not accept query parameters.");
    if (!sessionToken(req.headers.cookie)) return fail(res, 401, "unauthorized", "Sign in to continue.");
    if (active + acquiring >= MAX_ACTIVE) return fail(res, 503, "recommendation_outcomes_unavailable", "Recommendation stats are temporarily unavailable.");
    next();
  });
  router.use(json({ limit: IMPRESSION_LIMITS.bodyBytes, strict: true }));
  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (!err) return next();
    const status = (err as { status?: number }).status;
    fail(res, status === 413 ? 413 : 400, status === 413 ? "payload_too_large" : "invalid_request", "Invalid impression report.");
  });

  async function withClient(res: Response, readOnly: boolean, work: (query: <R extends pg.QueryResultRow>(sql: string, values?: unknown[]) => Promise<pg.QueryResult<R>>, userId: string) => Promise<void>, cookie: string | undefined, expectedUser: string | undefined) {
    // Recheck after asynchronous JSON parsing before reserving an acquisition slot.
    if (active + acquiring >= MAX_ACTIVE) { fail(res, 503, "recommendation_outcomes_unavailable", "Recommendation stats are temporarily unavailable."); return; }
    acquiring++;
    let client: pg.PoolClient | undefined;
    let discard = false;
    const query = <R extends pg.QueryResultRow>(text: string, values?: unknown[]) =>
      client!.query<R>({ text, values, query_timeout: 1500 } as pg.QueryConfig & { query_timeout: number });
    try {
      client = await acquire(pool, () => { acquiring--; });
      active++;
      await query(`BEGIN ISOLATION LEVEL ${readOnly ? "REPEATABLE READ READ ONLY" : "READ COMMITTED"}`);
      await query("SET LOCAL statement_timeout='1s'");
      await query("SET LOCAL lock_timeout='300ms'");
      await query("SET LOCAL idle_in_transaction_session_timeout='3s'");
      // FOR SHARE: account deletion cannot interleave with an in-flight report.
      const session = await query<{ userId: string }>(`SELECT u.id AS "userId" FROM demo_sessions s JOIN demo_users u ON u.id=s.user_id
        WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND u.deleted_at IS NULL${readOnly ? "" : " FOR SHARE OF u"}`, [hashToken(sessionToken(cookie)!)]);
      const userId = session.rows[0]?.userId;
      if (!userId) { await query("ROLLBACK"); fail(res, 401, "unauthorized", "Sign in to continue."); return; }
      if (expectedUser !== userId) { await query("ROLLBACK"); fail(res, 409, "identity_changed", "Account changed. Refresh before reporting views or reading stats."); return; }
      await work(query, userId);
    } catch {
      discard = true;
      if (!res.headersSent) fail(res, 503, "recommendation_outcomes_unavailable", "Recommendation stats are temporarily unavailable.");
    } finally { if (client) { client.release(discard); active--; } }
  }

  router.post("/recommendation-impressions", async (req, res) => {
    const parsed = recommendationImpressionsRequestSchema.safeParse(req.body);
    if (!parsed.success || new Set(parsed.data.listingIds.map(id => id.toLowerCase())).size !== parsed.data.listingIds.length) { fail(res, 400, "invalid_request", "Invalid impression report."); return; }
    const ids = parsed.data.listingIds.map((id) => id.toLowerCase());
    await withClient(res, false, async (query, userId) => {
      // Serialises one user's reports so the rolling daily cap cannot be raced.
      await query("SELECT pg_advisory_xact_lock(hashtextextended('recommendation-impressions:' || $1, 0))", [userId]);
      const inserted = await query<{ recorded: number }>(`WITH now AS (SELECT clock_timestamp() AS at),
        budget AS (SELECT GREATEST(0,$4::int-(SELECT count(*)::int FROM recommendation_impressions
          WHERE user_id=$1 AND shown_at>(SELECT at FROM now)-interval '24 hours')) AS remaining),
        eligible AS (SELECT l.id FROM listings l LEFT JOIN demo_users o ON o.id=l.owner_id
          WHERE l.id=ANY($2::uuid[]) AND l.removed_at IS NULL AND (o.id IS NULL OR o.deleted_at IS NULL)
            AND l.owner_id IS DISTINCT FROM $1::uuid
            AND NOT EXISTS (SELECT 1 FROM recommendation_impressions i WHERE i.user_id=$1 AND i.listing_id=l.id
              AND i.shown_hour=date_trunc('hour',(SELECT at FROM now) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
          ORDER BY l.id LIMIT (SELECT remaining FROM budget)),
        ins AS (INSERT INTO recommendation_impressions(user_id,listing_id,shown_hour,shown_at,ranking_source,algorithm_version)
          SELECT $1,e.id,date_trunc('hour',(SELECT at FROM now) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',(SELECT at FROM now),$3,$5 FROM eligible e
          ON CONFLICT (user_id,listing_id,shown_hour) DO NOTHING RETURNING 1)
        SELECT count(*)::int AS recorded FROM ins`, [userId, ids, parsed.data.rankingSource, IMPRESSION_LIMITS.perUserDay, RECOMMENDATION_ALGORITHM_VERSION]);
      await query("COMMIT");
      const recorded = inserted.rows[0]!.recorded;
      res.json({ recorded, ignored: ids.length - recorded });
    }, req.headers.cookie, req.get("x-demo-expected-user-id"));
  });

  router.get("/recommendation-stats", async (req, res) => {
    await withClient(res, true, async (query, userId) => {
      const row = (await query<Omit<RecommendationStats, "algorithmVersion" | "attributionWindowDays" | "conversionRate" | "label">>(statsSql, [userId, ATTRIBUTION_WINDOW_DAYS])).rows[0]!;
      await query("COMMIT");
      const stats: RecommendationStats = {
        algorithmVersion: RECOMMENDATION_ALGORITHM_VERSION, attributionWindowDays: ATTRIBUTION_WINDOW_DAYS, ...row,
        conversionRate: row.shownListings ? row.attributedListings / row.shownListings : null, label: "descriptive",
      };
      res.json(recommendationStatsSchema.parse(stats));
    }, req.headers.cookie, req.get("x-demo-expected-user-id"));
  });
  return router;
}
