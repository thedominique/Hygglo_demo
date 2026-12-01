import type pg from "pg";
import type { Category, Listing } from "@demo/contracts";
import type { ListingFilter, Repository } from "./repository.ts";
import { completedRentalSql, rentalHistoryScoreSql } from "./rentalHistory.ts";

import { provenanceSql } from "./listingProvenance.ts";

export const MAX_LISTINGS = 100;

/** Escape LIKE wildcards so user text is matched literally (ESCAPE '\'). */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const PHOTOS_SQL = `to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
  l.available_from::text AS "availableFrom", l.available_until::text AS "availableUntil", ${provenanceSql},
  EXISTS(SELECT 1 FROM listing_photos p WHERE p.listing_id=l.id) AS "hasPhoto",
  CASE WHEN EXISTS(SELECT 1 FROM listing_photos p WHERE p.listing_id=l.id)
    THEN 1 + (SELECT count(*)::int FROM listing_gallery_photos g WHERE g.listing_id=l.id)
    ELSE 0 END AS "photoCount"`;

// Public owner identity only: id and display name, never email.
const OWNER_SQL = `CASE WHEN u.id IS NULL THEN NULL ELSE json_build_object('id', u.id, 'name', u.name) END AS owner`;
const OWNER_JOIN = "LEFT JOIN demo_users u ON u.id = l.owner_id";

const SEARCH_SQL = `
SELECT l.id, l.title, l.description, c.slug AS category, l.city,
       l.daily_price_sek AS "dailyPriceSek", ${PHOTOS_SQL}, ${OWNER_SQL},
       count(*) OVER ()::int AS total
FROM listings l
JOIN categories c ON c.id = l.category_id
${OWNER_JOIN}
WHERE l.removed_at IS NULL AND (u.id IS NULL OR u.deleted_at IS NULL) AND ($1::text IS NULL OR c.slug = $1::text)
  AND ($2::text IS NULL
       OR l.title ILIKE $2::text ESCAPE '\\'
       OR l.description ILIKE $2::text ESCAPE '\\'
       OR l.city ILIKE $2::text ESCAPE '\\')
ORDER BY l.title, l.id
LIMIT $3`;

const GET_SQL = `
SELECT l.id, l.title, l.description, c.slug AS category, l.city,
       l.daily_price_sek AS "dailyPriceSek", ${PHOTOS_SQL}, ${OWNER_SQL},
       (SELECT jsonb_build_object('completedRentals',count(*),'trustScore',${rentalHistoryScoreSql('count(*)')})
        FROM demo_bookings b WHERE b.listing_id=l.id AND ${completedRentalSql()}) AS "rentalHistory"
FROM listings l
JOIN categories c ON c.id = l.category_id
${OWNER_JOIN}
WHERE l.id = $1::uuid AND l.removed_at IS NULL AND (u.id IS NULL OR u.deleted_at IS NULL)`;

/** Drop a null owner so the optional contract field is simply absent. */
function withOwner<T extends { owner?: unknown }>(row: T): T {
  if (row.owner == null) { const { owner: _o, ...rest } = row; return rest as T; }
  return row;
}

export function createPgRepository(pool: pg.Pool): Repository {
  return {
    async listCategories(): Promise<Category[]> {
      const r = await pool.query<Category>("SELECT slug, name FROM categories ORDER BY name, slug");
      return r.rows;
    },
    async searchListings({ q, category }: ListingFilter) {
      const pattern = q ? `%${escapeLike(q)}%` : null;
      const r = await pool.query<Listing & { total: number }>(SEARCH_SQL, [
        category || null,
        pattern,
        MAX_LISTINGS,
      ]);
      const total = r.rows[0]?.total ?? 0;
      const items = r.rows.map(({ total: _t, ...listing }) => withOwner(listing));
      return { items, total };
    },
    async getListing(id: string): Promise<Listing | null> {
      const r = await pool.query<Listing>(GET_SQL, [id]);
      return r.rows[0] ?? null;
    },
    async ping() {
      await pool.query("SELECT 1");
    },
  };
}
