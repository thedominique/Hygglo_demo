import assert from "node:assert/strict";
import { test } from "node:test";
import { photoDimensions, prepareListingPhoto, prepareListingPhotos } from "../components/create-listing-photo";
import { acceptSuggestedCity, addDays, applyLocationCity, buildPublishInput, editCity, initialCityState, suggestCity, validateAvailability } from "../components/create-listing-form";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  if (url.endsWith("/session-provider.tsx")) return { format: "module", shortCircuit: true, source: "export function useSession() { return globalThis.__listingTestSession; }" };
  if (url.endsWith("/location-provider.tsx")) return { format: "module", shortCircuit: true, source: "export function useLocation() { return globalThis.__listingTestLocation ?? { coords: null, status: 'idle', error: null, requestLocation: async () => {} }; }" };
  if (url.includes("/next/navigation")) return { format: "module", shortCircuit: true, source: "export function useRouter() { return { refresh() {}, replace() {} }; }" };
  return nextLoad(url, context);
} });
const { CreateListing } = await import("../components/create-listing");
const renderListing = (session: object) => {
  Reflect.set(globalThis, "__listingTestSession", session);
  try { return renderToStaticMarkup(createElement(CreateListing, { categories: [{ slug: "tools", name: "Tools" }] })); }
  finally { Reflect.deleteProperty(globalThis, "__listingTestSession"); }
};

test("listing starts with one question, accessible custom photo tiles and three-step progress", () => {
  const html = renderListing({ user: { id: "fictional" }, loading: false });
  assert.match(html, /aria-label="Listing progress"/);
  assert.match(html, /aria-current="step"/);
  for (const label of ["1. Your item", "2. Description", "3. Review", "01/03", "Next step →", "Choose a photo"]) assert(html.includes(label), label);
  assert.equal((html.match(/<form /g) ?? []).length, 1);
  assert.equal((html.match(/type="file"/g) ?? []).length, 2);
  assert.match(html, /class="visuallyHidden"[^>]+aria-label="Choose listing photos"/);
  assert.match(html, /capture="environment"/);
  assert.match(html, /multiple=""/);
  assert.doesNotMatch(html, /Fictional|photos of people|hd-badge">Fictional/);
  assert.match(html, /About photos and suggestions/);
  assert.match(html, /JPEG, PNG and WebP; HEIC only where your browser can open it/);
  assert.match(html, /optimized JPEG, metadata removed/);
  assert.match(html, /Only the cover photo and title are sent to OpenAI, once, on Next step or Regenerate/);
  assert.doesNotMatch(html, /<details|suggestion details/);
  assert.doesNotMatch(html, /id="listing-description"|Publish demo listing/);
});
test("listing preserves sign-in requirement, return URL and session failure state", () => {
  assert.match(renderListing({ user: null, loading: true }), /aria-busy="true"/);
  const html = renderListing({ user: null, loading: false, error: "Demo session unavailable" });
  assert.match(html, /Demo session unavailable/);
  assert.match(html, /href="\/login\?next=%2Fcreate"/);
  assert.doesNotMatch(html, /<form/);
});

test("photo resize stays within 1200px, preserves aspect ratio and never enlarges", () => {
  assert.deepEqual(photoDimensions(4000, 3000), { width: 1200, height: 900 });
  assert.deepEqual(photoDimensions(3000, 4000), { width: 900, height: 1200 });
  assert.deepEqual(photoDimensions(300, 200), { width: 300, height: 200 });
  for (const [w, h] of [[0, 1], [1, 0], [-1, 10], [NaN, 20], [Infinity, 1]]) assert.throws(() => photoDimensions(w!, h!));
});
test("photo preparation validates files before decoding", async () => {
  await assert.rejects(prepareListingPhoto(new File(["not image"], "demo.txt", { type: "text/plain" })), /Choose an image/);
  await assert.rejects(prepareListingPhoto(new File([new Uint8Array(21 * 1024 * 1024)], "large.jpg", { type: "image/jpeg" })), /under 20 MB/);
});
test("optional gallery rejects more than 5 total photos before decoding and preserves existing photos", async () => {
  const file = new File(["demo"], "fictional.jpg", { type: "image/jpeg" });
  await assert.rejects(prepareListingPhotos(["one", "two", "three", "four"], [file, file]), /up to 5 photos/);
  const existing = ["one", "two"];
  assert.deepEqual(await prepareListingPhotos(existing, []), existing);
  await assert.rejects(prepareListingPhotos(existing, [new File(["bad"], "bad.txt", { type: "text/plain" })]), /Choose an image/);
  assert.deepEqual(existing, ["one", "two"]);
});
test("photo preparation uses fresh canvas JPEG pixels, quality fallback and releases object URLs", async () => {
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const originalCreate = URL.createObjectURL; const originalRevoke = URL.revokeObjectURL;
  let revoked = 0; const qualities: number[] = []; const calls: string[] = [];
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ fillStyle: "", fillRect: () => calls.push("fill"), drawImage: () => calls.push("draw") }),
    toDataURL: (mime: string, quality: number) => {
      assert.equal(mime, "image/jpeg"); qualities.push(quality);
      return `data:image/jpeg;base64,${qualities.length === 1 ? "A".repeat(1_500_000) : "Y2xlYW4="}`;
    },
  };
  class FakeImage { naturalWidth = 4000; naturalHeight = 3000; src = ""; async decode() {} }
  Object.defineProperty(globalThis, "Image", { configurable: true, value: FakeImage });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: (tag: string) => { assert.equal(tag, "canvas"); return canvas; } } });
  URL.createObjectURL = () => "blob:local-test"; URL.revokeObjectURL = () => { revoked++; };
  try {
    const dataUrl = await prepareListingPhoto(new File(["demo"], "fictional.png", { type: "image/png" }));
    assert.equal(dataUrl, "data:image/jpeg;base64,Y2xlYW4="); assert.equal(canvas.width, 1200); assert.equal(canvas.height, 900);
    assert.deepEqual(calls, ["fill", "draw"]); assert.deepEqual(qualities, [0.84, 0.7]); assert.equal(revoked, 1);
    const existing = ["cover-photo"];
    const gallery = await prepareListingPhotos(existing, [new File(["second"], "second.jpg", { type: "image/jpeg" }), new File(["third"], "third.jpg", { type: "image/jpeg" })]);
    assert.deepEqual(gallery, ["cover-photo", dataUrl, dataUrl]); assert.deepEqual(existing, ["cover-photo"]); assert.equal(revoked, 3);
    FakeImage.prototype.decode = async () => { throw new Error("unreadable"); };
    await assert.rejects(prepareListingPhoto(new File(["demo"], "bad.jpg", { type: "image/jpeg" })), /format could not be opened/);
    assert.equal(revoked, 4);
  } finally {
    URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke;
    if (originalImage) Object.defineProperty(globalThis, "Image", originalImage); else Reflect.deleteProperty(globalThis, "Image");
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument); else Reflect.deleteProperty(globalThis, "document");
  }
});

