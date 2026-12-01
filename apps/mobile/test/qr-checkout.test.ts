import assert from "node:assert/strict";
import { test } from "node:test";
import type { Availability, Booking } from "@demo/contracts";
import { NativeBookingSession, blankDraft, bookingStorageKey, digitsOnly, funded, methodPatch, needsChallenge, normalizeDraft, parseSavedBooking, paymentUrl, quoteBooking, validSwishTestNumber, walletOption, type BookingScope, type BookingStorage, type BookingTransport, type SavedBooking } from "../src/lib/native-booking";
import { qrRuns } from "../src/lib/qr";

const userId = "00000000-0000-4000-8000-000000000001";
const ownerId = "00000000-0000-4000-8000-000000000002";
const listingId = "00000000-0000-4000-8000-000000000003";
const bookingId = "00000000-0000-4000-8000-000000000004";
const requestId = "00000000-0000-4000-8000-000000000005";
const parentId = "00000000-0000-4000-8000-000000000006";
const token = "ab".repeat(32);
const phone = "0701234567";
const scope: BookingScope = { userId, listingId, parentId: null };
const availability: Availability = { listingId, owner: { id: ownerId, name: "Owner" }, today: "2026-11-28", maxDate: "2027-11-28", blocked: [], dailyPriceSek: 50, checkoutAvailable: true, checkoutMaxTotalSek: 1000 };
const swish = { ...blankDraft({ startDate: "2026-12-01", endDate: "2026-12-02" }), ...methodPatch("swish") };
const booking = (patch: Partial<Booking> = {}): Booking => ({ id: bookingId, listingId, listingTitle: "Demo drill", renter: { id: userId, name: "Renter" }, owner: { id: ownerId, name: "Owner" }, startDate: swish.startDate, endDate: swish.endDate, days: 2, dailyPriceSek: 50, totalPriceSek: 100, status: "pending_payment", paymentStatus: "not_paid", environment: "mss", payment: null, totalOre: 10000, walletAppliedOre: 0, swishAmountOre: 10000, walletReturnedOre: 0, fundingSource: "swish", ownerCredited: false, approvedAt: null, holdExpiresAt: "2099-12-01T00:00:00Z", createdAt: "2026-11-28T00:00:00Z", paymentFlow: "qr", paymentChoice: null, ...patch });
const mint = (patch: Record<string, unknown> = {}) => ({ token, amountOre: 10000, expiresAt: "2026-11-28T10:10:00.000Z", status: "waiting", scenario: null, ...patch });
function storage() {
  const map = new Map<string, string>();
  const disk: BookingStorage = { get: async key => map.get(key) ?? null, set: async (key, value) => { map.set(key, value); }, remove: async key => { map.delete(key); } };
  return { map, disk };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test("Swedish test-number validation is numeric-only and format-exact", () => {
  for (const ok of ["0701234567", "0739999999", "46701234567"]) assert.equal(validSwishTestNumber(ok), true, ok);
  for (const bad of ["", "070123456", "07012345678", "0812345678", "4670123456", "467012345678", "+46701234567", "070 123 45 67", "0601234567"]) assert.equal(validSwishTestNumber(bad), false, bad);
  assert.equal(digitsOnly("+46 70-123 45 67"), "46701234567");
  assert.equal(digitsOnly("07012345678999"), "07012345678");
});

test("wallet is hidden at zero, disabled unless it covers the whole total, Swish is always offered", () => {
  assert.deepEqual(walletOption(null), { visible: false, enabled: false, reason: null });
  assert.equal(walletOption(quoteBooking(swish, availability, 0)).visible, false);
  const low = walletOption(quoteBooking(swish, availability, 9999));
  assert.equal(low.visible, true); assert.equal(low.enabled, false); assert.match(low.reason!, /99\.99 SEK cannot cover the full 100\.00 SEK/);
  const ok = walletOption(quoteBooking(swish, availability, 10000));
  assert.equal(ok.enabled, true); assert.equal(ok.reason, null);
  const wallet = quoteBooking({ ...swish, ...methodPatch("wallet") }, availability, 25000);
  assert.equal(wallet.walletAppliedOre, 10000); assert.equal(wallet.swishAmountOre, 0);
  assert.equal(quoteBooking(swish, availability, 25000).walletAppliedOre, 0, "Swish pays the whole total, never a mixed split");
});

test("QR request sends paymentFlow qr, no scenario, never the phone; mint is in-memory only with a /pay fragment URL", async () => {
  const { disk, map } = storage(); const calls: { path: string; method?: string; body?: unknown; user?: string }[] = [];
  const transport: BookingTransport = async (path, o) => {
    calls.push({ path, method: o?.method, body: o?.body, user: o?.expectedUserId });
    if (path.endsWith("/payment-challenge")) return mint();
    return booking();
  };
  const s = new NativeBookingSession(scope, disk, transport, () => requestId);
  await s.restore(); await s.submit(swish, quoteBooking(swish, availability, 50000));
  assert.deepEqual(calls.map(c => `${c.method ?? "GET"} ${c.path}`), ["POST /bookings", `GET /bookings/${bookingId}`, `POST /bookings/${bookingId}/payment-challenge`]);
  const body = calls[0].body as Record<string, unknown>;
  assert.equal(body.paymentFlow, "qr"); assert.equal(body.paymentScenario, undefined); assert.equal(body.useBalance, false); assert.equal(body.refundPreference, "original");
  assert.deepEqual(calls[2].body, {}); assert.ok(calls.every(c => c.user === userId));
  const everything = JSON.stringify([...map.values()]) + JSON.stringify(calls.map(c => c.body));
  assert.ok(!everything.includes(phone) && !everything.includes("phone"), "phone never sent or persisted");
  assert.ok(!JSON.stringify([...map.values()]).includes(token), "capability token is never persisted");
  const ch = s.snapshot().challenge!;
  assert.equal(ch.url, `https://dominique-hygglo-demo.fly.dev/pay#token=${token}`); assert.equal(ch.amountOre, 10000);
  assert.equal(funded(s.snapshot().booking), false, "a minted link is not a payment");
  assert.equal(s.snapshot().saved?.phase, "frozen"); assert.equal(await s.closeSettled(), false);
});

test("phone-page outcome reaches the app only through the authoritative booking GET", async () => {
  const { disk } = storage(); let server = booking();
  const s = new NativeBookingSession(scope, disk, async (path) => path.endsWith("/payment-challenge") ? mint() : server, () => requestId);
  await s.restore(); await s.submit(swish, quoteBooking(swish, availability, 0));
  assert.ok(s.snapshot().challenge);
  server = booking({ paymentChoice: "success", paymentStatus: "pending" }); await s.check();
  assert.equal(s.snapshot().challenge, null, "chosen gate drops the link"); assert.equal(funded(s.snapshot().booking), false);
  server = booking({ paymentChoice: "success", status: "pending_approval", paymentStatus: "paid" }); await s.check();
  assert.equal(funded(s.snapshot().booking), true); assert.equal(s.snapshot().saved?.phase, "settled");
  const failed = new NativeBookingSession({ ...scope, listingId }, storage().disk, async (path) => path.endsWith("/payment-challenge") ? mint() : server, () => requestId);
  server = booking(); await failed.restore(); await failed.submit(swish, quoteBooking(swish, availability, 0));
  server = booking({ paymentChoice: "error", status: "payment_failed", paymentStatus: "failed" }); await failed.check();
  assert.equal(funded(failed.snapshot().booking), false); assert.equal(failed.snapshot().booking?.status, "payment_failed");
});

test("mint guards: chosen/unknown/direct never mint; wrong amount or malformed token is refused; 409 falls back to GET", async () => {
  assert.equal(needsChallenge(booking()), true);
  for (const b of [booking({ paymentChoice: "success" }), booking({ paymentChoice: "error" }), booking({ paymentStatus: "unknown" }), booking({ paymentFlow: "direct" }), booking({ paymentFlow: undefined }), booking({ status: "pending_approval", paymentStatus: "paid" }), booking({ swishAmountOre: 0, walletAppliedOre: 10000 })]) assert.equal(needsChallenge(b), false);
  for (const bad of [mint({ amountOre: 9999 }), mint({ token: "AB".repeat(32) }), mint({ token: "ab" }), { ...mint(), extra: 1 }]) {
    const s = new NativeBookingSession(scope, storage().disk, async path => path.endsWith("/payment-challenge") ? bad : booking(), () => requestId);
    await s.restore(); await s.submit(swish, quoteBooking(swish, availability, 0));
    assert.equal(s.snapshot().challenge, null); assert.match(s.snapshot().challengeError!, /Nothing was paid/);
  }
  let gets = 0; let chosen = false;
  const s = new NativeBookingSession(scope, storage().disk, async (path, o) => {
    if (path.endsWith("/payment-challenge")) { chosen = true; throw Object.assign(new Error("conflict"), { status: 409, code: "payment_choice_made" }); }
    if (!o?.method) gets++;
    return chosen ? booking({ paymentChoice: "success", paymentStatus: "pending" }) : booking();
  }, () => requestId);
  await s.restore(); await s.submit(swish, quoteBooking(swish, availability, 0));
  assert.equal(gets, 2, "refused mint re-reads the booking"); assert.equal(needsChallenge(s.snapshot().booking), false);
  await s.mintChallenge(); assert.equal(s.snapshot().challenge, null, "never re-mints a chosen gate");
});

test("restart and session change: no automatic mint on mount; prior-session token is never reused", async () => {
  const { disk } = storage(); const calls: string[] = [];
  const transport: BookingTransport = async (path, o) => { calls.push(`${o?.method ?? "GET"} ${path}`); return path.endsWith("/payment-challenge") ? mint() : booking(); };
  const first = new NativeBookingSession(scope, disk, transport, () => requestId);
  await first.restore(); await first.submit(swish, quoteBooking(swish, availability, 0)); first.dispose();
  calls.length = 0;
  const second = new NativeBookingSession(scope, disk, transport, () => { throw new Error("no new request ID"); });
  await second.restore();
  assert.deepEqual(calls, [`GET /bookings/${bookingId}`], "mount only reads"); assert.equal(second.snapshot().challenge, null);
  await second.mintChallenge(); assert.ok(second.snapshot().challenge);
  second.clearChallenge(); assert.equal(second.snapshot().challenge, null);
  let release!: (v: unknown) => void;
  const slow = new NativeBookingSession(scope, disk, async (path) => path.endsWith("/payment-challenge") ? new Promise(r => { release = r; }) : booking(), () => requestId);
  await slow.restore(); const pending = slow.mintChallenge(); await tick();
  slow.clearChallenge(); release(mint()); await pending;
  assert.equal(slow.snapshot().challenge, null, "a mint that finished after a session change is discarded");
  let current = true; const switched = new NativeBookingSession(scope, disk, async (path) => { if (path.endsWith("/payment-challenge")) current = false; return path.endsWith("/payment-challenge") ? mint() : booking(); }, () => requestId, () => current);
  await switched.restore(); await switched.mintChallenge();
  assert.equal(switched.snapshot().challenge, null, "account switch during mint shows nothing");
});

test("QR request returned as direct (or direct as QR) stays unresolved, never a receipt", async () => {
  const s = new NativeBookingSession(scope, storage().disk, async (path) => path.endsWith("/payment-challenge") ? mint() : booking({ paymentFlow: "direct", status: "pending_approval", paymentStatus: "paid" }), () => requestId);
  await s.restore(); await s.submit(swish, quoteBooking(swish, availability, 0));
  assert.equal(s.snapshot().booking, null); assert.equal(s.snapshot().saved?.phase, "frozen"); assert.equal(await s.closeSettled(), false);
});

test("replacement uses the same QR gate inside request and mints for the child", async () => {
  const original = booking({ id: parentId, status: "pending_approval", paymentStatus: "paid", financialPolicyVersion: "original-source-v1", refundPreference: "original", holdExpiresAt: "2099-01-01T00:00:00.000Z" });
  const child = booking({ replacesBookingId: parentId });
  const calls: { path: string; body?: unknown }[] = [];
  const s = new NativeBookingSession({ ...scope, parentId }, storage().disk, async (path, o) => { calls.push({ path, body: o?.body }); return path.endsWith("/payment-challenge") ? mint() : child; }, () => requestId);
  await s.restore(); await s.submit(swish, quoteBooking(swish, availability, 0, original));
  assert.deepEqual(calls.map(c => c.path), [`/bookings/${parentId}/replace`, `/bookings/${bookingId}`, `/bookings/${bookingId}/payment-challenge`]);
  const request = (calls[0].body as { request: Record<string, unknown> }).request;
  assert.equal(request.paymentFlow, "qr"); assert.equal(request.paymentScenario, undefined);
  assert.ok(s.snapshot().challenge);
});

test("legacy mixed direct checkout restores and retries its exact frozen payload, scenario included, never as QR", async () => {
  const { disk, map } = storage();
  const legacySource = { startDate: swish.startDate, endDate: swish.endDate, note: "legacy", useBalance: true, refundPreference: "original" as const, paymentScenario: "error" as const };
  const payload = { listingId, requestId, startDate: swish.startDate, endDate: swish.endDate, note: "legacy", useBalance: true, expectedWalletAppliedOre: 2000, expectedTotalOre: 10000, refundPreference: "original", paymentScenario: "error" };
  const saved: SavedBooking = { version: 1, scope, source: legacySource, payloadJson: JSON.stringify(payload), quotedTotalOre: 10000, bookingId: null, phase: "frozen" };
  map.set(bookingStorageKey(scope), JSON.stringify(saved));
  assert.doesNotThrow(() => parseSavedBooking(map.get(bookingStorageKey(scope))!, scope));
  const bodies: unknown[] = []; const paths: string[] = [];
  const legacy = booking({ paymentFlow: "direct", walletAppliedOre: 2000, swishAmountOre: 8000, fundingSource: "mixed", status: "payment_failed", paymentStatus: "failed" } as Partial<Booking>);
  const s = new NativeBookingSession(scope, disk, async (path, o) => { paths.push(path); if (o?.method === "POST") bodies.push(o.body); return legacy; }, () => { throw new Error("legacy retry reuses its ID"); });
  await s.restore(); assert.equal(paths.length, 0, "unlinked frozen payload never auto-posts on mount");
  await s.submit();
  assert.deepEqual(bodies, [payload]); assert.ok(!paths.some(p => p.endsWith("/payment-challenge")));
  assert.equal(s.snapshot().booking?.status, "payment_failed"); assert.equal(s.snapshot().challenge, null);
  const draftOnly = normalizeDraft(legacySource);
  assert.equal("paymentScenario" in draftOnly, false); assert.equal(draftOnly.method, null);
});

test("submit refuses missing/inconsistent method choices before any persistence or POST", async () => {
  const { disk, map } = storage(); let posts = 0;
  const s = new NativeBookingSession(scope, disk, async () => { posts++; return booking(); }, () => requestId);
  await s.restore();
  const none = { ...swish, method: null };
  await s.submit(none, quoteBooking(none, availability, 50000)); assert.match(s.snapshot().error!, /Choose Swish or wallet/);
  const lowWallet = { ...swish, ...methodPatch("wallet") };
  await s.submit(lowWallet, quoteBooking(lowWallet, availability, 5000)); assert.match(s.snapshot().error!, /does not cover/);
  assert.equal(posts, 0); assert.equal(map.size, 0);
});

test("local QR matrix has finder patterns and stays compact enough to render", () => {
  const { size, rows } = qrRuns(paymentUrl(token));
  assert.equal(size, 41); // version 6 for the 95-character URL
  assert.deepEqual(rows[0][0], [0, 7]); assert.deepEqual(rows[0].at(-1), [size - 7, 7]);
  assert.deepEqual(rows[size - 1][0], [0, 7]);
  assert.ok(rows.flat().length < 700, "run-length rendering keeps view count small");
});
