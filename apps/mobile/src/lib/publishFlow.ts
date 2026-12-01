// Duplicate-safe publish: the request ID and exact fields are persisted BEFORE the POST and
// frozen until the server gives an authoritative answer. Platform effects are injected so
// node:test can drive lost responses, remounts and account switches.
import { listingSchema } from "@demo/contracts";
import { MarketError } from "./market";
import { classifyWriteFailure, draftStorageKey, MAX_LISTING_PHOTOS, type DraftPhoto, type PublishPayload } from "./listingDraft";

export const PENDING_VERSION = 1;
export const pendingStorageKey = (ownerId: string) => `create-listing-pending.v${PENDING_VERSION}.${ownerId}`;
export type PendingFields = Omit<PublishPayload, "photoDataUrls" | "requestId">;
/** What is persisted: everything except photo bytes, which are rebuilt from the frozen draft photos. */
export type PendingPublish = { v: number; ownerId: string; requestId: string; fields: PendingFields; photoIds: string[]; photoHashes: string[];
  /** True once a POST may have left the device. After that, no later rejection proves the attempt never committed. */
  dispatched: boolean };

// In-process serialization per owner: durable read-compare-write and compare-delete never interleave,
// even across a remounted screen in the same JS runtime.
const ownerLocks = new Map<string, Promise<unknown>>();
export function withOwnerLock<T>(ownerId: string, task: () => Promise<T>): Promise<T> {
  const previous = ownerLocks.get(ownerId) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(() => undefined, () => undefined);
  ownerLocks.set(ownerId, tail);
  void tail.then(() => { if (ownerLocks.get(ownerId) === tail) ownerLocks.delete(ownerId); });
  return run;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
/** Null when any photo lacks a recorded digest: such an attempt could not be replayed exactly, so it is not started. */
export function pendingFromPayload(ownerId: string, payload: PublishPayload, photos: readonly DraftPhoto[]): PendingPublish | null {
  const { photoDataUrls, requestId, ...fields } = payload;
  if (photos.length !== photoDataUrls.length || photos.some((p, i) => p.dataUrl !== photoDataUrls[i] || !p.sha256 || !SHA256.test(p.sha256))) return null;
  return { v: PENDING_VERSION, ownerId, requestId, fields, photoIds: photos.map((p) => p.id), photoHashes: photos.map((p) => p.sha256 as string), dispatched: false };
}
export function parsePending(raw: string | null, ownerId: string): PendingPublish | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingPublish>;
    const f = value.fields as Partial<PendingFields> | undefined;
    if (value.v !== PENDING_VERSION || value.ownerId !== ownerId || typeof value.requestId !== "string" || !UUID.test(value.requestId)) return null;
    if (!Array.isArray(value.photoIds) || value.photoIds.length < 1 || value.photoIds.length > MAX_LISTING_PHOTOS || !value.photoIds.every((id) => typeof id === "string")) return null;
    if (!Array.isArray(value.photoHashes) || value.photoHashes.length !== value.photoIds.length || !value.photoHashes.every((h) => typeof h === "string" && SHA256.test(h))) return null;
    if (!f || typeof f.title !== "string" || typeof f.description !== "string" || typeof f.category !== "string" || typeof f.city !== "string" || typeof f.dailyPriceSek !== "number") return null;
    // A record without the flag is treated as possibly sent (fail closed).
    return { ...(value as PendingPublish), dispatched: value.dispatched !== false };
  } catch { return null; }
}
export type PendingRead = { state: "none" } | { state: "ok"; pending: PendingPublish } | { state: "corrupt" };
/** Fail closed: anything stored that is not a valid attempt for this owner blocks new attempts. */
export function readPending(raw: string | null, ownerId: string): PendingRead {
  // Only true absence is "none"; an empty or unreadable value blocks new request IDs.
  if (raw === null) return { state: "none" };
  const pending = parsePending(raw, ownerId);
  return pending ? { state: "ok", pending } : { state: "corrupt" };
}
export const CORRUPT_ATTEMPT_MESSAGE = "A saved publish attempt on this device could not be read, so publishing is paused to avoid a duplicate listing. Check My listings, then try again.";

