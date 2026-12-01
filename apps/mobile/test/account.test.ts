import assert from "node:assert/strict";
import { test } from "node:test";
import type { Booking, WalletPayout, WalletResponse } from "@demo/contracts";
import { requestRows, rentalStatus, parseAmountOre, oreLabel, responseTimeLeft, pendingEarningsOre } from "../src/lib/account";
import { AccountPayout } from "../src/lib/account-payout";
import { performAccountAction } from "../src/lib/account-action";
import { createMarketRequest } from "../src/lib/market";

const userId = "00000000-0000-4000-8000-000000000001";
const otherId = "00000000-0000-4000-8000-000000000002";
const uuid = "00000000-0000-4000-8000-000000000003";
const now = "2026-11-28T12:00:00.000Z";
function booking(patch: Partial<Booking> = {}): Booking {
  return { id: uuid, listingId: uuid, listingTitle: "Demo drill", renter: { id: otherId, name: "Renter" }, owner: { id: userId, name: "Owner" }, days: 3,
    dailyPriceSek: 100, totalPriceSek: 300, totalOre: 30000, walletAppliedOre: 0, swishAmountOre: 30000, walletReturnedOre: 0, fundingSource: "swish",
    startDate: "2026-11-28", endDate: "2026-11-30", status: "pending_approval", paymentStatus: "paid", ownerCredited: false, payment: null, environment: "mss",
    financialPolicyVersion: "original-source-v1", ownerEarningsStatus: "pending", approvedAt: null, holdExpiresAt: "2026-11-28T14:30:00.000Z", createdAt: now,
    ...patch };
}
test("incoming, waiting, bookings and history are disjoint and identity scoped", () => {
  const incoming = booking();
  const outgoing = booking({ id: "out", owner: { id: otherId, name: "Other" }, renter: { id: userId, name: "Me" } });
  const ongoing = booking({ id: "ongoing", status: "confirmed" });
  const complete = booking({ id: "complete", status: "confirmed", ownerEarningsStatus: "available" });
  const declined = booking({ id: "declined", status: "declined" });
  const foreign = booking({ id: "foreign", owner: { id: "not-me", name: "No" } });
  const all = [incoming, outgoing, ongoing, complete, declined, foreign];
  assert.deepEqual(requestRows(all, userId, "incoming", "2026-11-28").map(b => b.id), [incoming.id]);
  assert.deepEqual(requestRows(all, userId, "outgoing", "2026-11-28").map(b => b.id), [outgoing.id]);
  assert.deepEqual(requestRows(all, userId, "bookings", "2026-11-28").map(b => b.id), [ongoing.id]);
  assert.equal(requestRows(all, userId, "history", "2026-11-28").length, 2);
  assert.equal(rentalStatus(ongoing, "2026-11-28"), "Ongoing");
  assert.equal(rentalStatus(complete, "2026-11-28"), "Completed");
});
test("response expiry uses persisted hours and partial minutes", () => {
  assert.equal(responseTimeLeft("2026-11-28T14:30:00Z", Date.parse(now)), "2 hours left");
  assert.equal(responseTimeLeft("2026-11-28T12:00:01Z", Date.parse(now)), "1 minute left");
  assert.equal(responseTimeLeft(now, Date.parse(now)), "Expired");
});
test("amounts use integer öre without floating point rounding", () => {
  assert.equal(parseAmountOre("0.29"), 29);
  assert.equal(parseAmountOre("1000.01"), 100001);
  for (const value of ["1.234", "1e2", "-1", "0", "NaN", "9007199254740993"]) assert.equal(parseAmountOre(value), null);
  assert.equal(oreLabel(1029), "10.29 SEK");
});
test("owner earnings remain pending until API completion facts", () => {
  const pricing = { ownerNetOre: 9000 } as Booking["pricing"];
  assert.equal(pendingEarningsOre([booking({ status: "confirmed", pricing })], userId), 9000);
  assert.equal(pendingEarningsOre([booking({ status: "confirmed", pricing, ownerEarningsStatus: "available", ownerCredited: true })], userId), 0);
});
const payout = (status: WalletPayout["status"]): WalletPayout => ({ id: uuid, requestId: uuid, amountOre: 1234, status, environment: "mss", createdAt: now, updatedAt: now });
function memoryStorage() {
  const map = new Map<string, string>();
  return { map, getItem: async (key: string) => map.get(key) ?? null, setItem: async (key: string, value: string) => { map.set(key, value); }, removeItem: async (key: string) => { map.delete(key); } };
}
test("unknown payout survives remount, retries same UUID and never silently duplicates", async () => {
  const storage = memoryStorage();
  const calls: Array<{ path: string; body?: unknown; expectedUserId: string }> = [];
  let fail = true;
  const transport = async (path: string, options: { body?: unknown; expectedUserId: string }) => {
    calls.push({ path, ...options });
    assert.equal(storage.map.size, 1, "persist intent before network");
    if (fail) { fail = false; throw new Error("connection lost"); }
    return payout("UNKNOWN");
  };
  const first = new AccountPayout(userId, storage, transport, () => uuid);
  await first.restore(); await first.prepare(1234);
  await assert.rejects(first.submit(new AbortController().signal), /connection lost/);
  const resumed = new AccountPayout(userId, storage, transport, () => { throw new Error("must not generate another UUID"); });
  assert.deepEqual(await resumed.restore(), { requestId: uuid, amountOre: 1234 });
  await assert.rejects(resumed.prepare(2000), /existing withdrawal/);
  await resumed.submit(new AbortController().signal);
  assert.deepEqual(calls[0].body, calls[1].body);
  assert.equal(calls[1].expectedUserId, userId);
  assert.equal(storage.map.size, 1, "unknown remains reserved");
  await resumed.reconcile({ payouts: [payout("PAID")] } as WalletResponse);
  assert.equal(storage.map.size, 0);
});
test("known withdrawal checks GET; concurrent presses and failed storage never send another POST", async () => {
  const storage = memoryStorage();
  let release!: (value: unknown) => void;
  let count = 0;
  const controller = new AccountPayout(userId, storage, async (path, opts) => { count++; assert.equal(path, `/wallet/payouts/${uuid}`); assert.equal(opts.method, "GET"); return new Promise(resolve => { release = resolve; }); }, () => uuid);
  await controller.restore(); await controller.prepare(1234);
  const pending = controller.submit(new AbortController().signal, payout("UNKNOWN"));
  await assert.rejects(controller.submit(new AbortController().signal), /already being checked/);
  release(payout("PAID")); await pending;
  assert.equal(count, 1);
  assert.equal(controller.current, null);
  const blocked = new AccountPayout(userId, { ...storage, setItem: async () => { throw new Error("storage unavailable"); } }, async () => { throw new Error("must not send"); }, () => uuid);
  await blocked.restore(); await assert.rejects(blocked.prepare(1234), /storage unavailable/);
  assert.equal(blocked.current, null);
});
test("payout storage is separated per account and aborted actions never POST", async () => {
  const storage = memoryStorage();
  const a = new AccountPayout(userId, storage, async () => { throw new Error("must not send"); }, () => uuid);
  const b = new AccountPayout(otherId, storage, async () => { throw new Error("must not send"); }, () => uuid);
  await a.restore(); await a.prepare(1234); assert.equal(await b.restore(), null);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(a.submit(abort.signal), /closed/);
});
test("approve, decline and completion use existing guarded endpoints and propagate server blocks", async () => {
  const paths: string[] = [];
  const request = createMarketRequest(async (url, options) => {
    paths.push(url);
    assert.equal(options?.method, "POST");
    assert.equal((options?.headers as Record<string, string>)["X-Demo-Expected-User"], userId);
    assert.equal(options?.body, "{}");
    return new Response(JSON.stringify(url.endsWith("/complete") ? { error: { code: "completion_unavailable" } } : booking()), { status: url.endsWith("/complete") ? 409 : 200 });
  }, "https://fixture.invalid");
  for (const decision of ["approve", "decline"] as const) {
    assert.equal(await performAccountAction({ path: `/bookings/${uuid}/${decision}`, userId, method: "POST", body: {}, signal: new AbortController().signal, isCurrent: () => true, request }), true);
  }
  await assert.rejects(performAccountAction({ path: `/bookings/${uuid}/complete`, userId, method: "POST", body: {}, signal: new AbortController().signal, isCurrent: () => true, request }), (error: unknown) => !!error && typeof error === "object" && "code" in error && error.code === "completion_unavailable");
  assert.equal(paths.length, 3);
});
test("account switch or unmount discards a late success; stale actions cannot begin", async () => {
  let current = true;
  let sent = 0;
  let release!: (raw: unknown) => void;
  let parsed = false;
  const request = async () => { sent++; return new Promise(resolve => { release = resolve; }); };
  const pending = performAccountAction({ path: "/auth/account", userId, method: "DELETE", signal: new AbortController().signal, isCurrent: () => current, request, parse: () => { parsed = true; } });
  current = false; release({ ok: true });
  assert.equal(await pending, false);
  assert.equal(parsed, false);
  assert.equal(await performAccountAction({ path: "/auth/account", userId, method: "DELETE", signal: new AbortController().signal, isCurrent: () => current, request }), false);
  assert.equal(sent, 1);
});
test("late terminal response from disposed payout controller cannot erase a newer saved intent", async () => {
  for (const abortOld of [true, false]) {
    const storage = memoryStorage();
    const secondId = "00000000-0000-4000-8000-000000000004";
    let release!: (raw: unknown) => void;
    const old = new AccountPayout(userId, storage, async () => new Promise(resolve => { release = resolve; }), () => uuid);
    await old.restore(); await old.prepare(1234);
    const lifetime = new AbortController();
    const late = old.submit(lifetime.signal);
    const outcome = late.catch(error => error);
    if (abortOld) lifetime.abort();
    const resumed = new AccountPayout(userId, storage, async () => payout("PAID"), () => secondId);
    await resumed.restore();
    await resumed.submit(new AbortController().signal, payout("UNKNOWN"));
    assert.equal(resumed.current, null);
    await resumed.prepare(5678);
    release(payout("PAID")); await outcome;
    const persisted = [...storage.map.values()].map(raw => JSON.parse(raw));
    assert.deepEqual(persisted, [{ requestId: secondId, amountOre: 5678 }], `new intent survives old ${abortOld ? "aborted" : "unaborted"} response`);
    assert.deepEqual(resumed.current, { requestId: secondId, amountOre: 5678 });
  }
});
test("queued terminal removal cannot run after a new intent has been written", async () => {
  const storage = memoryStorage();
  let releaseRemove!: () => void;
  let removalStarted!: () => void;
  const started = new Promise<void>(resolve => { removalStarted = resolve; });
  const delayed = { ...storage, removeItem: async (key: string) => { removalStarted(); await new Promise<void>(resolve => { releaseRemove = resolve; }); storage.map.delete(key); } };
  const old = new AccountPayout(userId, delayed, async () => payout("PAID"), () => uuid);
  await old.restore(); await old.prepare(1234);
  const clearing = old.reconcile({ payouts: [payout("PAID")] } as WalletResponse);
  await started;
  const nextId = "00000000-0000-4000-8000-000000000004";
  const resumed = new AccountPayout(userId, storage, async () => payout("UNKNOWN"), () => nextId);
  const preparing = resumed.restore().then(() => resumed.prepare(5678));
  releaseRemove();
  await clearing; await preparing;
  assert.deepEqual([...storage.map.values()].map(raw => JSON.parse(raw)), [{ requestId: nextId, amountOre: 5678 }]);
});
