import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import pg from "pg";
import request from "supertest";
import sharp from "sharp";
import { listingSchema } from "@demo/contracts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_USERS, SEED_LISTINGS } from "../../src/db/seed.ts";
import { hashToken } from "../../src/auth.ts";
import { createListingCreationRouter } from "../../src/listingCreation.ts";
import { createMarketplaceRouter } from "../../src/marketplace.ts";
import { sanitizeListingPhoto } from "../../src/listingCreationPhoto.ts";

const url = process.env.TEST_DATABASE_URL;
describe("listing creation postgres", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_listing_creation_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool; let pool: pg.Pool; let app: express.Express;
  let cookie: string; let input: { title: string; photoDataUrl: string; description: string; category: string; city: string; dailyPriceSek: number; requestId: string };
  let publishedId: string;
  const makeApp = () => {
    const app = express();
    app.use("/v1", createListingCreationRouter({ pool, aiApiKey: "", corsOrigins: ["https://demo.example"] }));
    app.use("/v1", createMarketplaceRouter({ pool })); return app;
  };
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); await seed(pool); app = makeApp();
    const token = randomBytes(32).toString("hex"); cookie = `demo_session=${token}`;
    await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), SEED_USERS[0].id]);
    const bytes = await sharp({ create: { width: 40, height: 30, channels: 3, background: "red" } }).withMetadata().jpeg().toBuffer();
    input = { title: "Fictional drill", description: "An editable fictional demo draft.", category: "tools", city: "Stockholm", dailyPriceSek: 175, requestId: randomUUID(), photoDataUrl: `data:image/jpeg;base64,${bytes.toString("base64")}` };
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  test("authenticated title suggestions and invalid sessions/origins/photos", async () => {
    const body = { title: input.title, photoDataUrl: input.photoDataUrl };
    assert.equal((await request(app).post("/v1/listings/suggestions").send(body)).status, 401);
    const response = await request(app).post("/v1/listings/suggestions").set("Cookie", cookie).send(body);
    assert.equal(response.status, 200, JSON.stringify(response.body)); assert.equal(response.body.source, "title"); assert.equal(response.body.category, "tools");
    assert.equal((await request(app).post("/v1/listings/suggestions").set("Cookie", cookie).set("Origin", "https://evil.example").send(body)).status, 403);
    assert.equal((await request(app).post("/v1/listings/suggestions").set("Cookie", cookie).send({ ...body, photoDataUrl: "https://example.com/image.jpg" })).status, 400);
    assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).set("Content-Type", "application/json").send("{bad")).status, 400);
    assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).send({ ...input, photoDataUrl: "x".repeat(7_400_000) })).status, 413);
    const expired = randomBytes(32).toString("hex");
    await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()-interval '1 minute')", [hashToken(expired), SEED_USERS[0].id]);
    assert.equal((await request(app).post("/v1/listings").set("Cookie", `demo_session=${expired}`).send(input)).status, 401);
  });
  test("concurrent idempotent publish persists edited values and server-derived owner", async () => {
    const responses = await Promise.all([1, 2].map(() => request(app).post("/v1/listings").set("Cookie", cookie).send(input)));
    for (const response of responses) assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(responses[0]!.body, responses[1]!.body);
    const listing = listingSchema.parse(responses[0]!.body); publishedId = listing.id;
    assert.equal(listing.description, input.description); assert.equal(listing.dailyPriceSek, 175); assert.equal(listing.hasPhoto, true); assert.equal(listing.photoCount, 1);
    assert.equal((await pool.query("SELECT owner_id FROM listings WHERE id=$1", [listing.id])).rows[0].owner_id, SEED_USERS[0].id);
    assert.equal((await request(makeApp()).post("/v1/listings").set("Cookie", cookie).send({ ...input, requestId: input.requestId.toUpperCase() })).body.id, listing.id);
    const { photoDataUrl, ...details } = input;
    assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).send({ ...details, photoDataUrls: [photoDataUrl] })).body.id, listing.id);
    assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).send({ ...input, dailyPriceSek: 180 })).status, 409);
    assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).send({ ...input, requestId: randomUUID(), ownerId: SEED_USERS[1].id })).status, 400);
    assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).send({ ...input, requestId: randomUUID(), category: "nonexistent" })).status, 400);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM listing_photos")).rows[0].n, 1);
  });
  test("public photo bytes are sanitized JPEG and legacy listings have no photo", async () => {
    const photo = await request(app).get(`/v1/listings/${publishedId}/photo`);
    assert.equal(photo.status, 200); assert.equal(photo.headers["content-type"], "image/jpeg"); assert.equal(photo.headers["cache-control"], "no-store"); assert.equal(photo.headers["x-content-type-options"], "nosniff");
    const metadata = await sharp(photo.body as Buffer).metadata(); assert.equal(metadata.exif, undefined); assert.equal(metadata.icc, undefined); assert.equal(metadata.width, 40);
    assert.equal((await request(app).head(`/v1/listings/${publishedId}/photo`)).status, 200);
    assert.equal((await request(app).get(`/v1/listings/${SEED_LISTINGS[0].id}/photo`)).status, 404);
  });
  test("five user photos round-trip in order; complete validation and idempotency include every photo", async () => {
    const photoDataUrls: string[] = [];
    for (const color of ["red", "green", "blue", "yellow", "purple"]) {
      const bytes = await sharp({ create: { width: 40, height: 30, channels: 3, background: color } }).withMetadata().png().toBuffer();
      photoDataUrls.push(`data:image/png;base64,${bytes.toString("base64")}`);
    }
    const { photoDataUrl: _legacyPhoto, ...details } = input;
    const gallery = { ...details, photoDataUrls, requestId: randomUUID() };
    const responses = await Promise.all([1, 2].map(() => request(app).post("/v1/listings").set("Cookie", cookie).send(gallery)));
    for (const response of responses) assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(responses[0]!.body, responses[1]!.body);
    const listing = listingSchema.parse(responses[0]!.body); assert.equal(listing.photoCount, 5);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM listing_gallery_photos WHERE listing_id=$1", [listing.id])).rows[0].n, 4);
    for (let index = 0; index < 5; index++) {
      const response = await request(app).get(`/v1/listings/${listing.id}/photos/${index}`);
      assert.equal(response.status, 200); assert.equal(response.headers["x-content-type-options"], "nosniff"); assert.equal(response.headers["cache-control"], "no-store");
      assert.deepEqual(response.body, (await sanitizeListingPhoto(photoDataUrls[index]!)).bytes);
      const meta = await sharp(response.body).metadata(); assert.equal(meta.exif, undefined); assert.equal(meta.format, "jpeg");
      assert.equal((await request(app).head(`/v1/listings/${listing.id}/photos/${index}`)).status, 200);
    }
    assert.deepEqual((await request(app).get(`/v1/listings/${listing.id}/photo`)).body, (await request(app).get(`/v1/listings/${listing.id}/photos/0`)).body);
    assert.equal((await request(app).get(`/v1/listings/${publishedId}/photos/1`)).status, 404);
    const changed = [...photoDataUrls]; [changed[1], changed[2]] = [changed[2]!, changed[1]!];
    assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).send({ ...gallery, photoDataUrls: changed })).status, 409);
    for (const photos of [[], [...photoDataUrls, photoDataUrls[0]], [photoDataUrls[0], "https://example.com/not-fetched.jpg"]]) {
      assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).send({ ...gallery, requestId: randomUUID(), photoDataUrls: photos })).status, 400);
    }
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM listing_photos")).rows[0].n, 2);
    const suggestion = await request(app).post("/v1/listings/suggestions").set("Cookie", cookie).send({ title: input.title, photoDataUrls });
    assert.equal(suggestion.status, 200); assert.equal(suggestion.body.source, "title");
    let sentPhotos: string[] = [];
    const mockApp = express(); mockApp.use("/v1", createListingCreationRouter({ pool, aiApiKey: "mock-only", aiFetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      sentPhotos = body.messages[1].content.filter((part: { type: string }) => part.type === "image_url").map((part: { image_url: { url: string } }) => part.image_url.url);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ description: "Fictional red drill.", category: "tools", dailyPriceSek: 150 }) } }] });
    } }));
    const vision = await request(mockApp).post("/v1/listings/suggestions").set("Cookie", cookie).send({ title: input.title, photoDataUrls });
    assert.equal(vision.body.source, "vision"); assert.deepEqual(sentPhotos, [(await sanitizeListingPhoto(photoDataUrls[0]!)).dataUrl]);
  });
  test("20-listing account cap is serialized and safe retry still works at cap", async () => {
    const count = (await pool.query("SELECT count(*)::int AS n FROM listing_photos WHERE user_id=$1", [SEED_USERS[0].id])).rows[0].n as number;
    for (let n = count; n < 19; n++) assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).send({ ...input, requestId: randomUUID() })).status, 200);
    const last = await Promise.all([1, 2].map(() => request(app).post("/v1/listings").set("Cookie", cookie).send({ ...input, requestId: randomUUID() })));
    assert.deepEqual(last.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM listing_photos WHERE user_id=$1", [SEED_USERS[0].id])).rows[0].n, 20);
    assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).send(input)).body.id, publishedId);
  });
});
