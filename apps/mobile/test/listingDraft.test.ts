import test from "node:test";
import assert from "node:assert/strict";
import {
  addPhotos, applySuggestion, assetProblem, base64Bytes, buildEditPayload, buildPublishPayload, classifyWriteFailure, draftBasis, draftHasContent,
  editDraftFrom, emptyDraft, jpegDataUrl, makeCover, MAX_PHOTO_BYTES, movePhoto, parseEditableListing, parseStoredDraft, parseSuggestion, PhotoProblem,
  planNextStep, regenerateNeedsConfirm, removePhotoAt, resizeTarget, sameAccount, serializeDraft, suggestCity, suggestionRequest, suggestionSourceLabel,
  validateAvailability, type CreateDraft, type DraftPhoto,
} from "../src/lib/listingDraft";

const categories = [{ slug: "tools", name: "Tools" }, { slug: "outdoor", name: "Outdoor" }];
const today = "2026-11-28";
const RID = "11111111-2222-4333-8444-555555555555";
const RECEIPT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const jpeg = (extra = "") => `/9j/4AAQ${extra}`;
const photo = (id: string): DraftPhoto => ({ id, dataUrl: `data:image/jpeg;base64,${jpeg()}`, uri: `file:///cache/${id}.jpg`, width: 1200, height: 900 });
const draft = (patch: Partial<CreateDraft> = {}): CreateDraft => ({ ...emptyDraft("user-1", { city: "Uppsala" }), title: "Cordless drill", photos: [photo("a"), photo("b")], ...patch });
const suggestion = { description: "A strong drill.", category: "tools", dailyPriceSek: 120, source: "vision" as const, suggestionReceipt: RECEIPT };

