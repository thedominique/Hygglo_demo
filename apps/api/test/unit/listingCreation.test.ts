import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import request from "supertest";
import sharp from "sharp";
import type pg from "pg";
import { createListingCreationRouter, listingPublishSchema } from "../../src/listingCreation.ts";
import { sanitizeListingPhoto } from "../../src/listingCreationPhoto.ts";
import { suggestListing, titleSuggestion, VISION_PROMPT_VERSION } from "../../src/listingCreationSuggestions.ts";

const categories = [{ slug: "tools", name: "Tools" }, { slug: "cameras", name: "Cameras" }, { slug: "home", name: "Home & events" }];
const image = async (format: "jpeg" | "png" | "webp" = "jpeg") => {
  const bytes = await sharp({ create: { width: 30, height: 20, channels: 3, background: "red" } }).toFormat(format).toBuffer();
  return `data:image/${format};base64,${bytes.toString("base64")}`;
};
test("photo decoder verifies magic, re-encodes all accepted rasters, strips metadata and bounds pixels", async () => {
  for (const format of ["jpeg", "png", "webp"] as const) {
    const photo = await sanitizeListingPhoto(await image(format));
    assert.equal(photo.mime, "image/jpeg");
    const meta = await sharp(photo.bytes).metadata();
    assert.equal(meta.format, "jpeg"); assert.equal(meta.exif, undefined); assert.equal(meta.icc, undefined); assert.equal(meta.width, 30);
  }
  const exifPhoto = await sharp({ create: { width: 1400, height: 400, channels: 3, background: "white" } }).withMetadata().jpeg().toBuffer();
  const clean = await sanitizeListingPhoto(`data:image/jpeg;base64,${exifPhoto.toString("base64")}`);
  const meta = await sharp(clean.bytes).metadata(); assert.equal(meta.width, 1200); assert.equal(meta.exif, undefined);
  const huge = await sharp({ create: { width: 4001, height: 4000, channels: 3, background: "white" } }).png().toBuffer();
  await assert.rejects(sanitizeListingPhoto(`data:image/png;base64,${huge.toString("base64")}`));
  for (const value of ["https://example.com/image.png", "data:image/svg+xml;base64,PHN2Zz4=", "data:image/jpeg;base64,abcd", (await image("png")).replace("image/png", "image/jpeg"), `data:image/jpeg;base64,${"A".repeat(1_500_000)}`]) await assert.rejects(sanitizeListingPhoto(value));
});
test("title-only fallback is truthful and uses existing category and representative price", async () => {
  const camera = titleSuggestion("Demo camera", categories);
  assert.equal(camera.source, "title"); assert.equal(camera.category, "cameras"); assert.equal(camera.dailyPriceSek, 250);
  assert.equal(camera.description, "Demo camera available to rent. Please ask about condition, included accessories and pickup arrangements before booking.");
  let calls = 0;
  const fallback = await suggestListing("Demo drill", "photo", categories, { fetch: async () => { calls++; throw new Error("must not call"); } });
  assert.equal(fallback.source, "title"); assert.equal(calls, 0);
});
test("optional vision sends the photo only to the fixed official endpoint and validates output", async () => {
  let sent = false;
  const aiFetch: typeof fetch = async (url, init) => {
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "gpt-4o-mini"); assert.equal(body.max_tokens, 450); assert.equal(body.messages[1].content[1].image_url.detail, "low"); assert.equal(body.messages[1].content[1].image_url.url, "data:image/jpeg;base64,demo");
    assert.match(body.messages[0].content, /Do not add fictional\/demo disclaimers or other boilerplate/);
    sent = true;
    return Response.json({ choices: [{ message: { content: JSON.stringify({ description: "A red demo drill.", category: "tools", dailyPriceSek: 150 }) } }] });
  };
  const result = await suggestListing("Drill", "data:image/jpeg;base64,demo", categories, { apiKey: "test-not-a-key", fetch: aiFetch });
  assert.equal(sent, true); assert.equal(result.source, "vision");
  for (const content of ["not-json", JSON.stringify({ description: "x", category: "made-up", dailyPriceSek: 100 }), JSON.stringify({ description: "x", category: "tools", dailyPriceSek: 10001 })]) {
    const fallback = await suggestListing("Drill", "photo", categories, { apiKey: "test", fetch: async () => Response.json({ choices: [{ message: { content } }] }) });
    assert.equal(fallback.source, "title");
  }
  assert.equal((await suggestListing("Drill", "photo", categories, { apiKey: "test", fetch: async () => new Response("failed", { status: 503 }) })).source, "title");
});
test("vision prompt writes rental copy for a chainsaw in a forest, not a scenery caption", async () => {
  assert.equal(VISION_PROMPT_VERSION, "rental-photo-v3-rental-copy-450-512");
  const draft = { description: "Chainsaw available to rent for cutting wood. Review the item and agree pickup arrangements with the owner.", category: "tools", dailyPriceSek: 150 };
  let calls = 0;
  const result = await suggestListing("Chainsaw photographed in a forest", "data:image/jpeg;base64,fixture-not-sent", categories, { apiKey: "mock-not-a-real-key", fetch: async (_url, init) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    const prompt = body.messages[0].content;
    assert.match(prompt, /RENTAL-LISTING description/);
    assert.match(prompt, /not an image caption/);
    assert.match(prompt, /Identify the rentable item and a reasonable use/);
    assert.match(prompt, /Ignore the background, people and scenery/);
    assert.match(prompt, /do not invent condition, power, model, brand, included accessories/);
    assert.equal(body.model, "gpt-4o-mini"); assert.equal(body.max_tokens, 450);
    return Response.json({ choices: [{ message: { content: JSON.stringify(draft) } }] });
  } });
  assert.equal(calls, 1); assert.deepEqual(result, { ...draft, source: "vision" });
});
test("router only consumes its own exact routes; session and origin checks precede photo parsing", async () => {
  const pool = { query: () => { throw new Error("Unexpected DB access"); } } as unknown as pg.Pool;
  const app = express(); app.use("/v1", createListingCreationRouter({ pool }));
  app.post("/v1/other", express.json({ limit: "2mb" }), (req, res) => res.json({ length: req.body.large.length }));
  assert.equal((await request(app).post("/v1/other").send({ large: "a".repeat(1400000) })).body.length, 1400000);
  assert.equal((await request(app).post("/v1/listings").set("Content-Type", "application/json").send("{bad")).status, 401);
  assert.equal((await request(app).post("/v1/listings/suggestions").send({})).status, 401);
  assert.equal((await request(app).post("/v1/listings").set("Origin", "https://evil.example").send({})).status, 403);
  assert.equal((await request(app).get("/v1/listings/not-uuid/photo")).status, 404);
  for (const index of ["-1", "5", "1.5", "00", "bad"]) assert.equal((await request(app).get(`/v1/listings/00000000-0000-4000-8000-000000000001/photos/${index}`)).status, 404);
});
test("publish validation rejects owner injection and invalid limits", () => {
  const valid = { title: "Demo drill", photoDataUrl: "x", description: "Demo only", category: "tools", city: "Stockholm", dailyPriceSek: 100, requestId: "00000000-0000-4000-8000-000000000001" };
  assert.equal(listingPublishSchema.safeParse(valid).success, true);
  const { photoDataUrl, ...details } = valid;
  assert.equal(listingPublishSchema.safeParse({ ...details, photoDataUrls: [photoDataUrl] }).success, true);
  assert.equal(listingPublishSchema.safeParse({ ...details, photoDataUrls: Array(5).fill(photoDataUrl) }).success, true);
  for (const invalid of [details, { ...details, photoDataUrls: [] }, { ...details, photoDataUrls: Array(6).fill(photoDataUrl) }, { ...valid, photoDataUrls: [photoDataUrl] }, { ...details, photoDataUrls: ["x".repeat(1_400_001)] }]) assert.equal(listingPublishSchema.safeParse(invalid).success, false);
  assert.equal(listingPublishSchema.safeParse({ ...valid, suggestionReceipt: valid.requestId }).success, true);
  for (const patch of [{ listingSource: "mock" }, { descriptionOrigin: "ai" }, { suggestionReceipt: "forged" }, { ownerId: "other" }, { title: "x".repeat(161) }, { description: "x".repeat(2001) }, { city: "x".repeat(101) }, { dailyPriceSek: 1.5 }, { dailyPriceSek: 10001 }, { dailyPriceSek: 0 }, { requestId: "bad" }]) assert.equal(listingPublishSchema.safeParse({ ...valid, ...patch }).success, false);
});
