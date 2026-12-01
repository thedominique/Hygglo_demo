import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { runMigrations } from "../../src/db/migrate.ts";
import { HUNDRED_LISTINGS } from "../../src/db/catalogueHundredFixtures.ts";
import { seed, SEED_LISTINGS, SEED_USERS } from "../../src/db/seed.ts";

const url = process.env.TEST_DATABASE_URL;
test("seeding twice adds 100 once and preserves edits and deletions", { skip: !url }, async () => {
  const schema = `catalogue_${process.pid}_${Date.now()}`;
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new pg.Pool({ connectionString: url, max: 3, options: `-c search_path=${schema}` });
  try {
    await runMigrations(pool);
    await seed(pool);
    const count = async () => Number((await pool.query("SELECT count(*) FROM listings")).rows[0].count);
    assert.equal(await count(), SEED_LISTINGS.length + 100);
    const owners = await pool.query("SELECT owner_id, count(*)::int AS n FROM listings WHERE id = ANY($1::uuid[]) GROUP BY owner_id", [HUNDRED_LISTINGS.map((l) => l.id)]);
    assert.equal(owners.rowCount, 5);
    for (const row of owners.rows) assert.equal(row.n, 20);
    for (const [i, l] of HUNDRED_LISTINGS.entries()) {
      assert.equal((await pool.query("SELECT owner_id FROM listings WHERE id=$1", [l.id])).rows[0].owner_id, SEED_USERS[i % 5]!.id);
    }
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_users")).rows[0].n, 5);
    const edited = HUNDRED_LISTINGS[0]!.id, deleted = HUNDRED_LISTINGS[1]!.id;
    await pool.query("UPDATE listings SET title='Ändrad av användare', daily_price_sek=999 WHERE id=$1", [edited]);
    await pool.query("DELETE FROM listings WHERE id=$1", [deleted]);
    await seed(pool);
    assert.equal(await count(), SEED_LISTINGS.length + 99);
    const row = (await pool.query("SELECT title, daily_price_sek FROM listings WHERE id=$1", [edited])).rows[0];
    assert.deepEqual(row, { title: "Ändrad av användare", daily_price_sek: 999 });
    assert.equal((await pool.query("SELECT 1 FROM listings WHERE id=$1", [deleted])).rowCount, 0);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
