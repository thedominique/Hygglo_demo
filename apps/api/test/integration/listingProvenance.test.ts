import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import express from "express";
import pg from "pg";
import sharp from "sharp";
import request from "supertest";
import { hashToken } from "../../src/auth.ts";
import { createListingCreationRouter } from "../../src/listingCreation.ts";
import { createListingEditRouter } from "../../src/listingEdit.ts";
import { createCatalogueBrowseRouter } from "../../src/catalogueBrowse.ts";
import { createListingProvenanceRouter } from "../../src/listingProvenance.ts";
import { createPgRepository } from "../../src/pgRepository.ts";
import { runMigrations, MIGRATIONS_DIR } from "../../src/db/migrate.ts";
import { seed, SEED_USERS, SEED_LISTINGS } from "../../src/db/seed.ts";

const url = process.env.TEST_DATABASE_URL;
describe("durable demo listing provenance in isolated PostgreSQL", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_provenance_${randomBytes(6).toString("hex")}`;
  const legacy = randomUUID();
  const outsideFixture = "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0043";
  const draft = { description: "Chainsaw available to rent for cutting wood.", category: "tools", dailyPriceSek: 150 };
  let admin: pg.Pool, pool: pg.Pool, app: express.Express;
  let photo: string; let cookies: string[]; let calls = 0;
  let aiId: string; let manualId: string;
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new pg.Pool({ connectionString: url!, max: 5, options: `-c search_path=${schema}` });
    const dir = await mkdtemp(join(process.cwd(), ".provenance-migrations-"));
    try {
      for (const file of (await readdir(MIGRATIONS_DIR)).filter((f) => f < "0024" && f.endsWith(".sql"))) await copyFile(join(MIGRATIONS_DIR, file), join(dir, file));
      await runMigrations(pool, dir); await seed(pool);
      for (const id of [legacy, outsideFixture]) await pool.query("INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id) SELECT $1,'Legacy user item','Original legacy description',id,'Stockholm',1,$2 FROM categories WHERE slug='tools'", [id, SEED_USERS[0].id]);
      await pool.query("UPDATE listings SET title='Previously edited seed title' WHERE id=$1", [SEED_LISTINGS[0].id]);
      const before = (await pool.query("SELECT jsonb_agg(to_jsonb(b) ORDER BY id) AS bookings FROM demo_bookings b")).rows;
      assert.deepEqual(await runMigrations(pool), ["0024_listing_provenance", "0025_test_runs", "0026_booking_replacement", "0027_booking_qr_payment", "0028_booking_bankid_test", "0029_remove_demo_payment_limit"]);
      assert.deepEqual((await pool.query("SELECT jsonb_agg(to_jsonb(b)-'replaces_booking_id'-'payment_flow'-'payment_choice'-'payment_challenge_hash'-'payment_challenge_session_hash'-'payment_challenge_expires_at'-'payment_identity'-'payment_identity_expected_digest'-'payment_identity_used_at'-'payment_identity_order_id' ORDER BY id) AS bookings FROM demo_bookings b")).rows, before);
      assert.equal((await pool.query("SELECT count(*)::int n FROM demo_bookings WHERE replaces_booking_id IS NOT NULL")).rows[0].n, 0);
    } finally { await rm(dir, { recursive: true, force: true }); }
    cookies = [];
    for (const user of SEED_USERS.slice(0, 2)) {
      const token = randomBytes(32).toString("hex"); cookies.push(`demo_session=${token}`);
      await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), user.id]);
    }
    const bytes = await sharp({ create: { width: 30, height: 20, channels: 3, background: "green" } }).jpeg().toBuffer();
    photo = `data:image/jpeg;base64,${bytes.toString("base64")}`;
    app = express(); app.set("query parser", "simple");
    app.use("/v1", createListingCreationRouter({ pool, aiApiKey: "mock-only", aiFetch: async () => { calls++; return Response.json({ choices: [{ message: { content: JSON.stringify(draft) } }] }); } }));
    app.use("/v1", createListingEditRouter({ pool }));
    app.use("/v1", createCatalogueBrowseRouter({ pool }));
    app.use("/v1", createListingProvenanceRouter({ pool }));
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  const publish = (extra: Record<string, unknown> = {}, account = 0) => request(app).post("/v1/listings").set("Cookie", cookies[account]!).send({ title: "Provenance chainsaw", photoDataUrls: [photo, photo], description: draft.description, category: "tools", city: "Stockholm", dailyPriceSek: 150, requestId: randomUUID(), ...extra });
  test("0024 classifies only the exact142 fixture IDs; legacy user origin is unknown", async () => {
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM listings WHERE listing_source='mock'")).rows[0].n, 142);
    for (const id of [legacy, outsideFixture]) assert.deepEqual((await pool.query("SELECT listing_source,description_origin,description_edited FROM listings WHERE id=$1", [id])).rows[0], { listing_source: "user", description_origin: "unknown", description_edited: false });
    assert.equal((await pool.query("SELECT title FROM listings WHERE id=$1", [SEED_LISTINGS[0].id])).rows[0].title, "Previously edited seed title");
  });
  test("published receipts are opaque, cached, user-bound and exact-title/cover bound with no extra provider calls", async () => {
    const suggestion = () => request(app).post("/v1/listings/suggestions").set("Cookie", cookies[0]!).send({ title: "Provenance chainsaw", photoDataUrls: [photo] });
    const first = await suggestion(); assert.equal(first.status, 200); assert.equal(first.body.source, "vision");
    assert.match(first.body.suggestionReceipt, /^[0-9a-f-]{36}$/);
    assert.deepEqual((await suggestion()).body, first.body); assert.equal(calls, 1);
    const receipt = first.body.suggestionReceipt;
    const ai = await publish({ suggestionReceipt: receipt }); assert.equal(ai.status, 200, JSON.stringify(ai.body)); aiId = ai.body.id;
    assert.equal(ai.body.listingSource, "user"); assert.equal(ai.body.descriptionOrigin, "ai"); assert.equal(ai.body.descriptionEdited, false); assert.equal(ai.body.photoCount, 2);
    const edited = await publish({ suggestionReceipt: receipt, description: "My edited rental description." }); assert.equal(edited.body.descriptionOrigin, "ai_edited"); assert.equal(edited.body.descriptionEdited, true);
    for (const [extra, account] of [[{ suggestionReceipt: receipt }, 1], [{ suggestionReceipt: randomUUID() }, 0], [{ suggestionReceipt: receipt, title: "Changed title" }, 0]] as const) assert.equal((await publish(extra, account)).body.descriptionOrigin, "unknown");
    const changedPhoto = await sharp({ create: { width: 30, height: 20, channels: 3, background: "red" } }).jpeg().toBuffer();
    assert.equal((await publish({ suggestionReceipt: receipt, photoDataUrls: [`data:image/jpeg;base64,${changedPhoto.toString("base64")}`] })).body.descriptionOrigin, "unknown");
    await pool.query("UPDATE listing_ai_attempts SET reserved_at=now()-interval '25 hours' WHERE suggestion_receipt=$1", [receipt]);
    assert.equal((await publish({ suggestionReceipt: receipt })).body.descriptionOrigin, "unknown");
    const manual = await publish(); assert.equal(manual.body.descriptionOrigin, "manual"); manualId = manual.body.id;
    assert.equal(calls, 1);
  });
  test("owner description edits retain AI lineage; unrelated edits and seed reruns preserve provenance/gallery", async () => {
    const edit = async (id: string, changes: Record<string, unknown>) => {
      const current = (await request(app).get(`/v1/listings/${id}/edit`).set("Cookie", cookies[0]!)).body;
      return request(app).put(`/v1/listings/${id}/edit`).set("Cookie", cookies[0]!).send({ title: current.title, description: current.description, category: current.category, city: current.city, dailyPriceSek: current.dailyPriceSek, expectedRevision: current.revision, requestId: randomUUID(), ...changes });
    };
    const unrelated = await edit(aiId, { city: "Uppsala" }); assert.equal(unrelated.status, 200); assert.equal(unrelated.body.descriptionOrigin, "ai"); assert.equal(unrelated.body.descriptionEdited, false);
    const edited = await edit(aiId, { description: "Changed by the owner" }); assert.equal(edited.body.descriptionOrigin, "ai_edited"); assert.equal(edited.body.descriptionEdited, true); assert.equal(edited.body.photoCount, 2);
    const restored = await edit(aiId, { description: draft.description }); assert.equal(restored.body.descriptionOrigin, "ai_edited"); assert.equal(restored.body.descriptionEdited, true);
    const mock = await edit(SEED_LISTINGS[0].id, { description: "User changed a seeded description" }); assert.equal(mock.body.listingSource, "mock"); assert.equal(mock.body.descriptionOrigin, "manual"); assert.equal(mock.body.descriptionEdited, true);
    await seed(pool);
    const row = await createPgRepository(pool).getListing(SEED_LISTINGS[0].id);
    assert.equal((row as Record<string, unknown>).listingSource, "mock"); assert.equal(row?.description, "User changed a seeded description");
  });
  test("Recommended puts users first before unchanged ranking, while explicit sorts remain global", async () => {
    await pool.query("UPDATE listings SET created_at='2099-01-01' WHERE listing_source='mock'");
    const recommended = await request(app).get("/v1/catalogue?sort=recommended&limit=24"); assert.equal(recommended.status, 200);
    const items = recommended.body.items as { id: string; listingSource: string }[];
    assert.ok(items.some((item) => item.id === manualId));
    const firstMock = items.findIndex((item) => item.listingSource === "mock"); assert.ok(firstMock > 0); assert.ok(items.slice(firstMock).every((item) => item.listingSource === "mock"));
    for (const [sort, order] of [["price-asc", "daily_price_sek,id"], ["price-desc", "daily_price_sek DESC,id"], ["created-asc", "created_at,id"], ["created-desc", "created_at DESC,id"]]) {
      const response = await request(app).get(`/v1/catalogue?sort=${sort}&limit=24`);
      const expected = (await pool.query(`SELECT id FROM listings WHERE removed_at IS NULL ORDER BY ${order} LIMIT 24`)).rows.map((row) => row.id);
      assert.deepEqual(response.body.items.map((item: { id: string }) => item.id), expected);
    }
  });
  test("aggregate diagnostics require live identity binding and expose only six counts", async () => {
    const path = "/v1/listing-provenance-summary";
    assert.equal((await request(app).get(path)).status, 401);
    assert.equal((await request(app).get(path).set("Cookie", cookies[0]!)).status, 409);
    assert.equal((await request(app).get(path).set("Cookie", cookies[0]!).set("X-Demo-Expected-User-Id", SEED_USERS[1].id)).status, 409);
    const response = await request(app).get(path).set("Cookie", cookies[0]!).set("X-Demo-Expected-User-Id", SEED_USERS[0].id);
    assert.equal(response.status, 200); assert.equal(response.headers["cache-control"], "private, no-store");
    assert.deepEqual(Object.keys(response.body).sort(), ["ai", "ai_edited", "manual", "mock", "unknown", "user"]);
    assert.equal(response.body.mock, 142); assert.ok(response.body.user >= 8); assert.ok(response.body.ai_edited >= 2);
  });
});
