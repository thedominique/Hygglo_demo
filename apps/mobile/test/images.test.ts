import assert from "node:assert/strict";
import { test } from "node:test";
import * as images from "../src/lib/images";
import { WEB_BASE_URL, absoluteImageUrl, listingCoverUrl, listingPhotoUrls, nativeListingImages } from "../src/lib/images";

const api = "https://api.example";
const web = "https://web.example";
const upload = "3f0c6a2e-1b7d-4c55-9a8e-2d4b6f8e1a90";

test("uploaded listings use only their real photos, in order, from the API", () => {
  assert.deepEqual(listingPhotoUrls({ id: upload, title: "Drill", category: "tools", hasPhoto: true, photoCount: 3 }, api, web), [0, 1, 2].map((i) => `${api}/v1/listings/${upload}/photos/${i}`));
  const images = nativeListingImages({ id: upload, title: "Drill", category: "tools", hasPhoto: true, photoCount: 1 }, api, web);
  assert.equal(images.illustrative, false);
  assert.equal(images.images[0]!.alt, "Drill — uploaded photo 1");
});

test("uploads without a photo get no guessed image", () => {
  assert.deepEqual(listingPhotoUrls({ id: upload, title: "Camera", category: "photo", hasPhoto: false }, api, web), []);
  assert.equal(listingCoverUrl({ id: upload, title: "Camera", category: "photo" }, api, web), null);
});

test("seeded fixtures map to absolute website demo assets and are illustrative", () => {
  const seeded = nativeListingImages({ id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001", title: "Seed", category: "tools", hasPhoto: false }, api, web);
  assert.equal(seeded.illustrative, true);
  assert.ok(seeded.images.length >= 1);
  for (const image of seeded.images) assert.match(image.uri, /^https:\/\/web\.example\/demo-images\/[a-z0-9-]+\.jpg$/);
  assert.equal(listingCoverUrl({ id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001", title: "Seed", category: "tools" }), seeded.images[0]!.uri.replace(web, WEB_BASE_URL));
});

test("only the two known image paths become URLs", () => {
  assert.equal(absoluteImageUrl("/api/market/listings/x/photos/0", api, web), `${api}/v1/listings/x/photos/0`);
  assert.equal(absoluteImageUrl("/demo-images/a.jpg", api, web), `${web}/demo-images/a.jpg`);
  assert.equal(absoluteImageUrl("https://evil.example/a.jpg", api, web), null);
  assert.equal(WEB_BASE_URL, "https://dominique-hygglo-demo.fly.dev");
});

test("photo status: cached immediate success is never reset to loading", () => {
  const { photoStatus, settlePhoto } = images;
  const uri = "https://web.example/demo-images/tent.jpg";
  assert.equal(photoStatus(null, uri), "loading");
  // onLoad arrives during mount, before any effect: the result sticks for that URI on every later render.
  const settled = settlePhoto(null, uri, "ready", uri);
  assert.equal(photoStatus(settled, uri), "ready");
  assert.equal(photoStatus(settled, uri), "ready");
  assert.equal(settlePhoto(settled, uri, "ready", uri), settled, "repeat load keeps the same state object");
});

test("photo status: a stale callback before the new URI settles is ignored", () => {
  const { photoStatus, settlePhoto } = images;
  const first = settlePhoto(null, "a", "ready", "a");
  assert.equal(photoStatus(first, "b"), "loading");
  const stale = settlePhoto(first, "a", "ready", "b");
  assert.equal(stale, first);
  assert.equal(photoStatus(stale, "b"), "loading");
  assert.equal(photoStatus(settlePhoto(stale, "b", "ready", "b"), "b"), "ready");
});

test("photo status: a late load or error from the old URI after the new one settled keeps it ready", () => {
  const { photoStatus, settlePhoto } = images;
  const ready = settlePhoto(settlePhoto(null, "a", "ready", "a"), "b", "ready", "b");
  for (const status of ["ready", "error"] as const) {
    const late = settlePhoto(ready, "a", status, "b");
    assert.equal(late, ready);
    assert.equal(photoStatus(late, "b"), "ready");
  }
  const failed = settlePhoto(null, "b", "error", "b");
  assert.equal(photoStatus(settlePhoto(failed, "a", "ready", "b"), "b"), "error");
});

test("photo status: errors show the error panel and no image is never a skeleton", () => {
  const { photoStatus, settlePhoto } = images;
  assert.equal(photoStatus(settlePhoto(null, "a", "error", "a"), "a"), "error");
  assert.equal(photoStatus(null, null), "error");
  assert.equal(photoStatus(settlePhoto(null, "a", "error", "a"), "b"), "loading");
  assert.equal(settlePhoto(null, "a", "ready", null), null, "no image on screen: nothing settles");
});

test("ListingPhoto derives its status in render and has no post-mount reset effect", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/components.tsx", import.meta.url), "utf8");
  const photo = source.slice(source.indexOf("export function ListingPhoto"), source.indexOf("export function ListingCard"));
  assert.match(photo, /photoStatus\(settled, uri\)/);
  assert.doesNotMatch(photo, /useEffect/);
  assert.match(photo, /settlePhoto\(current, image\.uri, "ready", uriRef\.current\)/);
  assert.match(photo, /settlePhoto\(current, image\.uri, "error", uriRef\.current\)/);
  assert.match(photo, /uriRef\.current = uri;/);
});
