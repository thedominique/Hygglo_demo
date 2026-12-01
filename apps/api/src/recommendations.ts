import { Router } from "express";
import type pg from "pg";
import { hashToken, sessionToken } from "./auth.ts";
import { completedRentalSql } from "./rentalHistory.ts";
import {
  collaborativeRecommendations, noRecommendations, RECOMMENDATION_LIMITS,
  type PositiveInteraction, type RecommendationListing,
} from "./collaborativeRecommendations.ts";

const STATEMENT_TIMEOUT_MS = 750;
const ACQUIRE_TIMEOUT_MS = 250;
const MAX_ACTIVE = 8;

/** A timed-out waiter releases its connection if/when pg eventually assigns it. */
async function acquire(pool: pg.Pool, settled: () => void): Promise<pg.PoolClient> {
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = pool.connect().then((client) => {
    if (expired) { client.release(); throw new Error("Recommendation connection deadline"); }
    return client;
  }).finally(settled);
  try {
    return await Promise.race([pending, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { expired = true; reject(new Error("Recommendation connection deadline")); }, ACQUIRE_TIMEOUT_MS);
    })]);
  } finally { clearTimeout(timer); }
}

/**
 * Read-only demo-only recommender. No query parameters (especially no userId), external
 * calls, shared result cache, wallet/ledger access or booking reconciliation side effects.
 * Full snapshot bounds: 500 listings, 20k qualifying rental rows. Any
 * overflow/timeout after authentication yields source:none, not truncated user history.
 * Pool acquisition: 250ms; SQL: 750ms server / 1s client per command (7 commands max).
 * At most 8 active requests or unresolved acquisition waiters; no unbounded pg queue.
 */
export function createRecommendationsRouter({ pool }: { pool: pg.Pool }): Router {
  const router = Router();
  let active = 0, acquiring = 0;
  router.get("/recommendations", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.vary("Cookie");
    const token = sessionToken(req.headers.cookie);
    const unauthorized = () => res.status(401).json({ error: { code: "unauthorized", message: "Sign in to continue." } });
    if (!token) { unauthorized(); return; }
    if (active >= MAX_ACTIVE || acquiring >= MAX_ACTIVE) {
      res.status(503).json({ error: { code: "recommendations_unavailable", message: "Recommendations are temporarily unavailable." } }); return;
    }
    active++;
    let client: pg.PoolClient | undefined;
    let authenticated = false;
    let discard = false;
    // Query-level client timeout also covers interrupted network connections. On errors
    // destroy the connection, aborting this read-only transaction without waiting for rollback.
    const query = <R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]) =>
      client!.query<R>({ text, values, query_timeout: 1000 } as pg.QueryConfig & { query_timeout: number });
    try {
      acquiring++;
      client = await acquire(pool, () => { acquiring--; });
      // Repeatable read prevents mixed old/new booking/ownership profiles.
      // READ ONLY guarantees even an accidental write fails; no financial locks.
      await query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_MS}ms'`);
      await query("SET LOCAL idle_in_transaction_session_timeout = '4s'");
      const session = await query<{ userId: string }>(`SELECT s.user_id AS "userId" FROM demo_sessions s
        JOIN demo_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND u.deleted_at IS NULL`, [hashToken(token)]);
      const userId = session.rows[0]?.userId;
      if (!userId) { await query("COMMIT"); unauthorized(); return; }
      authenticated = true;
      if (Object.keys(req.query).length) {
        await query("COMMIT");
        res.status(400).json({ error: { code: "invalid_query", message: "Recommendations do not accept query parameters." } }); return;
      }
      const listings = await query<RecommendationListing>(`SELECT id,owner_id AS "ownerId" FROM listings WHERE removed_at IS NULL AND NOT EXISTS(SELECT 1 FROM demo_users WHERE id=listings.owner_id AND deleted_at IS NOT NULL) ORDER BY id LIMIT $1`, [RECOMMENDATION_LIMITS.listings + 1]);
      if (listings.rows.length > RECOMMENDATION_LIMITS.listings) {
        await query("COMMIT"); res.json(noRecommendations()); return;
      }
      // Same qualification as web isCompletedRental: ownerEarningsStatus=available
      // is exposed by marketplace.ts exactly when owner_credited_at IS NOT NULL.
      // PostgreSQL DATE supplies calendar validity; exclude non-four-digit/infinite dates.
      const rentals = await query<PositiveInteraction>(`SELECT renter_id AS "userId",listing_id AS "listingId",2 AS weight
        FROM demo_bookings b WHERE ${completedRentalSql()}
        ORDER BY renter_id,listing_id,id LIMIT $1`, [RECOMMENDATION_LIMITS.rentals + 1]);
      await query("COMMIT");
      res.json(rentals.rows.length > RECOMMENDATION_LIMITS.rentals ? noRecommendations()
        : collaborativeRecommendations(userId, listings.rows, rentals.rows));
    } catch {
      discard = true;
      if (authenticated) res.json(noRecommendations());
      else res.status(503).json({ error: { code: "recommendations_unavailable", message: "Recommendations are temporarily unavailable." } });
    } finally { client?.release(discard); active--; }
  });
  return router;
}
