import test from "node:test";
import assert from "node:assert/strict";
import { MarketError } from "../src/lib/market";
import { draftStorageKey, type DraftPhoto, type PublishPayload } from "../src/lib/listingDraft";
import {
  CORRUPT_ATTEMPT_MESSAGE, payloadFromPending, pendingFromPayload, pendingStorageKey, readPending, rebindPendingPhotos, runPublish, type PendingPublish, type PublishDeps,
} from "../src/lib/publishFlow";

const OWNER = "user-a";
const RID = "11111111-2222-4333-8444-555555555555";
const RID2 = "99999999-2222-4333-8444-555555555555";
const hash = (n: number) => String(n).repeat(64).slice(0, 64);
const photo = (id: string, n: number): DraftPhoto => ({ id, dataUrl: `data:image/jpeg;base64,/9j/${id}${n}AA`, uri: `file:///doc/listing-photos/${id}.jpg`, width: 1200, height: 900, sha256: hash(n) });
const photos = [photo("a", 1), photo("b", 2)];
const payload = (requestId = RID): PublishPayload => ({ title: "Drill", photoDataUrls: photos.map((p) => p.dataUrl), description: "Strong", category: "tools", city: "Uppsala", dailyPriceSek: 120, requestId });
const LISTING_ID = "abcdefab-1234-4abc-8abc-1234567890ab";
/** Mirrors the real POST /listings response (apps/api/src/listingCreation.ts selectListing). */
const listing = (patch: Record<string, unknown> = {}) => ({
  id: LISTING_ID, title: "Drill", description: "Strong", category: "tools", city: "Uppsala", dailyPriceSek: 120, hasPhoto: true,
  availableFrom: null, availableUntil: null, listingSource: "user", descriptionOrigin: "manual", descriptionEdited: false, createdAt: "2026-11-28T10:00:00.000Z", photoCount: 2, ...patch,
});

/** Durable storage that survives "restarts" (new runPublish calls) and can defer writes. */
function harness(post: (body: PublishPayload) => Promise<unknown>) {
  const store = new Map<string, string>();
  const sent: string[] = [];
  let current = true;
  let gate: Promise<void> | null = null;
  const deps: PublishDeps = {
    isCurrent: () => current,
    getStored: async (key) => store.get(key) ?? null,
    setStored: async (key, value) => { if (gate) await gate; store.set(key, value); },
    removeStored: async (key) => { store.delete(key); },
    post: async (body) => { sent.push(JSON.stringify(body)); return post(body); },
  };
  return { store, sent, deps, setCurrent: (v: boolean) => { current = v; }, deferWrites: () => { let release!: () => void; gate = new Promise((r) => { release = r; }); return () => { gate = null; release(); }; } };
}
const pendingOf = (requestId = RID) => pendingFromPayload(OWNER, payload(requestId), photos) as PendingPublish;

test("pending attempt requires verified photo digests and rebuilds byte-identical bodies", () => {
  assert.equal(pendingFromPayload(OWNER, payload(), [{ ...photos[0]!, sha256: undefined }, photos[1]!]), null);
  const pending = pendingOf();
  assert.equal(JSON.stringify(pending).includes("base64"), false, "bytes live in exact files, not AsyncStorage");
  assert.deepEqual(payloadFromPending(pending, photos), payload());
  assert.ok("error" in payloadFromPending(pending, [photos[0]!, { ...photos[1]!, sha256: hash(7) }]), "changed bytes are refused");
  assert.ok("error" in payloadFromPending(pending, [photos[0]!]), "missing photo is refused");
  const rebound = rebindPendingPhotos(pending, [photo("c", 3)]);
  assert.ok(!("error" in rebound));
  assert.equal(rebound.pending.requestId, RID, "re-added photos keep the same request ID");
});

