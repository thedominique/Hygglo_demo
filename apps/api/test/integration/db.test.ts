import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import pg from "pg";
import { categoriesResponseSchema, listingSchema, listingsResponseSchema } from "@demo/contracts";
import { createApp } from "../../src/app.ts";
import { HUNDRED_LISTINGS } from "../../src/db/catalogueHundredFixtures.ts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { SEED_CATEGORIES, SEED_LISTINGS, seed } from "../../src/db/seed.ts";
import { createPgRepository } from "../../src/pgRepository.ts";

const url = process.env.TEST_DATABASE_URL;

// Everything runs inside a uniquely named schema created (and dropped) by this test only.
describe("postgres integration", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_api_${randomBytes(6).toString("hex")}`;
  let pool: pg.Pool;
  let admin: pg.Pool;

  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
  });

  after(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.end();
  });

  test("migrations apply, are idempotent, and run concurrently safely", async () => {
    const results = await Promise.all([runMigrations(pool), runMigrations(pool), runMigrations(pool)]);
    assert.equal(results.filter((r) => r.length > 0).length, 1);
    assert.deepEqual(await runMigrations(pool), []);
    const r = await pool.query("SELECT version FROM schema_migrations");
    for (const version of ["0001_init", "0002_swish", "0003_marketplace", "0005_booking_payments", "0007_wallet"]) {
      assert.ok(r.rows.some((row) => row.version === version), `Migration ${version} applied`);
    }
  });

  test("modified applied migration is rejected", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mig-"));
    try {
      await writeFile(join(dir, "0001_init.sql"), "SELECT 1;");
      await assert.rejects(runMigrations(pool, dir), /modified/);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  test("constraints reject bad data", async () => {
    await pool.query("INSERT INTO categories (slug, name) VALUES ('c-tmp', 'Tmp')");
    await assert.rejects(
      pool.query("INSERT INTO listings (id, title, description, category_id, city, daily_price_sek) VALUES (gen_random_uuid(),'t','d',(SELECT id FROM categories WHERE slug='c-tmp'),'x',0)"),
      /check/,
    );
    await assert.rejects(
      pool.query("INSERT INTO listings (id, title, description, category_id, city, daily_price_sek) VALUES (gen_random_uuid(),'t','d',32000,'x',10)"),
      /foreign key/,
    );
    await pool.query("DELETE FROM categories WHERE slug='c-tmp'");
  });

  test("seed is idempotent and served by the API", async () => {
    await seed(pool);
    await seed(pool);
    const count = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM listings");
    assert.equal(count.rows[0]!.n, SEED_LISTINGS.length + HUNDRED_LISTINGS.length);

    const app = createApp({ repository: createPgRepository(pool), logError: () => {} });
    assert.equal((await request(app).get("/readyz")).status, 200);

    const all = await request(app).get("/v1/listings");
    assert.equal(all.status, 200);
    assert.equal(listingsResponseSchema.parse(all.body).total, SEED_LISTINGS.length + HUNDRED_LISTINGS.length);

    const cats = categoriesResponseSchema.parse((await request(app).get("/v1/categories")).body);
    assert.equal(cats.items.length, SEED_CATEGORIES.length);

    const byCat = listingsResponseSchema.parse((await request(app).get("/v1/listings?category=tools")).body);
    assert.equal(byCat.total, [...SEED_LISTINGS, ...HUNDRED_LISTINGS].filter((l) => l.category === "tools").length);
    assert.ok(byCat.items.every((i) => i.category === "tools"));

    const unknown = await request(app).get("/v1/listings?category=finns-inte");
    assert.deepEqual(unknown.body, { items: [], total: 0 });

    // case-insensitive, matches title / description / city
    assert.equal(listingsResponseSchema.parse((await request(app).get("/v1/listings?q=BORRMASKIN")).body).total, 1);
    assert.equal(listingsResponseSchema.parse((await request(app).get("/v1/listings?q=" + encodeURIComponent("göteborg"))).body).total, [...SEED_LISTINGS, ...HUNDRED_LISTINGS].filter((l) => l.city === "Göteborg").length);
    assert.equal(listingsResponseSchema.parse((await request(app).get("/v1/listings?q=fjällvandring")).body).total, 1);
    const withOwner = listingsResponseSchema.parse(all.body);
    assert.ok(withOwner.items[0]!.owner?.name);
    const filtered = await request(app).get("/v1/listings").query({ q: withOwner.items[0]!.title });
    assert.deepEqual(listingsResponseSchema.parse(filtered.body).items[0], withOwner.items[0]);
    const detail = await request(app).get(`/v1/listings/${withOwner.items[0]!.id}`);
    const { rentalHistory, ...detailListing } = listingSchema.parse(detail.body);
    assert.deepEqual(detailListing, withOwner.items[0]);
    assert.ok(rentalHistory && rentalHistory.completedRentals >= 0 && rentalHistory.trustScore >= 50);
    for (const text of [JSON.stringify(all.body), JSON.stringify(filtered.body), JSON.stringify(detail.body)]) assert.ok(!/ownerId|ownerName|owner_id|@/.test(text));
    const first = all.body.items[0];
    const one = await request(app).get(`/v1/listings/${first.id}`);
    assert.equal(one.status, 200);
    assert.deepEqual(listingSchema.parse(one.body), listingSchema.parse(detail.body));
    assert.equal((await request(app).get("/v1/listings/not-a-uuid")).status, 400);
    assert.equal((await request(app).get("/v1/listings/00000000-0000-4000-8000-000000000000")).status, 404);
    const both = listingsResponseSchema.parse((await request(app).get("/v1/listings?q=tält&category=outdoors")).body);
    assert.equal(both.total, [...SEED_LISTINGS, ...HUNDRED_LISTINGS].filter((l) => l.category === "outdoors" && /tält/i.test(`${l.title} ${l.description} ${l.city}`)).length);
  });

  test("wildcards and injection are literal", async () => {
    const app = createApp({ repository: createPgRepository(pool), logError: () => {} });
    for (const q of ["%", "_", "\\", "a%b", "' OR 1=1 --", "x'; DROP TABLE listings; --"]) {
      const res = await request(app).get("/v1/listings").query({ q });
      assert.equal(res.status, 200, q);
      assert.equal(res.body.total, 0, q);
    }
    assert.equal((await pool.query("SELECT 1 FROM listings LIMIT 1")).rowCount, 1);
  });
});