test("photo order: move, make cover and remove keep every photo exactly once", () => {
  const p = ["a", "b", "c", "d"];
  assert.deepEqual(movePhoto(p, 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(movePhoto(p, 3, 0), ["d", "a", "b", "c"]);
  assert.deepEqual(makeCover(p, 2), ["c", "a", "b", "d"]);
  assert.deepEqual(movePhoto(p, 0, 9), p, "out of range is a no-op");
  assert.deepEqual(movePhoto(p, -1, 0), p);
  assert.deepEqual(removePhotoAt(p, 1), ["a", "c", "d"]);
  assert.notEqual(movePhoto(p, 1, 1), p, "always returns a copy");
});

test("photo count is capped at five and never silently truncated", () => {
  assert.deepEqual(addPhotos([1, 2], [3, 4, 5]), [1, 2, 3, 4, 5]);
  assert.throws(() => addPhotos([1, 2, 3, 4], [5, 6]), PhotoProblem);
});

test("photo size: resize never enlarges and bounds the longest edge to 1200", () => {
  assert.equal(resizeTarget(800, 600), null);
  assert.equal(resizeTarget(1200, 1200), null);
  assert.deepEqual(resizeTarget(4032, 3024), { width: 1200, height: 900 });
  assert.deepEqual(resizeTarget(3000, 4000), { width: 900, height: 1200 });
  assert.deepEqual(resizeTarget(12000, 10), { width: 1200, height: 1 });
  assert.throws(() => resizeTarget(0, 10), PhotoProblem);
});

test("photo type: only real JPEG base64 within 1 MiB becomes a data URL", () => {
  assert.equal(jpegDataUrl(jpeg()), `data:image/jpeg;base64,${jpeg()}`);
  assert.equal(jpegDataUrl(` ${jpeg()}\n`), `data:image/jpeg;base64,${jpeg()}`, "whitespace stripped");
  assert.throws(() => jpegDataUrl("iVBORw0KGgo="), PhotoProblem, "PNG magic refused");
  assert.throws(() => jpegDataUrl("/9j/<script>"), PhotoProblem, "non-base64 refused");
  assert.throws(() => jpegDataUrl(""), PhotoProblem);
  const big = `/9j/${"A".repeat(Math.ceil((MAX_PHOTO_BYTES + 3) * 4 / 3 / 4) * 4 - 4)}`;
  assert.ok(base64Bytes(big) > MAX_PHOTO_BYTES);
  assert.equal(jpegDataUrl(big), null, "too large asks for lower quality");
  assert.equal(base64Bytes("QUJD"), 3);
  assert.equal(base64Bytes("QUI="), 2);
});

test("picked assets are screened for type, file size and pixel count", () => {
  assert.equal(assetProblem({ type: "image", mimeType: "image/heic", fileSize: 3_000_000, width: 4032, height: 3024 }), null);
  assert.match(assetProblem({ type: "video" }) ?? "", /not a video/);
  assert.match(assetProblem({ mimeType: "image/gif" }) ?? "", /not supported/);
  assert.match(assetProblem({ fileSize: 25 * 1024 * 1024 }) ?? "", /20 MB/);
  assert.match(assetProblem({ width: 6000, height: 4000 }) ?? "", /16 megapixels/);
});

test("AI is never planned by edits: only Next step decides, reorder keeps the cached draft", () => {
  const fresh = draft();
  assert.equal(planNextStep(fresh), "request");
  const suggested = applySuggestion(fresh, suggestion);
  assert.equal(planNextStep(suggested), "reuse");
  assert.equal(suggested.suggestion?.receipt, RECEIPT);
  assert.equal(suggested.suggestion?.source, "vision");
  const reordered = { ...suggested, photos: makeCover(suggested.photos, 1) };
  assert.equal(draftBasis(reordered), draftBasis(suggested), "reorder/cover does not invalidate");
  assert.equal(planNextStep(reordered), "reuse");
  assert.equal(planNextStep({ ...suggested, title: "Cordless drill " }), "reuse", "whitespace-only title change");
  assert.equal(planNextStep({ ...suggested, title: "Hammer drill" }), "request", "title change invalidates untouched draft");
  assert.equal(planNextStep({ ...suggested, photos: [photo("a"), photo("c")] }), "request", "replaced photo invalidates");
  assert.equal(planNextStep({ ...suggested, photos: [photo("a")] }), "request", "removed photo invalidates");
});

test("an owner-edited draft is never silently replaced", () => {
  const edited = { ...applySuggestion(draft(), suggestion), description: "My own words." };
  assert.equal(regenerateNeedsConfirm(edited), true);
  assert.equal(planNextStep({ ...edited, title: "Hammer drill" }), "reuse-stale");
  const priced = { ...applySuggestion(draft(), suggestion), price: "90" };
  assert.equal(regenerateNeedsConfirm(priced), true);
  assert.equal(regenerateNeedsConfirm(applySuggestion(draft(), suggestion)), false);
});

test("suggestion request sends only the title and the current cover", () => {
  const body = suggestionRequest(draft({ title: "  Drill  ", photos: [photo("b"), photo("a")] }));
  assert.deepEqual(body, { title: "Drill", photoDataUrls: [photo("b").dataUrl] });
  assert.throws(() => suggestionRequest(draft({ photos: [] })), /photo/);
  assert.throws(() => suggestionRequest(draft({ title: " " })), /title/);
});

test("suggestion responses are parsed strictly and labelled truthfully", () => {
  assert.deepEqual(parseSuggestion(suggestion, categories), suggestion);
  const titleOnly = parseSuggestion({ ...suggestion, source: "title", suggestionReceipt: undefined }, categories);
  assert.equal(titleOnly.source, "title");
  assert.equal("suggestionReceipt" in titleOnly, false);
  assert.match(suggestionSourceLabel("title"), /title only; photo analysis was not used/);
  assert.match(suggestionSourceLabel("vision"), /cover photo/);
  for (const bad of [null, { ...suggestion, source: "mock" }, { ...suggestion, category: "cars" }, { ...suggestion, dailyPriceSek: 0 }, { ...suggestion, dailyPriceSek: 1.5 }, { ...suggestion, description: "" }, { ...suggestion, suggestionReceipt: "nope" }]) {
    assert.throws(() => parseSuggestion(bad, categories));
  }
});

test("publish payload is validated and keeps the canonical receipt", () => {
  const ready = applySuggestion(draft(), suggestion);
  const payload = buildPublishPayload({ ...ready, description: " A strong drill, edited. " }, categories, today, RID);
  assert.deepEqual(payload, {
    title: "Cordless drill", photoDataUrls: [photo("a").dataUrl, photo("b").dataUrl], description: "A strong drill, edited.", category: "tools", city: "Uppsala",
    dailyPriceSek: 120, requestId: RID, suggestionReceipt: RECEIPT,
  });
  const noAi = buildPublishPayload({ ...draft(), description: "Hand written", category: "outdoor", price: "50" }, categories, today, RID);
  assert.equal("suggestionReceipt" in noAi, false, "no receipt is invented");
  const ranged = buildPublishPayload({ ...ready, mode: "range", from: "2026-12-01", until: "2026-12-10" }, categories, today, RID);
  assert.equal((ranged as { availableFrom?: string }).availableFrom, "2026-12-01");
  const cases: [Partial<CreateDraft>, RegExp][] = [
    [{ price: "0" }, /1–10000/], [{ price: "10001" }, /1–10000/], [{ price: "12.5" }, /whole/], [{ category: "cars" }, /category/],
    [{ city: "" }, /city/], [{ description: "x".repeat(2001) }, /2000/], [{ photos: [] }, /photo/], [{ title: "x".repeat(161) }, /160/],
    [{ mode: "range", from: "2026-11-01", until: "2026-12-01" }, /past/], [{ mode: "range", from: "2026-12-05", until: "2026-12-01" }, /on or after/],
  ];
  for (const [patch, error] of cases) assert.match((buildPublishPayload({ ...ready, ...patch }, categories, today, RID) as { error: string }).error, error);
  assert.match((buildPublishPayload(ready, categories, today, "not-a-uuid") as { error: string }).error, /request/);
});

test("availability stays within 365 days and all-dates sends no window", () => {
  assert.deepEqual(validateAvailability({ mode: "all", from: "x", until: "y" }, today), { ok: true, payload: {}, summary: "All dates" });
  assert.equal(validateAvailability({ mode: "range", from: "2026-11-28", until: "2027-11-28" }, today).ok, true);
  assert.equal(validateAvailability({ mode: "range", from: "2026-11-28", until: "2027-11-29" }, today).ok, false);
  assert.equal(validateAvailability({ mode: "range", from: "2026-02-30", until: "2026-12-01" }, today).ok, false);
});

test("write failures: only definite rejections start a fresh request", () => {
  assert.equal(classifyWriteFailure(0), "retry-same");
  assert.equal(classifyWriteFailure(503), "retry-same");
  assert.equal(classifyWriteFailure(413), "fresh");
  assert.equal(classifyWriteFailure(429), "fresh");
  assert.equal(classifyWriteFailure(409), "conflict");
  assert.equal(classifyWriteFailure(401), "signed-out");
});

test("stale account: a draft belongs to its owner only", () => {
  assert.equal(sameAccount("user-1", "user-1"), true);
  assert.equal(sameAccount("user-1", "user-2"), false);
  assert.equal(sameAccount("user-1", undefined), false);
  const stored = serializeDraft(applySuggestion(draft(), suggestion), 2);
  assert.equal(stored.includes("base64"), false, "photo bytes are never persisted");
  const restored = parseStoredDraft(stored, "user-1");
  assert.equal(restored?.step, 2);
  assert.equal(restored?.suggestion?.receipt, RECEIPT);
  assert.deepEqual(restored?.photos.map((p) => p.id), ["a", "b"]);
  assert.equal(parseStoredDraft(stored, "user-2"), null, "another account never sees it");
  assert.equal(parseStoredDraft("{bad json", "user-1"), null);
  assert.equal(parseStoredDraft(stored.replace("file:///cache/a.jpg", "https://evil.example/a.jpg"), "user-1"), null, "only local files");
  assert.equal(draftHasContent(emptyDraft("user-1")), false);
  assert.equal(draftHasContent({ ...emptyDraft("user-1"), title: "x" }), true);
});

test("city suggestion is the nearest demo city within range, coordinates are not kept", () => {
  assert.equal(suggestCity({ latitude: 59.33, longitude: 18.06 }), "Stockholm");
  assert.equal(suggestCity({ latitude: 59.85, longitude: 17.6 }), "Uppsala");
  assert.equal(suggestCity({ latitude: 48.85, longitude: 2.35 }), null, "Paris is out of range");
  assert.equal(suggestCity({ latitude: Number.NaN, longitude: 0 }), null);
});

const editable = { id: "l1", title: "Drill", description: "Strong", category: "tools", city: "Malmö", dailyPriceSek: 80, revision: 3, owner: { id: "user-1", name: "A" }, availableFrom: "2026-11-01", availableUntil: "2026-12-31", photoCount: 3 };

test("edit: owner-only, revision preserved, photos untouched unless replaced", () => {
  assert.throws(() => parseEditableListing(editable, "l1", "user-2"), /owner/);
  assert.throws(() => parseEditableListing({ ...editable, revision: 0 }, "l1", "user-1"));
  assert.throws(() => parseEditableListing(editable, "other", "user-1"));
  const listing = parseEditableListing(editable, "l1", "user-1");
  assert.equal(listing.photoCount, 3);
  const form = editDraftFrom(listing);
  assert.equal(form.mode, "range");
  const keep = buildEditPayload(form, listing, null, categories, today, RID);
  assert.deepEqual(keep, { title: "Drill", description: "Strong", category: "tools", city: "Malmö", dailyPriceSek: 80, availableFrom: "2026-11-01", availableUntil: "2026-12-31", expectedRevision: 3, requestId: RID });
  assert.equal("photoDataUrls" in keep, false, "existing gallery and order kept server-side");
  const replaced = buildEditPayload(form, listing, [photo("b"), photo("a")], categories, today, RID) as { photoDataUrls: string[] };
  assert.deepEqual(replaced.photoDataUrls, [photo("b").dataUrl, photo("a").dataUrl]);
  assert.match((buildEditPayload(form, listing, [], categories, today, RID) as { error: string }).error, /1–5/);
  const all = buildEditPayload({ ...form, mode: "all" }, listing, null, categories, today, RID) as { availableFrom: null };
  assert.equal(all.availableFrom, null, "clearing the window is explicit");
  assert.match((buildEditPayload({ ...form, from: "2026-10-01" }, listing, null, categories, today, RID) as { error: string }).error, /past/);
});

test("screen wiring: AI is requested only from Next step and Regenerate, never from edits", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const source: string = readFileSync(fileURLToPath(String(new URL("../src/CreateListingScreen.tsx", import.meta.url))), "utf8");
  assert.equal(source.match(/\/listings\/suggestions/g)?.length, 1, "one suggestions call site");
  const calls = [...source.matchAll(/requestSuggestion\(/g)].length;
  assert.equal(calls, 3, "definition + Next step + Regenerate");
  const body = (name: string) => source.slice(source.indexOf(`function ${name}`), source.indexOf("\n  }\n", source.indexOf(`function ${name}`)));
  assert.match(body("nextFromItem"), /requestSuggestion\(draft\)/);
  assert.match(body("regenerate"), /requestSuggestion\(draft\)/);
  const update = source.split("\n").find((line: string) => line.includes("const update = useCallback"));
  assert.ok(update, "draft update handler exists");
  assert.doesNotMatch(update, /requestSuggestion|marketRequest/);
  assert.doesNotMatch(source.slice(source.indexOf("function PhotoManager"), source.indexOf("function AutoGrowField")), /requestSuggestion|suggestions/, "photo add/reorder never drafts");
  assert.doesNotMatch(source, /WebView|Linking\.openURL/, "native photo UI, no browser redirect");
});