test("lost response, then app restart: retry sends identical bytes and UUID exactly once more", async () => {
  let calls = 0;
  const h = harness(async () => { calls += 1; if (calls === 1) throw new MarketError("network_error", 0); return listing(); });
  const first = await runPublish(OWNER, pendingOf(), payload(), h.deps);
  assert.equal(first.kind, "uncertain");
  const saved = readPending(h.store.get(pendingStorageKey(OWNER)) ?? null, OWNER);
  assert.equal(saved.state, "ok", "attempt stays frozen on disk");
  // "Restart": everything rebuilt only from durable state.
  const restored = (saved as { pending: PendingPublish }).pending;
  const body = payloadFromPending(restored, photos) as PublishPayload;
  h.store.set(draftStorageKey(OWNER), "{}");
  const second = await runPublish(OWNER, restored, body, h.deps);
  assert.deepEqual(second, { kind: "published", id: LISTING_ID });
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[0], h.sent[1], "identical bytes, identical UUID");
  assert.equal(h.store.has(pendingStorageKey(OWNER)), false, "cleared only after a matching response");
  assert.equal(h.store.has(draftStorageKey(OWNER)), false);
});

test("a committed earlier attempt is recognised (request_conflict), never duplicated", async () => {
  const h = harness(async () => { throw new MarketError("request_conflict", 409); });
  assert.equal((await runPublish(OWNER, pendingOf(), payload(), h.deps)).kind, "already-published");
  assert.equal(h.store.has(pendingStorageKey(OWNER)), false);
});

test("a 2xx confirms only a schema-valid listing matching every sent field and this owner", async () => {
  const bad: Record<string, unknown>[] = [
    { id: "not-a-uuid" }, { owner: { id: "dddddddd-1234-4abc-8abc-1234567890ab", name: "Other" } }, { description: undefined }, { category: "outdoor" },
    { description: "Changed" }, { photoCount: 1 }, { availableFrom: "2026-12-01", availableUntil: "2026-12-02" }, { dailyPriceSek: 121 },
  ];
  for (const patch of bad) {
    const h = harness(async () => listing(patch));
    assert.equal((await runPublish(OWNER, pendingOf(), payload(), h.deps)).kind, "uncertain", JSON.stringify(patch));
    assert.equal(readPending(h.store.get(pendingStorageKey(OWNER)) ?? null, OWNER).state, "ok", "stays frozen");
  }
  const minimal = harness(async () => ({ id: "x", title: "Drill", dailyPriceSek: 120, city: "Uppsala" }));
  assert.equal((await runPublish(OWNER, pendingOf(), payload(), minimal.deps)).kind, "uncertain");
});

test("an empty stored attempt value blocks new request IDs like corrupt bytes", async () => {
  assert.equal(readPending("", OWNER).state, "corrupt");
  const h = harness(async () => listing());
  h.store.set(pendingStorageKey(OWNER), "");
  assert.equal((await runPublish(OWNER, pendingOf(), payload(), h.deps)).kind, "not-sent");
  assert.equal(h.sent.length, 0);
});

test("a non-matching or unreadable success keeps the attempt frozen", async () => {
  const h = harness(async () => ({ id: "x", title: "Other", dailyPriceSek: 120, city: "Uppsala" }));
  assert.equal((await runPublish(OWNER, pendingOf(), payload(), h.deps)).kind, "uncertain");
  assert.equal(readPending(h.store.get(pendingStorageKey(OWNER)) ?? null, OWNER).state, "ok");
  const h2 = harness(async () => { throw new MarketError("invalid_response", 200); });
  assert.equal((await runPublish(OWNER, pendingOf(), payload(), h2.deps)).kind, "uncertain");
});

