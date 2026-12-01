import { Router } from "express";
import type pg from "pg";
import { catalogueQuerySchema, type CatalogueQuery, type CatalogueResponse } from "@demo/contracts";
import { hashToken, sessionToken } from "./auth.ts";
import { catalogueSearchSql } from "./catalogueSearch.ts";
import { listingCalendarBounds } from "./listingAvailability.ts";
import { completedRentalSql, rentalHistoryScoreSql } from "./rentalHistory.ts";
import { collaborativeRecommendations, RECOMMENDATION_LIMITS, type PositiveInteraction, type RecommendationListing } from "./collaborativeRecommendations.ts";

// Public fictional city centres only. Never accept device/user coordinates.
const centres: Record<string, [number, number]> = {
  Stockholm: [59.3293, 18.0686], Göteborg: [57.7089, 11.9746], Karlstad: [59.3793, 13.5036],
  Malmö: [55.605, 13.0038], Uppsala: [59.8586, 17.6389], Östersund: [63.1792, 14.6357],
};
function distances(city: string): Record<string, number> {
  const from = centres[city];
  if (!from) return {};
  const rad = (n: number) => n * Math.PI / 180;
  return Object.fromEntries(Object.entries(centres).map(([name, to]) => {
    const h = Math.sin(rad(to[0] - from[0]) / 2) ** 2 + Math.cos(rad(from[0])) * Math.cos(rad(to[0])) * Math.sin(rad(to[1] - from[1]) / 2) ** 2;
    return [name, 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))];
  }));
}

// Equivalent to web catalogue-occasions.ts. JS /iu word boundaries use ASCII word
// characters plus the two Unicode ASCII case-folds, not PostgreSQL's Unicode \y.
// Every regex is fixed server code and category-gated; no user-supplied regex enters SQL.
const jsWord = "[a-z0-9_ſK]";
const jsBoundary = `(?:(?<!${jsWord})(?=${jsWord})|(?<=${jsWord})(?!${jsWord}))`;
type Rule = [string[], string];
const outdoor = ["outdoors", "outdoor"];
const tables: Rule = [["home", ...outdoor, "garden"], "bord|bänk|stol|\\ytables?\\y|\\ychairs?\\y|\\ybench"];
const tent: Rule = [["home"], "(?<![[:alpha:]])(party|fest)tält|party ?tent|paviljong|pavilion|marquee"];
const speakers: Rule = [["audio"], "högtalare|speaker|pa-system|\\ypa system"];
const birthday: Rule[] = [tables, tent, speakers, [["audio"], "mixer|mixing|mikrofon|microphone|karaoke|\\ydj\\y"],
  [["home"], "glas|ljusslinga|party.?ljus|fest|bubbel|(?<![[:alpha:]])projektor|\\yprojector|ballong|disco"]];
const occasions: Record<string, Rule[]> = {
  "ski-trip": [[["sports", ...outdoor], "(?<![[:alpha:]])skid|(?<![[:alpha:]])skis?\\y|pjäx|snöskor|snowshoe|snowboard|ski boots?"]],
  "hiking-trip": [[outdoor, "tält|\\ytents?\\y|sovsäck|sleeping bag|ryggsäck|backpack|campingkök|camping stove|vandring|\\yhiking|trekking"]],
  "garden-barbecue": [[["home", ...outdoor, "garden"], "grill|\\ybbq|barbecue|gasol"], tables, tent, speakers, [["home"], "ljusslinga|string lights"]],
  "birthday-party": birthday, party: [...birthday, [["audio"], "förstärkare|amplifier"]],
};

type Query = <R extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, values?: unknown[]) => Promise<pg.QueryResult<R>>;
const completed = completedRentalSql();

