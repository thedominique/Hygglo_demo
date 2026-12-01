// Pure, platform-free create/edit listing helpers. Mirrors the web create flow
// (apps/web/components/create-listing*.ts) and the API contract in
// apps/api/src/listingCreation*.ts / listingEdit.ts. No React Native imports here,
// so node:test can exercise every rule.

export const MAX_LISTING_PHOTOS = 5;
/** Server limit for one decoded photo (apps/api/src/listingCreationPhoto.ts). */
export const MAX_PHOTO_BYTES = 1_048_576;
/** Longest edge after resizing; the server resizes to the same bound. */
export const MAX_PHOTO_EDGE = 1200;
/** Originals above this are refused before decoding to bound memory. */
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
/** The server refuses sources above 16 megapixels. */
export const MAX_SOURCE_PIXELS = 16_000_000;
export const JPEG_QUALITIES = [0.84, 0.7, 0.55] as const;
export const MAX_TITLE = 160;
export const MAX_DESCRIPTION = 2000;
export const MAX_CITY = 100;
export const MIN_PRICE = 1;
export const MAX_PRICE = 10_000;
export const MAX_AVAILABILITY_DAYS = 365;

export class PhotoProblem extends Error {
  constructor(message: string) { super(message); this.name = "PhotoProblem"; }
}

/** One prepared photo: a sanitized JPEG data URL plus its local cache file for draft restore. */
export type DraftPhoto = { id: string; dataUrl: string; uri: string; width: number; height: number; sha256?: string };

// ---------- photos ----------

export type PickedAsset = { type?: string | null; mimeType?: string | null; fileSize?: number | null; width?: number | null; height?: number | null };
const ACCEPTED_MIME = /^image\/(jpeg|jpg|png|webp|heic|heif)$/i;

/** Rejects non-images, oversized files and absurd dimensions before any decoding. Returns a user-facing problem or null. */
export function assetProblem(asset: PickedAsset): string | null {
  if (asset.type && asset.type !== "image") return "Choose a photo, not a video.";
  if (asset.mimeType && !ACCEPTED_MIME.test(asset.mimeType)) return "This file type is not supported. Choose a JPEG, PNG, WebP or HEIC photo.";
  if (typeof asset.fileSize === "number" && asset.fileSize > MAX_SOURCE_BYTES) return "Choose a photo under 20 MB.";
  const { width, height } = asset;
  if (typeof width === "number" && typeof height === "number" && width > 0 && height > 0 && width * height > MAX_SOURCE_PIXELS) {
    return "This photo is larger than 16 megapixels. Choose a smaller photo.";
  }
  return null;
}

/** Resize target keeping aspect ratio, or null when the image already fits (never enlarges). */
export function resizeTarget(width: number, height: number, maxEdge = MAX_PHOTO_EDGE): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw new PhotoProblem("This photo has invalid dimensions.");
  const ratio = Math.min(1, maxEdge / Math.max(width, height));
  if (ratio === 1) return null;
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
}

/** Decoded byte length of unpadded/padded standard base64. */
export function base64Bytes(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor(base64.length * 3 / 4) - padding;
}

/**
 * Turns a manipulator base64 result into the exact data URL the API accepts:
 * standard base64, real JPEG magic bytes ("/9j/" = FF D8 FF), at most 1 MiB decoded.
 * Returns null when it is simply too large (caller retries with lower quality).
 */
export function jpegDataUrl(base64: string | null | undefined): string | null {
  const clean = (base64 ?? "").replace(/\s+/g, "");
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) throw new PhotoProblem("This photo could not be encoded. Try another photo.");
  if (!clean.startsWith("/9j/")) throw new PhotoProblem("This photo could not be converted to JPEG. Try another photo.");
  if (base64Bytes(clean) > MAX_PHOTO_BYTES) return null;
  return `data:image/jpeg;base64,${clean}`;
}

export function remainingSlots(count: number): number { return Math.max(0, MAX_LISTING_PHOTOS - count); }