test("after an unknown send, auth/pin/rate/forbidden rejections keep the attempt frozen; same-account retry is identical", async () => {
  for (const [code, status] of [["unauthorized", 401], ["forbidden", 403], ["account_changed", 409], ["rate_limited", 429], ["invalid_request", 400]] as const) {
    let calls = 0;
    const h = harness(async () => {
      calls += 1;
      if (calls === 1) throw new MarketError("network_error", 0); // may have committed
      if (calls === 2) throw new MarketError(code, status);
      return listing();
    });
    assert.equal((await runPublish(OWNER, pendingOf(), payload(), h.deps)).kind, "uncertain");
    const afterUnknown = readPending(h.store.get(pendingStorageKey(OWNER)) ?? null, OWNER);
    assert.equal(afterUnknown.state === "ok" && afterUnknown.pending.dispatched, true, "durably marked as possibly sent");
    // Even a caller still holding the original in-memory (undispatched) record cannot unlock it.
    assert.equal((await runPublish(OWNER, pendingOf(), payload(), h.deps)).kind, "rejected-after-unknown", `${status} ${code}`);
    assert.equal(readPending(h.store.get(pendingStorageKey(OWNER)) ?? null, OWNER).state, "ok", "no fresh unlock");
    // A fresh UUID is refused while the frozen one exists.
    assert.equal((await runPublish(OWNER, pendingOf(RID2), payload(RID2), h.deps)).kind, "other-attempt");
    assert.deepEqual(await runPublish(OWNER, pendingOf(), payload(), h.deps), { kind: "published", id: LISTING_ID });
    assert.equal(h.sent.length, 3);
    assert.ok(h.sent.every((body) => body === h.sent[0]), "identical ID and bytes every time");
  }
});

test("a stored attempt without the dispatched flag is treated as possibly sent", () => {
  const { dispatched: _d, ...legacy } = pendingOf();
  const read = readPending(JSON.stringify(legacy), OWNER);
  assert.equal(read.state === "ok" && read.pending.dispatched, true);
});

test("definite rejection of the first possible send clears the attempt so the owner can edit", async () => {
  for (const status of [400, 401, 403, 413, 429]) {
    const h = harness(async () => { throw new MarketError("bad", status); });
    assert.equal((await runPublish(OWNER, pendingOf(), payload(), h.deps)).kind, "rejected");
    assert.equal(h.store.has(pendingStorageKey(OWNER)), false);
  }
});

test("persistence failure or corrupt stored intent sends nothing (fail closed)", async () => {
  const h = harness(async () => listing());
  h.deps.setStored = async () => { throw new Error("disk full"); };
  assert.equal((await runPublish(OWNER, pendingOf(), payload(), h.deps)).kind, "not-sent");
  const h2 = harness(async () => listing());
  h2.store.set(pendingStorageKey(OWNER), "{corrupt");
  assert.deepEqual(await runPublish(OWNER, pendingOf(), payload(), h2.deps), { kind: "not-sent", message: CORRUPT_ATTEMPT_MESSAGE });
  assert.equal(readPending("{corrupt", OWNER).state, "corrupt");
  assert.equal(readPending(null, OWNER).state, "none");
  assert.equal(readPending("", OWNER).state, "corrupt");
  assert.equal(h.sent.length + h2.sent.length, 0);
});

test("double tap with deferred storage: one attempt claims, the other is refused, one POST", async () => {
  const h = harness(async () => listing());
  const release = h.deferWrites();
  const a = runPublish(OWNER, pendingOf(RID), payload(RID), h.deps);
  const b = runPublish(OWNER, pendingOf(RID2), payload(RID2), h.deps);
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.kind, "published");
  assert.equal(rb.kind, "other-attempt", "second UUID never overwrites the first");
  assert.equal(h.sent.length, 1);
});

test("account switch or unmount while persistence is queued: zero POSTs, intent kept", async () => {
  const h = harness(async () => listing());
  const release = h.deferWrites();
  const run = runPublish(OWNER, pendingOf(), payload(), h.deps);
  h.setCurrent(false); // screen unmounted / account B signed in
  release();
  assert.equal((await run).kind, "deferred");
  assert.equal(h.sent.length, 0);
  assert.equal(readPending(h.store.get(pendingStorageKey(OWNER)) ?? null, OWNER).state, "ok");
});

test("stored attempts are per owner", () => {
  const raw = JSON.stringify(pendingOf());
  assert.equal(readPending(raw, "user-b").state, "corrupt", "another account's intent is never adopted");
  assert.notEqual(pendingStorageKey("user-a"), pendingStorageKey("user-b"));
});
