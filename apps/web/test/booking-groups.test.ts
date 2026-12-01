import assert from "node:assert/strict";
import test from "node:test";
import { groupBookings, type GroupableBooking } from "../lib/booking-groups";

const today = "2026-11-27";
let n = 0;
const mk = (status: string, startDate: string, endDate: string, o: Partial<GroupableBooking & { owner: { id: string } }> = {}) =>
  ({ id: `b${++n}`, status, startDate, endDate, createdAt: "2026-11-01T00:00:00Z", owner: { id: "o" }, ...o }) as GroupableBooking;
const ids = (g: ReturnType<typeof groupBookings>, key: string) => g.find((x) => x.key === key)?.items.map((b) => b.id) ?? [];

test("every status lands in its section, in section order, empty ones omitted", () => {
  const list = [
    mk("payment_failed", "2026-12-01", "2026-12-02"), mk("declined", "2026-12-01", "2026-12-02"),
    mk("expired", "2026-12-01", "2026-12-02"), mk("cancelled", "2026-12-01", "2026-12-02"),
    mk("pending_payment", "2026-12-01", "2026-12-02"), mk("pending_approval", "2026-12-01", "2026-12-02"),
    mk("confirmed", "2026-12-01", "2026-12-02"), mk("confirmed", "2026-10-01", "2026-10-02"),
  ];
  const g = groupBookings(list, "r", today);
  assert.deepEqual(g.map((x) => x.key), ["upcoming", "waiting", "past", "closed"]);
  assert.deepEqual(g.map((x) => x.items.length), [1, 2, 1, 4]);
  assert.deepEqual(groupBookings([mk("declined", "2026-12-01", "2026-12-02")], "r", today).map((x) => x.key), ["closed"]);
  assert.deepEqual(groupBookings([], "r", today), []);
});

test("past/upcoming boundary on today's date", () => {
  const endsToday = mk("confirmed", "2026-11-25", today);
  const endedYesterday = mk("confirmed", "2026-11-24", "2026-11-26");
  const startsToday = mk("confirmed", today, "2026-11-29");
  const g = groupBookings([endedYesterday, endsToday, startsToday], "r", today);
  assert.deepEqual(ids(g, "upcoming"), [endsToday.id, startsToday.id]);
  assert.deepEqual(ids(g, "past"), [endedYesterday.id]);
});

test("upcoming soonest start first; past newest end first; closed newest created first", () => {
  const a = mk("confirmed", "2026-12-20", "2026-12-22"), b = mk("confirmed", "2026-11-20", "2026-11-30"), c = mk("confirmed", "2026-12-05", "2026-12-06");
  assert.deepEqual(ids(groupBookings([a, b, c], "r", today), "upcoming"), [b.id, c.id, a.id]);
  const p1 = mk("confirmed", "2026-09-01", "2026-09-03"), p2 = mk("confirmed", "2026-10-01", "2026-10-03"), p3 = mk("confirmed", "2026-08-01", "2026-08-03");
  assert.deepEqual(ids(groupBookings([p1, p2, p3], "r", today), "past"), [p2.id, p1.id, p3.id]);
  const x1 = mk("cancelled", "2026-12-01", "2026-12-02", { createdAt: "2026-10-01T00:00:00Z" });
  const x2 = mk("payment_failed", "2026-12-01", "2026-12-02", { createdAt: "2026-11-20T00:00:00Z" });
  assert.deepEqual(ids(groupBookings([x1, x2], "r", today), "closed"), [x2.id, x1.id]);
});

test("waiting: requests awaiting my approval as owner come first, then by start", () => {
  const mineRenting = mk("pending_approval", "2026-12-01", "2026-12-02", { owner: { id: "other" } });
  const payment = mk("pending_payment", "2026-11-28", "2026-11-29", { owner: { id: "other" } });
  const toApprove = mk("pending_approval", "2027-01-10", "2027-01-11", { owner: { id: "me" } });
  const g = groupBookings([mineRenting, payment, toApprove], "me", today);
  assert.deepEqual(ids(g, "waiting"), [toApprove.id, payment.id, mineRenting.id]);
  // as a plain renter nothing is promoted
  assert.deepEqual(ids(groupBookings([mineRenting, payment, toApprove], "r", today), "waiting"), [payment.id, mineRenting.id, toApprove.id]);
});

test("does not mutate input", () => {
  const list = [mk("confirmed", "2026-12-20", "2026-12-22"), mk("confirmed", "2026-11-28", "2026-11-29")];
  const copy = [...list];
  groupBookings(list, "r", today);
  assert.deepEqual(list, copy);
});