/** Complete bounded personal snapshot; overflow drops personalization, not full-set history or browsing. */
async function rankingSnapshot(query: Query, userId: string): Promise<{ ranking: CatalogueResponse["ranking"]; scores: Record<string, number> }> {
  const none = { ranking: { source: "none" as const, completedRentals: 0 }, scores: {} };
  const listings = (await query<RecommendationListing & { category: string }>(`SELECT l.id,l.owner_id AS "ownerId",c.slug AS category
    FROM listings l JOIN categories c ON c.id=l.category_id WHERE l.removed_at IS NULL AND NOT EXISTS(SELECT 1 FROM demo_users WHERE id=l.owner_id AND deleted_at IS NOT NULL) ORDER BY l.id LIMIT $1`, [RECOMMENDATION_LIMITS.listings + 1])).rows;
  if (listings.length > RECOMMENDATION_LIMITS.listings) return none;
  const rentals = (await query<PositiveInteraction & { endDate: string; category: string; age: number }>(`SELECT b.renter_id AS "userId",b.listing_id AS "listingId",2 AS weight,
    b.end_date::text AS "endDate",c.slug AS category,
    GREATEST(0,(transaction_timestamp() AT TIME ZONE 'Europe/Stockholm')::date-b.end_date) AS age
    FROM demo_bookings b JOIN listings l ON l.id=b.listing_id JOIN categories c ON c.id=l.category_id
    WHERE ${completed} ORDER BY b.renter_id,b.listing_id,b.id LIMIT $1`, [RECOMMENDATION_LIMITS.rentals + 1])).rows;
  if (rentals.length > RECOMMENDATION_LIMITS.rentals) return none;
  const own = rentals.filter((row) => row.userId === userId);
  const weights = new Map<string, number>();
  for (const row of own) weights.set(row.category, (weights.get(row.category) ?? 0) + 2 ** (-row.age / 180));
  const sum = [...weights.values()].reduce((a, b) => a + b, 0);
  const hasHistory = sum > 0;
  const collaborative = collaborativeRecommendations(userId, listings, rentals);
  const hasCollaborative = collaborative.source === "collaborative" && collaborative.items.length > 0;
  const collab = new Map(collaborative.items.map((item) => [item.listingId, item.score]));
  const scores = Object.fromEntries(listings.map((listing) => {
    const history = hasHistory ? (weights.get(listing.category) ?? 0) / sum : 0;
    const peers = collab.get(listing.id) ?? 0;
    return [listing.id, hasHistory && hasCollaborative ? history * 0.6 + peers * 0.4 : hasHistory ? history : peers];
  }));
  return { ranking: { source: hasHistory ? hasCollaborative ? "hybrid" : "history" : hasCollaborative ? "collaborative" : "none", completedRentals: own.length }, scores };
}