/** Fixed key order so a first send and a rebuilt retry serialize to identical bytes. */
export function canonicalPublishBody(p: PublishPayload): PublishPayload {
  return {
    title: p.title, photoDataUrls: [...p.photoDataUrls], description: p.description, category: p.category, city: p.city, dailyPriceSek: p.dailyPriceSek, requestId: p.requestId,
    ...(p.suggestionReceipt ? { suggestionReceipt: p.suggestionReceipt } : {}),
    ...(p.availableFrom && p.availableUntil ? { availableFrom: p.availableFrom, availableUntil: p.availableUntil } : {}),
  };
}

/** Rebuilds the exact body for a frozen attempt: same UUID, same fields, same photos in the same order. */
export function payloadFromPending(pending: PendingPublish, photos: readonly DraftPhoto[]): PublishPayload | { error: string } {
  const byId = new Map(photos.map((p) => [p.id, p]));
  const ordered = pending.photoIds.map((id) => byId.get(id));
  if (ordered.some((p, i) => !p || p.sha256 !== pending.photoHashes[i])) return { error: MISSING_PHOTOS_MESSAGE };
  return { ...pending.fields, photoDataUrls: (ordered as DraftPhoto[]).map((p) => p.dataUrl), requestId: pending.requestId };
}
export const MISSING_PHOTOS_MESSAGE = "Some photos from the unconfirmed publish attempt are no longer on this device. Add photos again; the retry keeps the same request, so an earlier publish is recognised instead of duplicated.";
/**
 * Photos lost from disk: the same request ID with re-added photos is still duplicate-safe, because the
 * server answers request_conflict if that ID was already committed. Text fields stay frozen.
 */
export function rebindPendingPhotos(pending: PendingPublish, photos: readonly DraftPhoto[]): { pending: PendingPublish; payload: PublishPayload } | { error: string } {
  if (photos.length < 1 || photos.length > MAX_LISTING_PHOTOS) return { error: "Add 1–5 photos to retry the publish." };
  if (photos.some((p) => !p.sha256 || !SHA256.test(p.sha256))) return { error: MISSING_PHOTOS_MESSAGE };
  const next = { ...pending, photoIds: photos.map((p) => p.id), photoHashes: photos.map((p) => p.sha256 as string) };
  return { pending: next, payload: { ...pending.fields, photoDataUrls: photos.map((p) => p.dataUrl), requestId: pending.requestId } };
}

export type PublishDeps = {
  /** True only while the screen that started this is mounted AND its account is still the signed-in one. */
  isCurrent(): boolean;
  getStored(key: string): Promise<string | null>;
  post(body: PublishPayload): Promise<unknown>;
  setStored(key: string, value: string): Promise<void>;
  removeStored(key: string): Promise<void>;
};
export type PublishOutcome =
  | { kind: "published"; id: string }
  | { kind: "already-published" }
  | { kind: "uncertain" }
  | { kind: "rejected"; error: unknown }
  /** Rejected, but an earlier send of this same attempt may have committed: stays frozen for exact retry. */
  | { kind: "rejected-after-unknown"; error: unknown }
  | { kind: "not-sent"; message: string }
  | { kind: "other-attempt"; pending: PendingPublish }
  /** Saved durably but not sent, because the screen/account stopped being current. Retry later sends it. */
  | { kind: "deferred" };

/**
 * A 2xx only confirms our attempt if it is a schema-valid listing carrying exactly what we sent
 * (and, when the API includes an owner, this owner). Anything else stays unknown.
 */
export function confirmsPublish(created: unknown, payload: PublishPayload, ownerId: string): string | null {
  const parsed = listingSchema.safeParse(created);
  if (!parsed.success) return null;
  const l = parsed.data;
  if (l.owner && l.owner.id !== ownerId) return null;
  if (l.title !== payload.title || l.description !== payload.description || l.category !== payload.category || l.city !== payload.city || l.dailyPriceSek !== payload.dailyPriceSek) return null;
  if ((l.availableFrom ?? null) !== (payload.availableFrom ?? null) || (l.availableUntil ?? null) !== (payload.availableUntil ?? null)) return null;
  if (l.photoCount !== undefined && l.photoCount !== payload.photoDataUrls.length) return null;
  return l.id;
}

