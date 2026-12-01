import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import type pg from "pg";
import { loadDatabaseUrl } from "../config.ts";
import { createPool } from "./pool.ts";
import { hashPassword } from "../auth.ts";
import { EXTRA_CATEGORIES, EXTRA_LISTINGS } from "./catalogueFixtures.ts";
import { HUNDRED_LISTINGS, HUNDRED_LISTINGS_BATCH } from "./catalogueHundredFixtures.ts";

export const SEED_USERS = [
  { id: "de000000-0000-4000-8000-000000000001", name: "Anna Lind", email: "anna@demo.example", password: "Demo-Anna-2026!" },
  { id: "de000000-0000-4000-8000-000000000002", name: "Erik Berg", email: "erik@demo.example", password: "Demo-Erik-2026!" },
  { id: "de000000-0000-4000-8000-000000000003", name: "Sara Holm", email: "sara@demo.example", password: "Demo-Sara-2026!" },
  { id: "de000000-0000-4000-8000-000000000004", name: "Maja Nordin", email: "maja@demo.example", password: "Demo-Maja-2026!" },
  { id: "de000000-0000-4000-8000-000000000005", name: "Oskar Nilsson", email: "oskar@demo.example", password: "Demo-Oskar-2026!" },
] as const;

// All data is fictional demo content.
export const SEED_CATEGORIES = [
  { slug: "tools", name: "Tools" },
  { slug: "outdoors", name: "Outdoors" },
  { slug: "cameras", name: "Cameras" },
  { slug: "home", name: "Home & events" },
  ...EXTRA_CATEGORIES,
] as const;