/** All hard filters and ranking are applied in SQL before OFFSET/LIMIT; no global catalogue cap. */
export async function browse(query: Query, filters: CatalogueQuery, userId: string | null, ownOnly = false): Promise<CatalogueResponse> {
  const { today, maxDate } = listingCalendarBounds();
  const ranking = !ownOnly && userId && filters.sort === "recommended" ? await rankingSnapshot(query, userId)
    : { ranking: { source: "none" as const, completedRentals: 0 }, scores: {} };
  const values: unknown[] = [];
  const param = (value: unknown) => { values.push(value); return `$${values.length}`; };
  const user = param(userId), now = param(today), max = param(maxDate);
  const ownership = ownOnly ? `l.owner_id=${user}::uuid` : `(${user}::uuid IS NULL OR l.owner_id IS DISTINCT FROM ${user}::uuid)`;
  const where = [ownership, "l.removed_at IS NULL", "(u.id IS NULL OR u.deleted_at IS NULL)"];
  const search = filters.q ? catalogueSearchSql(filters.q, param) : "0";
  if (filters.q) where.push("search.search_rank IS NOT NULL");
  if (filters.category) where.push(`c.slug=${param(filters.category)}`);
  if (filters.city) where.push(`l.city=${param(filters.city)}`);
  if (filters.occasion) where.push(`(${occasions[filters.occasion]!.map(([categories, pattern]) =>
    `(c.slug=ANY(${param(categories)}::text[]) AND (l.title || ' ' || l.description) ~* ${param(pattern.replaceAll("\\y", jsBoundary))})`).join(" OR ")})`);
  if (filters.startDate) {
    const start = param(filters.startDate), end = param(filters.endDate);
    where.push(`${start}::date>=${now}::date AND ${end}::date<=${max}::date
      AND (l.available_from IS NULL OR (l.available_from<=${start}::date AND l.available_until>=${end}::date))
      AND NOT EXISTS(SELECT 1 FROM demo_bookings b WHERE b.listing_id=l.id AND b.status='confirmed'
        AND b.start_date<=${end}::date AND b.end_date>=${start}::date)`);
  }
  const score = param(JSON.stringify(ranking.scores)), distance = param(JSON.stringify(distances(filters.nearCity)));
  // Popularity is represented once by completed-rental history, never added again.
  const historyScore = rentalHistoryScoreSql('l.completed_rentals');
  const personal = ranking.ranking.source !== "none";
  const recommended = personal
    ? `(0.85*COALESCE((${score}::jsonb->>l.id::text)::float,0)+0.15*${historyScore}/100.0)`
    : historyScore;
  const order: Record<CatalogueQuery["sort"], string> = {
    // Search relevance wins over the demo provenance boost; ties keep the existing hybrid.
    recommended: `${filters.q ? "l.search_rank," : ""}CASE WHEN l.listing_source='user' THEN 0 ELSE 1 END,${recommended} DESC,l.created_at DESC,l.id`,
    "price-asc": "l.daily_price_sek,l.id", "price-desc": "l.daily_price_sek DESC,l.id",
    "created-asc": "l.created_at,l.id", "created-desc": "l.created_at DESC,l.id",
    nearest: `(${distance}::jsonb->>l.city)::float ASC NULLS LAST,l.id`,
    availability: `"nextAvailable" ASC NULLS LAST,l.id`,
  };
  const limit = param(filters.limit), offset = param(filters.offset);
  // Candidate free days are the window's first day or the day following a booking's end.
  // Checking each against ALL confirmed overlaps also handles chains of overlapping bookings.
  const result = await query<{ items: CatalogueResponse["items"]; total: number; nextAvailable: CatalogueResponse["nextAvailable"]; cities: string[] }>(`
    WITH config AS (SELECT ${score}::jsonb AS scores,${distance}::jsonb AS distances), history AS MATERIALIZED (
      SELECT b.listing_id,count(*) AS completed_rentals FROM demo_bookings b
      WHERE ${completed} GROUP BY b.listing_id
    ), filtered AS MATERIALIZED (
      SELECT l.*,search.search_rank,c.slug AS category,u.name AS owner_name,COALESCE(h.completed_rentals,0) AS completed_rentals,
        (SELECT min(d.day)::text FROM (
          SELECT GREATEST(${now}::date,l.available_from) AS day
          UNION SELECT b.end_date+1 FROM demo_bookings b WHERE b.listing_id=l.id AND b.status='confirmed'
            AND b.end_date>=${now}::date AND b.end_date<LEAST(${max}::date,COALESCE(l.available_until,${max}::date))
        ) d WHERE d.day BETWEEN GREATEST(${now}::date,l.available_from) AND LEAST(${max}::date,COALESCE(l.available_until,${max}::date))
          AND NOT EXISTS(SELECT 1 FROM demo_bookings b WHERE b.listing_id=l.id AND b.status='confirmed' AND b.start_date<=d.day AND b.end_date>=d.day)
        ) AS "nextAvailable"
      FROM listings l JOIN categories c ON c.id=l.category_id LEFT JOIN demo_users u ON u.id=l.owner_id
      LEFT JOIN history h ON h.listing_id=l.id
      CROSS JOIN LATERAL (SELECT ${search} AS search_rank) search
      WHERE ${where.join(" AND ")}
    ), page AS MATERIALIZED (SELECT l.* FROM filtered l ORDER BY ${order[filters.sort]} LIMIT ${limit} OFFSET ${offset}),
    cards AS (SELECT jsonb_build_object('id',l.id,'title',l.title,'description',l.description,'category',l.category,'city',l.city,
      'dailyPriceSek',l.daily_price_sek,'createdAt',to_char(l.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'availableFrom',l.available_from::text,'availableUntil',l.available_until::text,
      'listingSource',l.listing_source,'descriptionOrigin',l.description_origin,'descriptionEdited',l.description_edited,
      'rentalHistory',jsonb_build_object('completedRentals',l.completed_rentals,'trustScore',${historyScore}),
      'hasPhoto',EXISTS(SELECT 1 FROM listing_photos p WHERE p.listing_id=l.id),
      'photoCount',CASE WHEN EXISTS(SELECT 1 FROM listing_photos p WHERE p.listing_id=l.id)
        THEN 1+(SELECT count(*)::int FROM listing_gallery_photos g WHERE g.listing_id=l.id) ELSE 0 END)
        || CASE WHEN l.owner_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('owner',jsonb_build_object('id',l.owner_id,'name',l.owner_name)) END AS item,
      row_number() OVER(ORDER BY ${order[filters.sort]}) AS position FROM page l)
    SELECT (SELECT count(*)::int FROM filtered) AS total,
      COALESCE((SELECT jsonb_agg(item ORDER BY position) FROM cards),'[]'::jsonb) AS items,
      COALESCE((SELECT jsonb_object_agg(id::text,"nextAvailable") FROM page),'{}'::jsonb) AS "nextAvailable",
      ARRAY(SELECT DISTINCT l.city FROM listings l WHERE l.removed_at IS NULL AND NOT EXISTS(SELECT 1 FROM demo_users WHERE id=l.owner_id AND deleted_at IS NOT NULL) AND ${ownership} ORDER BY l.city LIMIT 101) AS cities`, values);
  const row = result.rows[0]!;
  if (row.cities.length > 100) throw new Error("Catalogue city bound exceeded");
  row.cities.sort(new Intl.Collator("sv").compare);
  return { ...row, nextOffset: filters.offset + row.items.length < row.total ? filters.offset + row.items.length : null, ranking: ranking.ranking };
}