/**
 * Persists the attempt, then POSTs once. Storage is settled for the draft owner whatever the UI does next:
 * - success: attempt and draft removed
 * - request_conflict: the UUID was already committed earlier (a listing exists) → attempt and draft removed
 * - definite rejection of the first possible send (nothing stored): attempt removed so the owner can edit
 * - any rejection after an earlier possibly-committed send: attempt KEPT frozen (auth/pin/rate errors prove nothing)
 * - network/5xx/unreadable: attempt KEPT; retry must reuse it
 * If the attempt cannot be persisted first, nothing is sent (fail closed).
 */
export async function runPublish(ownerId: string, pending: PendingPublish, payload: PublishPayload, deps: PublishDeps): Promise<PublishOutcome> {
  if (payload.requestId !== pending.requestId || pending.ownerId !== ownerId) return { kind: "not-sent", message: "This publish attempt does not match the saved attempt. Reload and try again." };
  const key = pendingStorageKey(ownerId);
  const notSaved = { kind: "not-sent" as const, message: "Could not save this publish attempt on the device, so nothing was sent. Free up storage and try again." };
  // Compare-and-set: never replace another unconfirmed attempt for this account.
  let priorDispatched = true;
  const claimed = await withOwnerLock(ownerId, async (): Promise<PublishOutcome | null> => {
    let existing: PendingRead;
    try { existing = readPending(await deps.getStored(key), ownerId); } catch { return notSaved; }
    if (existing.state === "corrupt") return { kind: "not-sent", message: CORRUPT_ATTEMPT_MESSAGE };
    if (existing.state === "ok" && existing.pending.requestId !== pending.requestId) return { kind: "other-attempt", pending: existing.pending };
    priorDispatched = pending.dispatched || (existing.state === "ok" && existing.pending.dispatched);
    try { await deps.setStored(key, JSON.stringify({ ...pending, dispatched: priorDispatched })); } catch { return notSaved; }
    return null;
  });
  if (claimed) return claimed;
  // The account may have switched while persistence was queued; never dispatch a stale account's write.
  if (!deps.isCurrent()) return { kind: "deferred" };
  // Durably mark "may have been sent" before the request can leave the device.
  const marked = await withOwnerLock(ownerId, async () => {
    try {
      const current = readPending(await deps.getStored(key), ownerId);
      if (current.state !== "ok" || current.pending.requestId !== pending.requestId) return false;
      await deps.setStored(key, JSON.stringify({ ...pending, dispatched: true }));
      return true;
    } catch { return false; }
  });
  if (!marked) return notSaved;
  if (!deps.isCurrent()) return { kind: "deferred" };
  // Compare-and-delete: only clear the attempt (and draft) this call owns.
  const settle = (draftToo: boolean) => withOwnerLock(ownerId, async () => {
    try {
      const current = readPending(await deps.getStored(key), ownerId);
      if (current.state !== "ok" || current.pending.requestId !== pending.requestId) return;
      await deps.removeStored(key);
      if (draftToo) await deps.removeStored(draftStorageKey(ownerId));
    } catch { /* a leftover attempt only means a safe exact retry later */ }
  });
  let created: unknown;
  try { created = await deps.post(canonicalPublishBody(payload)); }
  catch (error) {
    if (!(error instanceof MarketError)) return { kind: "uncertain" };
    if (error.code === "request_conflict") { await settle(true); return { kind: "already-published" }; }
    const handling = classifyWriteFailure(error.status);
    if (handling === "retry-same" || error.code === "invalid_response") return { kind: "uncertain" };
    // Only a rejection of the FIRST possible send proves nothing was stored.
    if (priorDispatched) return { kind: "rejected-after-unknown", error };
    await settle(false);
    return { kind: "rejected", error };
  }
  const id = confirmsPublish(created, payload, ownerId);
  if (!id) return { kind: "uncertain" };
  await settle(true);
  return { kind: "published", id };
}