const uppsala = { latitude: 59.86, longitude: 17.64 };
test("city suggestion is approximate, bounded and never defaults", () => {
  assert.equal(suggestCity(uppsala), "Uppsala");
  assert.equal(suggestCity({ latitude: 40.7, longitude: -74 }), null);
  assert.equal(suggestCity({ latitude: 91, longitude: 0 }), null);
  assert.equal(suggestCity(null), null);
  assert.equal(initialCityState.value, "");
});
test("city: granted fills untouched field, manual edits are never overwritten, denied/unchanged are no-ops", () => {
  const granted = applyLocationCity(initialCityState, uppsala);
  assert.equal(granted.value, "Uppsala");
  assert.equal(applyLocationCity(initialCityState, null), initialCityState);
  assert.equal(applyLocationCity(initialCityState, { latitude: 40.7, longitude: -74 }).value, "");
  const typed = editCity(initialCityState, "Visby");
  assert.equal(applyLocationCity(typed, uppsala).value, "Visby");
  const stale = editCity(granted, "Lund");
  assert.equal(applyLocationCity(stale, { latitude: 55.6, longitude: 13 }).value, "Lund");
  const cleared = editCity(granted, "");
  assert.equal(applyLocationCity(cleared, uppsala).value, "");
  assert.equal(applyLocationCity(granted, uppsala), granted);
  assert.equal(acceptSuggestedCity(typed, "Uppsala").value, "Uppsala");
});
test("availability validation", () => {
  const today = "2026-11-28";
  assert.deepEqual(validateAvailability({ mode: "all", from: "2020-01-01", until: "" }, today), { ok: true, payload: {}, summary: "All dates" });
  assert.equal(validateAvailability({ mode: "range", from: today, until: addDays(today, 365) }, today).ok, true);
  for (const [from, until] of [["", ""], [today, ""], ["2026-11-27", "2026-12-01"], ["2026-12-05", "2026-12-01"], [today, addDays(today, 366)], ["2026-02-30", "2026-12-01"], ["x", "y"]]) assert.equal(validateAvailability({ mode: "range", from: from!, until: until! }, today).ok, false, `${from}..${until}`);
  assert.equal(validateAvailability({ mode: "range", from: today, until: today }, today).ok, true);
});
test("publish payload keeps city and dates, omits pair for all dates, blocks invalid", () => {
  const base = { title: "Drill", photos: ["p"], description: "d", category: "tools", city: " Uppsala ", price: "100" };
  const all = buildPublishInput({ ...base, availability: { mode: "all", from: "2026-12-01", until: "" } }, "2026-11-28", "id") as Record<string, unknown>;
  assert.equal(all.city, "Uppsala"); assert(!("availableFrom" in all) && !("availableUntil" in all)); assert.equal(JSON.stringify(all).includes("latitude"), false);
  const range = buildPublishInput({ ...base, availability: { mode: "range", from: "2026-12-01", until: "2026-12-05" } }, "2026-11-28", "id") as Record<string, unknown>;
  assert.equal(range.availableFrom, "2026-12-01"); assert.equal(range.availableUntil, "2026-12-05");
  assert.deepEqual(buildPublishInput({ ...base, city: "  ", availability: { mode: "all", from: "", until: "" } }, "2026-11-28", "id"), { error: "Enter a pickup city." });
  assert("error" in buildPublishInput({ ...base, availability: { mode: "range", from: "2026-12-05", until: "2026-12-01" } }, "2026-11-28", "id"));
});
test("signed-out create page has no fictional boilerplate", () => {
  const html = renderListing({ user: null, loading: false });
  assert.doesNotMatch(html, /fictional|demo listing/i);
});