/** Appends while enforcing the 5-photo cap; never silently drops: throws when too many. */
export function addPhotos<T>(current: readonly T[], added: readonly T[]): T[] {
  if (current.length + added.length > MAX_LISTING_PHOTOS) throw new PhotoProblem("Choose up to 5 photos in total. Remove a photo before adding another.");
  return [...current, ...added];
}
/** Moves the photo at `from` to `to`; index 0 is the cover. Out-of-range moves return an unchanged copy. */
export function movePhoto<T>(photos: readonly T[], from: number, to: number): T[] {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= photos.length || to >= photos.length || from === to) return photos.slice();
  const next = photos.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}
export const makeCover = <T>(photos: readonly T[], index: number): T[] => movePhoto(photos, index, 0);
export const removePhotoAt = <T>(photos: readonly T[], index: number): T[] => photos.filter((_p, i) => i !== index);
export const replacePhotoAt = <T>(photos: readonly T[], index: number, photo: T): T[] => photos.map((p, i) => i === index ? photo : p);

// ---------- dates ----------

export function todayUtc(now = new Date()): string { return now.toISOString().slice(0, 10); }
function parseIso(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}
export const isIsoDate = (value: string) => parseIso(value) !== null;
export function addDays(iso: string, days: number): string {
  const date = parseIso(iso);
  if (!date) throw new Error("Invalid date");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
export type AvailabilityMode = "all" | "range";
export type AvailabilityInput = { mode: AvailabilityMode; from: string; until: string };
export type AvailabilityResult =
  | { ok: true; payload: { availableFrom: string; availableUntil: string } | Record<string, never>; summary: string }
  | { ok: false; error: string };
/** `earliest` lets an edit keep an existing start date that is already in the past. */
export function validateAvailability(input: AvailabilityInput, today: string, earliest = today): AvailabilityResult {
  if (input.mode === "all") return { ok: true, payload: {}, summary: "All dates" };
  const max = addDays(today, MAX_AVAILABILITY_DAYS);
  if (!input.from || !input.until) return { ok: false, error: "Choose both an available-from and an available-until date, or select All dates." };
  if (!parseIso(input.from) || !parseIso(input.until)) return { ok: false, error: "Enter valid dates as YYYY-MM-DD." };
  if (input.from < earliest || input.until < today) return { ok: false, error: "Availability dates cannot be in the past." };
  if (input.until < input.from) return { ok: false, error: "Available until must be on or after available from." };
  if (input.from > max || input.until > max) return { ok: false, error: `Availability can be set up to ${MAX_AVAILABILITY_DAYS} days ahead (${max}).` };
  return { ok: true, payload: { availableFrom: input.from, availableUntil: input.until }, summary: `${input.from} to ${input.until} (both days included)` };
}

// ---------- city ----------

type Coordinates = { latitude: number; longitude: number };
/** Fictional catalogue city centres (same as apps/web/lib/catalogue-search.ts), not owner addresses. */
export const CITY_CENTRES: Record<string, Coordinates> = {
  Stockholm: { latitude: 59.3293, longitude: 18.0686 },
  Göteborg: { latitude: 57.7089, longitude: 11.9746 },
  Karlstad: { latitude: 59.3793, longitude: 13.5036 },
  Malmö: { latitude: 55.605, longitude: 13.0038 },
  Uppsala: { latitude: 59.8586, longitude: 17.6389 },
  Östersund: { latitude: 63.1792, longitude: 14.6357 },
};
export const MAX_CITY_SUGGESTION_KM = 120;
function distanceKm(from: Coordinates, to: Coordinates): number {
  const r = (d: number) => d * Math.PI / 180;
  const dLat = r(to.latitude - from.latitude), dLon = r(to.longitude - from.longitude);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(r(from.latitude)) * Math.cos(r(to.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(Math.min(1, a)), Math.sqrt(Math.max(0, 1 - a)));
}
/** Nearest known demo city within 120 km, else null. Coordinates are never stored or sent. */
export function suggestCity(coords: Coordinates | null | undefined): string | null {
  if (!coords || !Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude) || Math.abs(coords.latitude) > 90 || Math.abs(coords.longitude) > 180) return null;
  let best: { city: string; km: number } | null = null;
  for (const [city, centre] of Object.entries(CITY_CENTRES)) {
    const km = distanceKm(coords, centre);
    if (!best || km < best.km) best = { city, km };
  }
  return best && best.km <= MAX_CITY_SUGGESTION_KM ? best.city : null;
}
export function cityError(city: string): string | null {
  const value = city.trim();
  return !value ? "Enter a pickup city." : value.length > MAX_CITY ? `Pickup city must be ${MAX_CITY} characters or fewer.` : null;
}

// ---------- fields ----------

export type CategoryOption = { slug: string; name: string };
export function titleError(title: string): string | null {
  const value = title.trim();
  return !value ? "Enter a title." : value.length > MAX_TITLE ? `Title must be ${MAX_TITLE} characters or fewer.` : null;
}
export function descriptionError(description: string): string | null {
  const value = description.trim();
  return !value ? "Enter a description." : value.length > MAX_DESCRIPTION ? `Description must be ${MAX_DESCRIPTION} characters or fewer.` : null;
}
/** Whole SEK 1–10000 per day. Returns the integer or an error. */
export function parsePrice(raw: string): { ok: true; value: number } | { ok: false; error: string } {
  const value = raw.trim();
  if (!/^\d+$/.test(value)) return { ok: false, error: `Enter a whole daily price from ${MIN_PRICE} to ${MAX_PRICE} SEK.` };
  const price = Number(value);
  return price >= MIN_PRICE && price <= MAX_PRICE ? { ok: true, value: price } : { ok: false, error: `Daily price must be ${MIN_PRICE}–${MAX_PRICE} SEK.` };
}
export function categoryError(category: string, categories: readonly CategoryOption[]): string | null {
  return categories.some((item) => item.slug === category) ? null : "Choose a category.";
}

// ---------- AI suggestion ----------

export type SuggestionSource = "title" | "vision";
export type Suggestion = { description: string; category: string; dailyPriceSek: number; source: SuggestionSource; suggestionReceipt?: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Strictly reads a /listings/suggestions response. Unknown sources, categories or prices are rejected, never guessed. */
export function parseSuggestion(raw: unknown, categories: readonly CategoryOption[]): Suggestion {
  const value = raw as Partial<Record<keyof Suggestion, unknown>> | null;
  const fail = () => { throw new Error("The suggestion could not be read. Try Regenerate, or write the description yourself."); };
  if (!value || typeof value !== "object") return fail();
  const { description, category, dailyPriceSek, source, suggestionReceipt } = value;
  if (source !== "title" && source !== "vision") return fail();
  if (typeof description !== "string" || !description.trim() || description.length > MAX_DESCRIPTION) return fail();
  if (typeof category !== "string" || !categories.some((item) => item.slug === category)) return fail();
  if (typeof dailyPriceSek !== "number" || !Number.isInteger(dailyPriceSek) || dailyPriceSek < MIN_PRICE || dailyPriceSek > MAX_PRICE) return fail();
  if (suggestionReceipt !== undefined && (typeof suggestionReceipt !== "string" || !UUID.test(suggestionReceipt))) return fail();
  return { description, category, dailyPriceSek, source, ...(suggestionReceipt ? { suggestionReceipt } : {}) };
}
/** Truthful provenance copy for the review/description step. */
export function suggestionSourceLabel(source: SuggestionSource): string {
  return source === "vision"
    ? "Drafted from your title and cover photo. Review it; the price is only an estimate."
    : "Drafted from your title only; photo analysis was not used this time. Review it; the price is only an estimate.";
}

/** The draft that came back from the server, and what it was based on. */
export type SuggestionRecord = { source: SuggestionSource; receipt?: string; basis: string; description: string; category: string; dailyPriceSek: number };

/**
 * What a suggestion is "based on": the trimmed title plus the SET of photos.
 * Reordering or choosing another cover keeps the basis (no new AI call, as on web);
 * editing the title or adding/removing/replacing a photo changes it.
 */
export function suggestionBasis(title: string, photoIds: readonly string[]): string {
  return `${title.trim()}\u0000${[...photoIds].sort().join(",")}`;
}

export type CreateDraft = {
  ownerId: string;
  title: string;
  photos: DraftPhoto[];
  description: string;
  category: string;
  price: string;
  city: string;
  cityEdited: boolean;
  mode: AvailabilityMode;
  from: string;
  until: string;
  suggestion: SuggestionRecord | null;
};
export function emptyDraft(ownerId: string, defaults: { category?: string; city?: string } = {}): CreateDraft {
  return { ownerId, title: "", photos: [], description: "", category: defaults.category ?? "", price: "100", city: defaults.city ?? "", cityEdited: false, mode: "all", from: "", until: "", suggestion: null };
}
export const draftBasis = (draft: Pick<CreateDraft, "title" | "photos">) => suggestionBasis(draft.title, draft.photos.map((p) => p.id));
/** The owner changed the generated description (or category/price) by hand. */
export function draftEdited(draft: CreateDraft): boolean {
  const s = draft.suggestion;
  return !!s && (draft.description !== s.description || draft.category !== s.category || draft.price !== String(s.dailyPriceSek));
}
export type NextStepPlan = "request" | "reuse" | "reuse-stale";
/**
 * Pressing Next step on step 1. AI is only ever requested from this explicit press or Regenerate.
 * - no suggestion yet → request
 * - same title and photo set → reuse (keeps the cached receipt/source, spends no quota)
 * - changed, but the owner already edited the draft → reuse-stale: keep their text and say so
 * - changed and untouched → request a fresh draft
 */
export function planNextStep(draft: CreateDraft): NextStepPlan {
  if (!draft.suggestion) return "request";
  if (draft.suggestion.basis === draftBasis(draft)) return "reuse";
  return draftEdited(draft) ? "reuse-stale" : "request";
}
/** Regenerate over hand edits must be confirmed by the owner first. */
export const regenerateNeedsConfirm = (draft: CreateDraft) => draftEdited(draft);
export function applySuggestion(draft: CreateDraft, suggestion: Suggestion, basis = draftBasis(draft)): CreateDraft {
  return {
    ...draft, description: suggestion.description, category: suggestion.category, price: String(suggestion.dailyPriceSek),
    suggestion: { source: suggestion.source, ...(suggestion.suggestionReceipt ? { receipt: suggestion.suggestionReceipt } : {}), basis, description: suggestion.description, category: suggestion.category, dailyPriceSek: suggestion.dailyPriceSek },
  };
}
/** Request body for /listings/suggestions: the title and only the current cover photo. */
export function suggestionRequest(draft: Pick<CreateDraft, "title" | "photos">): { title: string; photoDataUrls: [string] } {
  const problem = titleError(draft.title);
  if (problem) throw new Error(problem);
  const cover = draft.photos[0];
  if (!cover) throw new Error("Add at least one photo.");
  return { title: draft.title.trim(), photoDataUrls: [cover.dataUrl] };
}

export function step1Error(draft: CreateDraft): string | null {
  return titleError(draft.title) ?? (draft.photos.length ? null : "Add at least one photo.");
}
export function step2Error(draft: CreateDraft, categories: readonly CategoryOption[], today: string): string | null {
  const price = parsePrice(draft.price);
  const availability = validateAvailability({ mode: draft.mode, from: draft.from, until: draft.until }, today);
  return descriptionError(draft.description) ?? categoryError(draft.category, categories) ?? (price.ok ? null : price.error) ?? cityError(draft.city) ?? (availability.ok ? null : availability.error);
}

export type PublishPayload = {
  title: string; photoDataUrls: string[]; description: string; category: string; city: string; dailyPriceSek: number; requestId: string;
  suggestionReceipt?: string; availableFrom?: string; availableUntil?: string;
};
/**
 * The exact POST /listings body. The receipt is kept with the generated description even after edits;
 * the server verifies its binding to title + cover and records provenance truthfully.
 */
export function buildPublishPayload(draft: CreateDraft, categories: readonly CategoryOption[], today: string, requestId: string): PublishPayload | { error: string } {
  const problem = step1Error(draft) ?? step2Error(draft, categories, today);
  if (problem) return { error: problem };
  if (draft.photos.length > MAX_LISTING_PHOTOS) return { error: "Choose up to 5 photos." };
  if (!UUID.test(requestId)) return { error: "Could not prepare this request. Try again." };
  const availability = validateAvailability({ mode: draft.mode, from: draft.from, until: draft.until }, today);
  const price = parsePrice(draft.price);
  if (!availability.ok || !price.ok) return { error: "Check the listing details." };
  return {
    title: draft.title.trim(), photoDataUrls: draft.photos.map((p) => p.dataUrl), description: draft.description.trim(), category: draft.category,
    city: draft.city.trim(), dailyPriceSek: price.value, requestId,
    ...(draft.suggestion?.receipt ? { suggestionReceipt: draft.suggestion.receipt } : {}), ...availability.payload,
  };
}

/** After a failed publish/save: these statuses mean nothing was stored, so a fresh request is safe. */
export type FailureHandling = "fresh" | "retry-same" | "conflict" | "signed-out";
export function classifyWriteFailure(status: number): FailureHandling {
  if (status === 401) return "signed-out";
  if (status === 409) return "conflict";
  if ([400, 403, 404, 413, 429].includes(status)) return "fresh";
  return "retry-same"; // network, timeout or 5xx: it may have committed; retry the exact same request
}

/** Only the account that started a draft may publish it or see the success. */
export function sameAccount(draftOwnerId: string | undefined, currentUserId: string | undefined): boolean {
  return !!draftOwnerId && !!currentUserId && draftOwnerId === currentUserId;
}

// ---------- persistence (text and local photo file references only) ----------

export const DRAFT_VERSION = 1;
export const draftStorageKey = (ownerId: string) => `create-listing-draft.v${DRAFT_VERSION}.${ownerId}`;
export type StoredDraft = Omit<CreateDraft, "photos"> & { v: number; step: 1 | 2 | 3; photos: Omit<DraftPhoto, "dataUrl">[] };
/** Photo bytes are not stored; only local cache-file URIs so photos can be re-encoded on restore. */
export function serializeDraft(draft: CreateDraft, step: 1 | 2 | 3): string {
  const stored: StoredDraft = { ...draft, v: DRAFT_VERSION, step, photos: draft.photos.map(({ id, uri, width, height, sha256 }) => ({ id, uri, width, height, ...(sha256 ? { sha256 } : {}) })) };
  return JSON.stringify(stored);
}
const str = (value: unknown, max: number) => typeof value === "string" && value.length <= max;
/** Parses a stored draft for this owner, or null for anything malformed or belonging to another account. */
export function parseStoredDraft(raw: string | null, ownerId: string): StoredDraft | null {
  if (!raw) return null;
  let value: Partial<StoredDraft>;
  try { value = JSON.parse(raw) as Partial<StoredDraft>; } catch { return null; }
  if (!value || value.v !== DRAFT_VERSION || value.ownerId !== ownerId) return null;
  if (!str(value.title, MAX_TITLE) || !str(value.description, MAX_DESCRIPTION) || !str(value.category, 64) || !str(value.price, 12) || !str(value.city, MAX_CITY)) return null;
  if (value.mode !== "all" && value.mode !== "range") return null;
  if (!str(value.from, 10) || !str(value.until, 10) || typeof value.cityEdited !== "boolean") return null;
  if (value.step !== 1 && value.step !== 2 && value.step !== 3) return null;
  if (!Array.isArray(value.photos) || value.photos.length > MAX_LISTING_PHOTOS || !value.photos.every((p) => p && str(p.id, 80) && typeof p.uri === "string" && /^file:\/\//.test(p.uri) && typeof p.width === "number" && typeof p.height === "number" && (p.sha256 === undefined || (typeof p.sha256 === "string" && /^[0-9a-f]{64}$/.test(p.sha256))))) return null;
  const s = value.suggestion;
  if (s !== null && (typeof s !== "object" || (s.source !== "title" && s.source !== "vision") || typeof s.basis !== "string" || typeof s.description !== "string" || typeof s.category !== "string" || typeof s.dailyPriceSek !== "number" || (s.receipt !== undefined && !UUID.test(String(s.receipt))))) return null;
  return value as StoredDraft;
}
/** Whether anything worth keeping was entered. */
export function draftHasContent(draft: CreateDraft): boolean {
  return !!(draft.title.trim() || draft.photos.length || draft.description.trim() || draft.suggestion);
}

// ---------- edit ----------

export type EditDraft = { title: string; description: string; category: string; city: string; price: string; mode: AvailabilityMode; from: string; until: string };
export type EditableListing = { id: string; title: string; description: string; category: string; city: string; dailyPriceSek: number; revision: number; ownerId: string; availableFrom: string | null; availableUntil: string | null; photoCount: number };
/** Strictly reads GET /listings/:id/edit; requires the current user as owner and a valid revision. */
export function parseEditableListing(raw: unknown, id: string, userId: string): EditableListing {
  const v = raw as Record<string, unknown> | null;
  const owner = v?.owner as { id?: unknown } | undefined;
  const bad = () => { throw new Error("Could not verify this listing's owner and version. Reload to try again."); };
  if (!v || v.id !== id || typeof owner?.id !== "string" || owner.id !== userId) return bad();
  if (typeof v.revision !== "number" || !Number.isInteger(v.revision) || v.revision < 1) return bad();
  if (typeof v.title !== "string" || typeof v.description !== "string" || typeof v.category !== "string" || typeof v.city !== "string" || typeof v.dailyPriceSek !== "number") return bad();
  const date = (d: unknown) => typeof d === "string" && isIsoDate(d) ? d : null;
  const count = typeof v.photoCount === "number" && Number.isInteger(v.photoCount) ? Math.max(0, Math.min(MAX_LISTING_PHOTOS, v.photoCount)) : v.hasPhoto ? 1 : 0;
  return { id, title: v.title, description: v.description, category: v.category, city: v.city, dailyPriceSek: v.dailyPriceSek, revision: v.revision, ownerId: owner.id, availableFrom: date(v.availableFrom), availableUntil: date(v.availableUntil), photoCount: count };
}
export function editDraftFrom(listing: EditableListing): EditDraft {
  const range = !!(listing.availableFrom && listing.availableUntil);
  return { title: listing.title, description: listing.description, category: listing.category, city: listing.city, price: String(listing.dailyPriceSek), mode: range ? "range" : "all", from: listing.availableFrom ?? "", until: listing.availableUntil ?? "" };
}
export type EditPayload = {
  title: string; description: string; category: string; city: string; dailyPriceSek: number;
  availableFrom: string | null; availableUntil: string | null; expectedRevision: number; requestId: string; photoDataUrls?: string[];
};
/**
 * PUT /listings/:id/edit body. `photos` null keeps the current gallery untouched (omitted field);
 * an array replaces the whole gallery in that order, first = cover.
 */
export function buildEditPayload(draft: EditDraft, listing: EditableListing, photos: readonly DraftPhoto[] | null, categories: readonly CategoryOption[], today: string, requestId: string): EditPayload | { error: string } {
  const price = parsePrice(draft.price);
  const unchangedWindow = draft.mode === "range" && draft.from === (listing.availableFrom ?? "") && draft.until === (listing.availableUntil ?? "");
  const earliest = listing.availableFrom && listing.availableFrom < today ? listing.availableFrom : today;
  const availability = unchangedWindow ? { ok: true as const, payload: { availableFrom: draft.from, availableUntil: draft.until } } : validateAvailability({ mode: draft.mode, from: draft.from, until: draft.until }, today, earliest);
  const problem = titleError(draft.title) ?? descriptionError(draft.description) ?? categoryError(draft.category, categories) ?? (price.ok ? null : price.error) ?? cityError(draft.city) ?? (availability.ok ? null : availability.error);
  if (problem || !price.ok || !availability.ok) return { error: problem ?? "Check the listing details." };
  if (photos && (photos.length < 1 || photos.length > MAX_LISTING_PHOTOS)) return { error: "Choose 1–5 replacement photos, or keep the current photos." };
  if (!UUID.test(requestId)) return { error: "Could not prepare this request. Try again." };
  const window = availability.payload as { availableFrom?: string; availableUntil?: string };
  return {
    title: draft.title.trim(), description: draft.description.trim(), category: draft.category, city: draft.city.trim(), dailyPriceSek: price.value,
    availableFrom: window.availableFrom ?? null, availableUntil: window.availableUntil ?? null, expectedRevision: listing.revision, requestId,
    ...(photos ? { photoDataUrls: photos.map((p) => p.dataUrl) } : {}),
  };
}
export function editDraftChanged(draft: EditDraft, listing: EditableListing, photos: readonly DraftPhoto[] | null): boolean {
  return photos !== null || JSON.stringify(draft) !== JSON.stringify(editDraftFrom(listing));
}