export const SEED_LISTINGS = [
  { id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001", title: "Borrmaskin med slagfunktion", description: "Kraftfull sladdlös borrmaskin med två batterier.", category: "tools", city: "Stockholm", price: 150 },
  { id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0002", title: "Högtryckstvätt 150 bar", description: "Perfekt för altan och fasad.", category: "tools", city: "Göteborg", price: 250 },
  { id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0003", title: "Tvåmannatält för fjällvandring", description: "Lätt tält som klarar hårt väder.", category: "outdoors", city: "Östersund", price: 180 },
  { id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0004", title: "Kanot med paddlar", description: "Stabil tvåsitsig kanot för sjöar och lugna älvar.", category: "outdoors", city: "Karlstad", price: 400 },
  { id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0005", title: "Partytält 6x3 meter", description: "Vitt partytält för bröllop och fester.", category: "home", city: "Malmö", price: 600 },
  { id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0006", title: "Systemkamera med objektiv", description: "Kamera med 24-70 mm objektiv för resor och evenemang.", category: "cameras", city: "Uppsala", price: 200 },
  ...EXTRA_LISTINGS,
] as const;

const OWNER_INDEX: Record<string, number> = { tools: 0, garden: 0, outdoors: 1, bikes: 1, sports: 1, home: 2, cameras: 2, audio: 2 };

// Two short, fictional legacy/unpaid reservations on ten demo listings.
// A durable one-shot batch anchors dates at first insertion, not every deployment.
export const BOOKED_DAYS_BATCH = "fictional-booked-days-v1";
export const SEED_BOOKED_DAYS = [0, 1, 2, 4, 5, 26, 31, 35, 39, 41].flatMap((listingIndex, index) =>
  [3 + index % 5, 12 + index % 5].map((startOffset, rangeIndex) => ({
    id: `fb000000-0000-4000-8000-${String(index * 2 + rangeIndex + 1).padStart(12, "0")}`,
    listingId: SEED_LISTINGS[listingIndex]!.id,
    startOffset,
    days: 2,
  })),
);

/** Idempotent upsert of the demo data in a single transaction. */
export async function seed(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const user of SEED_USERS) {
      // Never rotate a seeded password or modify user data on redeploy.
      await client.query(
        "INSERT INTO demo_users(id,name,email,password_hash) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [user.id, user.name, user.email, await hashPassword(user.password)],
      );
    }
    // JSON tombstone checks also support pre-0018 migration-test fixtures.
    // Same order as account removal: all existing fixture listings, then users.
    // Holding live owners prevents a first-time fixture batch racing a tombstone.
    await client.query("SELECT id FROM listings WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE", [[...SEED_LISTINGS, ...HUNDRED_LISTINGS].map((row) => row.id)]);
    await client.query("SELECT id FROM demo_users WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE", [SEED_USERS.map((row) => row.id)]);
    // Historical migration fixtures run this seed before 0024; production always migrates first.
    const hasProvenance = (await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='listings' AND column_name='listing_source'")).rowCount === 1;
    const sourceColumn = hasProvenance ? ", listing_source" : "";
    const sourceValue = hasProvenance ? ", 'mock'" : "";
    for (const c of SEED_CATEGORIES) {
      await client.query(
        "INSERT INTO categories (slug, name) VALUES ($1, $2) ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name",
        [c.slug, c.name],
      );
    }
    for (const l of SEED_LISTINGS) {
      await client.query(
        `INSERT INTO listings (id, title, description, category_id, city, daily_price_sek, owner_id${sourceColumn})
         SELECT $1, $2, $3, (SELECT id FROM categories WHERE slug = $4), $5, $6, $7::uuid${sourceValue}
         WHERE EXISTS(SELECT 1 FROM demo_users u WHERE id=$7 AND to_jsonb(u)->>'deleted_at' IS NULL)
         ON CONFLICT (id) DO UPDATE SET owner_id = COALESCE(listings.owner_id, EXCLUDED.owner_id)`,
        [l.id, l.title, l.description, l.category, l.city, l.price,
          SEED_USERS[OWNER_INDEX[l.category] ?? 2]!.id],
      );
    }
    // One-shot: later deploys must not restore fixtures a user deleted or overwrite edits.
    const catalogue = await client.query(
      "INSERT INTO demo_seed_batches(key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING key",
      [HUNDRED_LISTINGS_BATCH],
    );
    if (catalogue.rowCount) {
      for (const [index, l] of HUNDRED_LISTINGS.entries()) {
        await client.query(
          `INSERT INTO listings (id, title, description, category_id, city, daily_price_sek, owner_id${sourceColumn})
           SELECT $1, $2, $3, (SELECT id FROM categories WHERE slug = $4), $5, $6, $7::uuid${sourceValue}
         WHERE EXISTS(SELECT 1 FROM demo_users u WHERE id=$7 AND to_jsonb(u)->>'deleted_at' IS NULL)
           ON CONFLICT (id) DO NOTHING`,
          [l.id, l.title, l.description, l.category, l.city, l.price,
            SEED_USERS[index % SEED_USERS.length]!.id],
        );
      }
    }
    const batch = await client.query(
      "INSERT INTO demo_seed_batches(key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING key",
      [BOOKED_DAYS_BATCH],
    );
    if (batch.rowCount) {
      for (const fixture of SEED_BOOKED_DAYS) {
        // Serialize with checkout before checking overlaps. Never modify user reservations.
        await client.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [fixture.listingId]);
        await client.query(
          `INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,
             days,daily_price_sek,total_price_sek,status,payment_status)
           SELECT $1,$1,l.id,r.id,l.owner_id,b.anchor_date+$3::int,b.anchor_date+$3::int+$4::int-1,
             $4,l.daily_price_sek,l.daily_price_sek*$4,'confirmed','not_paid'
           FROM listings l CROSS JOIN demo_seed_batches b
           CROSS JOIN LATERAL (SELECT id FROM demo_users u WHERE id=ANY($5::uuid[]) AND id<>l.owner_id AND to_jsonb(u)->>'deleted_at' IS NULL ORDER BY id LIMIT 1) r
           WHERE l.id=$2 AND to_jsonb(l)->>'removed_at' IS NULL AND EXISTS(SELECT 1 FROM demo_users u WHERE id=l.owner_id AND to_jsonb(u)->>'deleted_at' IS NULL) AND b.key=$6 AND NOT EXISTS (
             SELECT 1 FROM demo_bookings existing WHERE existing.listing_id=l.id
               AND existing.status IN ('pending_payment','pending_approval','confirmed')
               AND existing.start_date<=b.anchor_date+$3::int+$4::int-1
               AND existing.end_date>=b.anchor_date+$3::int
           ) ON CONFLICT DO NOTHING`,
          [fixture.id, fixture.listingId, fixture.startOffset, fixture.days, SEED_USERS.map((u) => u.id), BOOKED_DAYS_BATCH],
        );
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const pool = createPool({ connectionString: loadDatabaseUrl() });
  try {
    await seed(pool);
    console.log(`seeded ${SEED_LISTINGS.length} demo listings (+${HUNDRED_LISTINGS.length} one-shot catalogue)`);
  } catch (err) {
    console.error("seed failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
