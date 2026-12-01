import assert from "node:assert/strict";
import test from "node:test";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_LISTINGS } from "../../src/db/seed.ts";

const url = process.env.TEST_DATABASE_URL;
const MIGRATIONS = new URL("../../migrations/", import.meta.url).pathname;
const oldDescription = (id: string, current: string) => {
  const n = Number(id.slice(-4));
  return n === 1 ? `${current} Demoannons med fiktiv data.` : n <= 6 ? `${current} Fiktiv demoannons.` : `${current} Fiktiv demoannons med påhittad data.`;
};

test("0019 strips only the 42 stock seed disclaimers and is idempotent", { skip: url ? false : "TEST_DATABASE_URL not set" }, async () => {
  const schema = `single_disclaimer_${process.pid}_${Date.now()}`;
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new pg.Pool({ connectionString: url, max: 3, options: `-c search_path=${schema}` });
  const before = await mkdtemp(join(tmpdir(), "mig-0018-"));
  try {
    for (const f of (await readdir(MIGRATIONS)).filter((f) => f < "0019")) await copyFile(join(MIGRATIONS, f), join(before, f));
    await runMigrations(pool, before);
    await seed(pool);
    const stock = SEED_LISTINGS.filter((l) => Number(l.id.slice(-4)) <= 42);
    assert.equal(stock.length, 42);
    for (const l of stock) assert.ok(!/fiktiv/i.test(l.description), l.title);
    // Recreate the live pre-0019 state.
    for (const l of stock) await pool.query("UPDATE listings SET description=$2 WHERE id=$1", [l.id, oldDescription(l.id, l.description)]);
    const [edited, custom, tomb, untouched] = [stock[0]!, stock[1]!, stock[2]!, stock[3]!];
    const userText = "Min egen text, fictional men äkta. Fiktiv demoannons.";
    await pool.query("UPDATE listings SET description=$2, edit_revision=5 WHERE id=$1", [edited.id, userText]);
    await pool.query("UPDATE listings SET removed_at=now() WHERE id=$1", [tomb.id]);
    const foreign = "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2affff";
    await pool.query(`INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id)
      SELECT $1,'Annan annons','Hyr ut. Fiktiv demoannons med påhittad data.',category_id,city,daily_price_sek,owner_id FROM listings WHERE id=$2`, [foreign, custom.id]);
    const snap = async () => (await pool.query(`SELECT id, to_jsonb(l)-'description'-'edit_revision'-'listing_source'-'description_origin'-'description_edited' AS rest, description, edit_revision,
      (SELECT count(*)::int FROM listing_photos p WHERE p.listing_id=l.id) AS photos FROM listings l ORDER BY id`)).rows;
    const pre = await snap();

    assert.deepEqual(await runMigrations(pool), (await readdir(MIGRATIONS)).filter((f) => f >= "0019" && f.endsWith(".sql")).sort().map((f) => f.replace(/\.sql$/, "")));
    const post = await snap();
    assert.equal(post.length, pre.length);
    const byId = (rows: typeof pre, id: string) => rows.find((r) => r.id === id)!;
    for (const a of pre) {
      const b = byId(post, a.id);
      assert.deepEqual(b.rest, a.rest, "no title/price/owner/photo/timestamp change");
      assert.equal(b.photos, a.photos);
    }
    for (const l of stock) {
      const a = byId(pre, l.id), b = byId(post, l.id);
      if (l.id === edited.id || l.id === tomb.id) { assert.equal(b.description, a.description); assert.equal(b.edit_revision, a.edit_revision); continue; }
      assert.equal(b.description, l.description);
      assert.equal(b.edit_revision, a.edit_revision + 1);
    }
    assert.equal(byId(post, edited.id).description, userText);
    assert.equal(byId(post, edited.id).edit_revision, 5);
    assert.equal(byId(post, tomb.id).description, oldDescription(tomb.id, tomb.description));
    assert.ok(byId(post, tomb.id).rest.removed_at);
    assert.equal(byId(post, untouched.id).description, untouched.description);
    assert.equal(byId(post, foreign).description, "Hyr ut. Fiktiv demoannons med påhittad data.");
    assert.equal(byId(post, foreign).edit_revision, byId(pre, foreign).edit_revision);

    // Re-running is a no-op; re-executing the SQL itself changes nothing either.
    assert.deepEqual(await runMigrations(pool), []);
    const { readFile } = await import("node:fs/promises");
    await pool.query(await readFile(join(MIGRATIONS, "0019_single_catalogue_disclaimer.sql"), "utf8"));
    assert.deepEqual(await snap(), post);
    await seed(pool);
    assert.equal(byId(await snap(), edited.id).description, userText);
  } finally {
    await rm(before, { recursive: true, force: true });
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