/** Bounded acquisition releases late connections; unresolved waiters remain counted. */
async function acquire(pool: pg.Pool, settled: () => void): Promise<pg.PoolClient> {
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = pool.connect().then((client) => {
    if (expired) { client.release(); throw new Error("Catalogue acquisition deadline"); }
    return client;
  }).finally(settled);
  try { return await Promise.race([pending, new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { expired = true; reject(new Error("Catalogue acquisition deadline")); }, 300);
  })]); } finally { clearTimeout(timer); }
}

/** Cookie identity is resolved inside the same read-only snapshot as exclusion/count/page. */
export function createCatalogueBrowseRouter({ pool }: { pool: pg.Pool }): Router {
  const router = Router();
  let active = 0, acquiring = 0;
  router.get(["/catalogue", "/my-listings"], async (req, res) => {
    const ownOnly = req.path.toLowerCase().replace(/\/$/, "") === "/my-listings";
    const hasSession = (req.headers.cookie ?? "").split(";").some((part) => /^demo_session(?:\s*=|$)/.test(part.trim()));
    res.setHeader("Cache-Control", hasSession || ownOnly ? "private, no-store" : "public, max-age=0, must-revalidate");
    res.vary("Cookie");
    const parsed = catalogueQuerySchema.safeParse(req.query);
    const bounds = listingCalendarBounds();
    if (!parsed.success || (parsed.data.startDate && (parsed.data.startDate < bounds.today || parsed.data.endDate > bounds.maxDate))) {
      res.status(400).json({ error: { code: "invalid_query", message: "Invalid catalogue query." } }); return;
    }
    const unauthorized = () => { res.status(401).json({ error: { code: "unauthorized", message: "Sign in again to browse this catalogue." } }); };
    const token = sessionToken(req.headers.cookie);
    if ((hasSession || ownOnly) && !token) { unauthorized(); return; }
    if (active >= 8 || acquiring >= 8) { res.status(503).json({ error: { code: "catalogue_unavailable", message: "Catalogue is temporarily unavailable." } }); return; }
    active++;
    let client: pg.PoolClient | undefined;
    let discard = false;
    const query: Query = (text, values) => client!.query({ text, values, query_timeout: 2500 } as pg.QueryConfig & { query_timeout: number });
    try {
      acquiring++;
      client = await acquire(pool, () => { acquiring--; });
      await query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await query("SET LOCAL statement_timeout='2s'");
      await query("SET LOCAL idle_in_transaction_session_timeout='5s'");
      let userId: string | null = null;
      if (token) {
        const session = await query<{ userId: string }>(`SELECT s.user_id AS "userId" FROM demo_sessions s JOIN demo_users u ON u.id=s.user_id
          WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND u.deleted_at IS NULL`, [hashToken(token)]);
        userId = session.rows[0]?.userId ?? null;
        if (!userId) { await query("COMMIT"); unauthorized(); return; }
      }
      const response = await browse(query, parsed.data, userId, ownOnly);
      await query("COMMIT");
      res.json(response);
    } catch {
      discard = true;
      res.setHeader("Cache-Control", "private, no-store");
      res.status(503).json({ error: { code: "catalogue_unavailable", message: "Catalogue is temporarily unavailable." } });
    } finally { client?.release(discard); active--; }
  });
  return router;
}
