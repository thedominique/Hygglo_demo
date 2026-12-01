import assert from "node:assert/strict";
import { test } from "node:test";
import { BOOKING_MAX_TOTAL_SEK, type Availability, type Booking } from "@demo/contracts";
import { NativeBookingSession, blankDraft, methodPatch, bookingRangeError, bookingStorageKey, canReplaceRequest, funded, loadBookingQuote, money, nextSelection, parseSavedBooking, quoteBooking, resolveRange, terminal, type BookingScope, type BookingStorage, type BookingTransport } from "../src/lib/native-booking";

const userId = "00000000-0000-4000-8000-000000000001";
const ownerId = "00000000-0000-4000-8000-000000000002";
const listingId = "00000000-0000-4000-8000-000000000003";
const bookingId = "00000000-0000-4000-8000-000000000004";
const requestId = "00000000-0000-4000-8000-000000000005";
const parentId = "00000000-0000-4000-8000-000000000006";
const scope: BookingScope = { userId, listingId, parentId: null };
const availability: Availability = { listingId, owner: { id: ownerId, name: "Owner" }, today: "2026-11-28", maxDate: "2027-11-28", blocked: [], dailyPriceSek: 50, checkoutAvailable: true, checkoutMaxTotalSek: BOOKING_MAX_TOTAL_SEK };
const draft = { ...blankDraft({ startDate: "2026-12-01", endDate: "2026-12-02" }), ...methodPatch("swish") };
const booking = (patch: Partial<Booking> = {}): Booking => ({ id: bookingId, listingId, listingTitle: "Demo drill", renter: { id: userId, name: "Renter" }, owner: { id: ownerId, name: "Owner" }, startDate: draft.startDate, endDate: draft.endDate, days: 2, dailyPriceSek: 50, totalPriceSek: 100, status: "pending_approval", paymentStatus: "paid", environment: "mss", payment: null, totalOre: 10000, walletAppliedOre: 0, swishAmountOre: 10000, walletReturnedOre: 0, fundingSource: "swish", ownerCredited: false, approvedAt: null, holdExpiresAt: "2099-12-01T00:00:00Z", createdAt: "2026-11-28T00:00:00Z", paymentFlow: "qr", ...patch });
function storage() {
  const map = new Map<string, string>();
  const disk: BookingStorage = { get: async key => map.get(key) ?? null, set: async (key, value) => { map.set(key, value); }, remove: async key => { map.delete(key); } };
  return { map, disk };
}
function deferred<T>() { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const quote = quoteBooking(draft, availability, 0);

test("progressive one-day selection, inclusive 30-day and server/365 bounds", () => {
  assert.equal(resolveRange({ startDate: null, endDate: null }), null);
  const first = nextSelection({ startDate: null, endDate: null }, "2026-12-01");
  assert.deepEqual(resolveRange(first), { startDate: "2026-12-01", endDate: "2026-12-01" });
  assert.deepEqual(resolveRange(nextSelection(first, "2026-12-03")), { startDate: "2026-12-01", endDate: "2026-12-03" });
  assert.equal(bookingRangeError({ startDate: "2026-12-01", endDate: "2026-12-30" }, availability), null);
  assert.match(bookingRangeError({ startDate: "2026-12-01", endDate: "2026-12-31" }, availability)!, /30/);
  assert.ok(bookingRangeError({ startDate: "2027-11-29", endDate: "2027-11-29" }, { ...availability, maxDate: "2030-01-01" }));
  assert.ok(bookingRangeError(draft, { ...availability, blocked: [{ startDate: draft.startDate, endDate: draft.startDate }] }));
  assert.ok(bookingRangeError(draft, { ...availability, availableFrom: "2026-12-02" }));
});
test("quotes accept full and mixed payments above 1000 SEK, preserving numeric safety", () => {
  const larger = { ...availability, dailyPriceSek: 1500 };
  assert.equal(quoteBooking(draft, larger, 0).swishAmountOre, 300000);
  const mixed = quoteBooking({ ...draft, useBalance: true }, larger, 25000);
  assert.equal(mixed.totalOre, 300000); assert.equal(mixed.walletAppliedOre, 25000); assert.equal(mixed.swishAmountOre, 275000);
  assert.throws(() => quoteBooking(draft, { ...availability, dailyPriceSek: BOOKING_MAX_TOTAL_SEK }, 0), /numeric storage/);
});
test("integer öre quotes never turn absent price/wallet into free success", () => {
  assert.equal(money(12345), "123.45 SEK");
  assert.throws(() => money(1.5));
  assert.throws(() => quoteBooking(draft, { ...availability, dailyPriceSek: undefined }, 0), /price/);
  assert.throws(() => quoteBooking(draft, availability, NaN), /wallet/);
  const mixed = quoteBooking({ ...draft, useBalance: true }, availability, 1234);
  assert.equal(mixed.walletAppliedOre, 1234); assert.equal(mixed.swishAmountOre, 8766);
  assert.equal(funded(booking({ status: "confirmed", paymentStatus: "not_paid" })), false);
  assert.equal(terminal(booking({ status: "pending_payment", paymentStatus: "unknown" })), false);
});
test("duplicate taps are locked before persistence; POST is not payment success; GET is authoritative", async () => {
  const { disk, map } = storage(); const gate = deferred<void>(); const calls: string[] = [];
  const s = new NativeBookingSession(scope, { ...disk, set: async (k, v) => { await gate.promise; await disk.set(k, v); } }, async (path, options) => {
    calls.push(path);
    assert.ok(map.has(bookingStorageKey(scope)), "payload persisted before transport");
    assert.equal(options?.expectedUserId, userId);
    return options?.method === "POST" ? booking() : booking({ status: "pending_payment", paymentStatus: "unknown" });
  }, () => requestId);
  await s.restore(); const first = s.submit(draft, quote); const second = s.submit(draft, quote);
  assert.equal(calls.length, 0); gate.resolve(); await Promise.all([first, second]);
  assert.deepEqual(calls, ["/bookings", `/bookings/${bookingId}`]);
  assert.equal(funded(s.snapshot().booking), false); assert.equal(s.snapshot().saved?.phase, "frozen");
  assert.equal(await s.closeSettled(), false);
});
test("timeout/restart preserves exact ID/payload/source and never auto charges on mount", async () => {
  const { disk, map } = storage(); const bodies: unknown[] = []; let ids = 0;
  const first = new NativeBookingSession(scope, disk, async (_path, options) => { bodies.push(options?.body); throw new Error("timeout"); }, () => { ids++; return requestId; });
  await first.restore(); await first.submit({ ...draft, note: " original note ", paymentScenario: "error" }, quote);
  const raw = map.get(bookingStorageKey(scope))!; first.dispose();
  const second = new NativeBookingSession(scope, disk, async (_path, options) => { if (options?.method === "POST") bodies.push(options.body); return booking(); }, () => { ids++; throw new Error("must not mint retry ID"); });
  await second.restore(); assert.equal(bodies.length, 1); assert.equal(second.snapshot().saved?.source.note, " original note ");
  await second.submit({ ...draft, note: "MUST NOT CHANGE" }, quote);
  assert.equal(ids, 1); assert.deepEqual(bodies[0], bodies[1]);
  assert.equal(JSON.parse(raw).payloadJson, second.snapshot().saved?.payloadJson);
  assert.equal(second.snapshot().saved?.phase, "settled");
  assert.equal(await second.closeSettled(), true); assert.equal(map.size, 0);
});
test("storage failure blocks submission; account flip before persistence finishes blocks POST", async () => {
  const { disk } = storage(); let calls = 0;
  const fail = new NativeBookingSession(scope, { ...disk, set: async () => { throw new Error("storage full"); } }, async () => { calls++; return booking(); }, () => requestId);
  await fail.restore(); await fail.submit(draft, quote); assert.equal(calls, 0);
  let current = true; const gate = deferred<void>();
  const switched = new NativeBookingSession(scope, { ...disk, set: async (k, v) => { await gate.promise; await disk.set(k, v); } }, async () => { calls++; return booking(); }, () => requestId, () => current);
  await switched.restore(); const pending = switched.submit(draft, quote); current = false; gate.resolve(); await pending;
  assert.equal(calls, 0);
});
test("late success after user switch cannot surface another renter receipt", async () => {
  const { disk } = storage(); const gate = deferred<unknown>(); let current = true;
  const s = new NativeBookingSession(scope, disk, async () => gate.promise, () => requestId, () => current);
  await s.restore(); const submit = s.submit(draft, quote); await new Promise(resolve => setImmediate(resolve));
  current = false; s.dispose(); gate.resolve(booking()); await submit;
  assert.equal(s.snapshot().booking, null);
  assert.throws(() => parseSavedBooking(JSON.stringify(s.snapshot().saved), { ...scope, userId: ownerId }));
});
test("replacement price409 retains draft and requires explicit fresh review, never auto submits", async () => {
  const { disk } = storage(); let posts = 0;
  const original = booking({ id: parentId, financialPolicyVersion: "original-source-v1", refundPreference: "original", walletAppliedOre: 2000, swishAmountOre: 8000 });
  const revised = { ...draft, note: "keep this draft" };
  const q = quoteBooking(revised, availability, 1000, original);
  assert.equal(q.projectedWalletOre, 3000); assert.equal(q.walletAppliedOre, 0);
  const s = new NativeBookingSession({ ...scope, parentId }, disk, async () => { posts++; throw Object.assign(new Error("Price changed"), { status: 409, code: "price_quote_changed" }); }, () => requestId);
  await s.restore(); await s.submit(revised, q); assert.equal(posts, 1); assert.equal(s.snapshot().saved?.phase, "rejected");
  assert.equal(s.snapshot().saved?.source.note, revised.note); await s.submit(); assert.equal(posts, 1);
  await s.saveDraft(revised); assert.equal(posts, 1); assert.equal(s.snapshot().saved?.phase, "draft");
});
test("replacement committed child UNKNOWN preserves old→child link and uses GET only after restart", async () => {
  const { disk } = storage(); const original = booking({ id: parentId }); const child = booking({ replacesBookingId: parentId, status: "pending_payment", paymentStatus: "unknown" });
  const paths: string[] = []; const transport: BookingTransport = async (p) => { paths.push(p); return child; };
  const s = new NativeBookingSession({ ...scope, parentId }, disk, transport, () => requestId);
  await s.restore(); await s.submit(draft, quoteBooking(draft, availability, 0, original)); s.dispose();
  assert.equal(s.snapshot().saved?.bookingId, bookingId); assert.equal(await s.closeSettled(), false);
  const next = new NativeBookingSession({ ...scope, parentId }, disk, transport, () => { throw new Error("no new ID"); });
  await next.restore(); assert.equal(paths.filter(p => p.endsWith("/replace")).length, 1);
  assert.equal(paths.at(-1), `/bookings/${bookingId}`); assert.equal(next.snapshot().booking?.paymentStatus, "unknown");
});
test("late old POST cannot overwrite a newer unknown intent after recovery and receipt close", async () => {
  const { disk, map } = storage(); const late = deferred<unknown>();
  const old = new NativeBookingSession(scope, disk, async () => late.promise, () => requestId);
  await old.restore(); const pending = old.submit(draft, quote); await new Promise(resolve => setImmediate(resolve)); old.dispose();
  const recovered = new NativeBookingSession(scope, disk, async () => booking(), () => { throw new Error("recovery reuses ID"); });
  await recovered.restore(); await recovered.submit(); assert.equal(await recovered.closeSettled(), true); recovered.dispose();
  const newer = new NativeBookingSession(scope, disk, async () => { throw new Error("new timeout"); }, () => parentId);
  await newer.restore(); await newer.submit(draft, quote);
  const before = map.get(bookingStorageKey(scope)); assert.equal(JSON.parse(JSON.parse(before!).payloadJson).requestId, parentId);
  late.resolve(booking()); await pending;
  assert.equal(map.get(bookingStorageKey(scope)), before, "old completion cannot clobber newer durable intent");
  assert.equal(newer.snapshot().saved?.phase, "frozen");
});
test("a GET error after successful POST never makes the attempt definitively rejected", async () => {
  const { disk } = storage();
  const s = new NativeBookingSession(scope, disk, async (_p, options) => {
    if (options?.method === "POST") return booking();
    throw Object.assign(new Error("stale server read"), { status: 404, code: "not_found" });
  }, () => requestId);
  await s.restore(); await s.submit(draft, quote);
  assert.equal(s.snapshot().saved?.phase, "frozen"); assert.equal(s.snapshot().saved?.bookingId, bookingId); assert.equal(s.snapshot().booking, null);
});
test("normal creation pins reviewed total; a price race rejects before ledger/provider effects", async () => {
  const { disk } = storage(); let ledger = 0, provider = 0, posts = 0, ids = 0;
  const s = new NativeBookingSession(scope, disk, async (_path, options) => {
    posts++; const body = options?.body as { expectedTotalOre: number };
    assert.equal(body.expectedTotalOre, quote.totalOre);
    const currentTotal = 12000;
    if (body.expectedTotalOre !== currentTotal) throw Object.assign(new Error("Current price changed"), { status: 409, code: "price_quote_changed" });
    ledger++; provider++; return booking({ totalOre: currentTotal, totalPriceSek: 120 });
  }, () => { ids++; return requestId; });
  await s.restore(); await s.submit(draft, quote); await s.submit();
  assert.equal(s.snapshot().saved?.phase, "rejected"); assert.equal(posts, 1); assert.equal(ids, 1); assert.equal(ledger, 0); assert.equal(provider, 0);
});
test("mismatched authoritative funding stays unresolved with child link and exact request, never success", async () => {
  for (const patch of [{ totalOre: 12000, totalPriceSek: 120, swishAmountOre: 12000 }, { walletAppliedOre: 1000, swishAmountOre: 9000 }, { swishAmountOre: 9999 }, { totalPriceSek: 90 }]) {
    const { disk } = storage(); let posts = 0;
    const s = new NativeBookingSession(scope, disk, async (_p, o) => { if (o?.method === "POST") posts++; return booking(patch); }, () => requestId);
    await s.restore(); await s.submit(draft, quote);
    assert.equal(s.snapshot().saved?.bookingId, bookingId); assert.equal(s.snapshot().saved?.phase, "frozen"); assert.equal(s.snapshot().booking, null); assert.equal(await s.closeSettled(), false);
    await s.submit(); assert.equal(posts, 1, "known link recovery is GET only");
  }
});
test("missing wallet/current price, corrupt storage and malformed API data never imply zero or paid", async () => {
  const signal = new AbortController().signal;
  await assert.rejects(loadBookingQuote(async path => path.includes("availability") ? availability : { balanceOre: 0 }, scope, signal));
  await assert.rejects(loadBookingQuote(async path => path.includes("availability") ? { ...availability, dailyPriceSek: undefined } : {}, scope, signal));
  const { disk, map } = storage(); map.set(bookingStorageKey(scope), "not json"); let posts = 0;
  const corrupt = new NativeBookingSession(scope, disk, async () => { posts++; return booking(); }, () => requestId);
  await corrupt.restore(); await corrupt.submit(draft, quote); assert.equal(corrupt.snapshot().loaded, false); assert.equal(posts, 0); assert.equal(map.get(bookingStorageKey(scope)), "not json");
  const other = storage(); const invalid = new NativeBookingSession(scope, other.disk, async () => ({ status: "confirmed" }), () => requestId);
  await invalid.restore(); await invalid.submit(draft, quote); assert.equal(invalid.snapshot().saved?.phase, "frozen"); assert.equal(invalid.snapshot().booking, null);
});
test("renter-only pending funded unexpired editing and immutable refund projections", () => {
  assert.equal(canReplaceRequest(booking(), userId), true);
  assert.equal(canReplaceRequest(booking(), ownerId), false);
  for (const b of [booking({ status: "confirmed" }), booking({ paymentStatus: "unknown" }), booking({ holdExpiresAt: "2020-01-01T00:00:00Z" }), booking({ replacementBookingId: parentId })]) assert.equal(canReplaceRequest(b, userId), false);
  const old = booking({ financialPolicyVersion: "original-source-v1", refundPreference: "original", walletAppliedOre: 2500, swishAmountOre: 7500 });
  const useWallet = { ...draft, useBalance: true };
  assert.equal(quoteBooking(useWallet, availability, 1234, old).projectedWalletOre, 3734);
  assert.equal(quoteBooking(useWallet, availability, 1234, { ...old, refundPreference: "wallet" }).projectedWalletOre, 11234);
  assert.equal(quoteBooking(useWallet, availability, 1234, { ...old, financialPolicyVersion: "legacy-v1" }).projectedWalletOre, 11234);
  assert.equal(quoteBooking(useWallet, { ...availability, checkoutAvailable: false }, 10000, old).swishAmountOre, 0);
});
test("wallet-only payment omits MSS error scenario; 1000-character source is preserved", async () => {
  const { disk } = storage(); let body: Record<string, unknown> = {};
  const source = { ...draft, ...methodPatch("wallet"), note: "a".repeat(1000), paymentScenario: "error" as const };
  const s = new NativeBookingSession(scope, disk, async (_p, o) => { if (o?.method === "POST") body = o.body as Record<string, unknown>; return booking({ walletAppliedOre: 10000, swishAmountOre: 0, fundingSource: "wallet", paymentFlow: "direct" }); }, () => requestId);
  await s.restore(); await s.submit(source, quoteBooking(source, availability, 10000));
  assert.equal(body.paymentScenario, undefined); assert.equal(body.refundPreference, undefined); assert.equal(body.note, source.note); assert.equal(body.expectedTotalOre, 10000); assert.equal(funded(s.snapshot().booking), true);
});
test("auth and idempotency errors never discard uncertain frozen payload", async () => {
  for (const [status, code] of [[401, "unauthorized"], [404, "not_found"], [409, "account_changed"], [409, "idempotency_conflict"], [503, "unavailable"]] as const) {
    const { disk } = storage(); const s = new NativeBookingSession(scope, disk, async () => { throw Object.assign(new Error("error"), { status, code }); }, () => requestId);
    await s.restore(); await s.submit(draft, quote); assert.equal(s.snapshot().saved?.phase, "frozen");
    await s.saveDraft({ ...draft, note: "must not overwrite" }); assert.equal(s.snapshot().saved?.source.note, "");
  }
});
