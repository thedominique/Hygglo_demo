import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_BOOKING_DAYS, addDays, addMonths, inclusiveDays, isBlocked, isSelectable, monthGrid,
  nextSelection, overlapsBlocked, resolveRange, validateRange,
} from "../components/listing-dates";
import { BookingAttempt, classifyBookingFailure } from "../components/listing-booking-flow";

const window = {
  today: "2026-11-27",
  maxDate: "2027-11-27",
  blocked: [{ startDate: "2026-12-05", endDate: "2026-12-07" }],
};

test("inclusive day counts and UTC date arithmetic", () => {
  assert.equal(inclusiveDays("2026-11-27", "2026-11-27"), 1);
  assert.equal(inclusiveDays("2026-11-27", "2026-12-26"), 30);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(inclusiveDays("2027-03-27", "2027-03-29"), 3, "DST changes do not shift UTC dates");
  assert.equal(addMonths("2026-12", 1), "2027-01");
  assert.equal(addMonths("2027-01", -1), "2026-12");
});

test("blocked ranges are inclusive on both ends", () => {
  assert.equal(isBlocked("2026-12-05", window.blocked), true);
  assert.equal(isBlocked("2026-12-07", window.blocked), true);
  assert.equal(isBlocked("2026-12-08", window.blocked), false);
  assert.equal(overlapsBlocked({ startDate: "2026-12-01", endDate: "2026-12-05" }, window.blocked), true);
  assert.equal(overlapsBlocked({ startDate: "2026-12-07", endDate: "2026-12-09" }, window.blocked), true);
  assert.equal(overlapsBlocked({ startDate: "2026-12-01", endDate: "2026-12-04" }, window.blocked), false);
  assert.equal(overlapsBlocked({ startDate: "2026-12-01", endDate: "2026-12-10" }, window.blocked), true, "a range around a booking overlaps");
});

test("selectable days respect server today, maxDate and bookings", () => {
  assert.equal(isSelectable("2026-11-26", window), false);
  assert.equal(isSelectable("2026-11-27", window), true);
  assert.equal(isSelectable("2027-11-27", window), true);
  assert.equal(isSelectable("2027-11-28", window), false);
  assert.equal(isSelectable("2026-12-06", window), false);
});

test("range validation gives clear messages", () => {
  assert.equal(validateRange({ startDate: "2026-11-28", endDate: "2026-12-04" }, window), null);
  assert.match(validateRange({ startDate: "2026-11-28", endDate: "2026-11-27" }, window)!, /on or after/);
  assert.match(validateRange({ startDate: "2026-11-20", endDate: "2026-11-28" }, window)!, /past/);
  assert.match(validateRange({ startDate: "2027-11-20", endDate: "2027-11-30" }, window)!, /latest/);
  assert.match(validateRange({ startDate: "2026-12-04", endDate: "2026-12-06" }, window)!, /unavailable/);
  const longEnd = addDays("2026-12-08", MAX_BOOKING_DAYS);
  assert.match(validateRange({ startDate: "2026-12-08", endDate: longEnd }, window)!, /at most 30 days/);
  assert.equal(validateRange({ startDate: "2026-12-08", endDate: addDays("2026-12-08", MAX_BOOKING_DAYS - 1) }, window), null);
});

test("clicking days selects a start, then an inclusive end", () => {
  let s = nextSelection({ startDate: null, endDate: null }, "2026-12-10");
  assert.deepEqual(s, { startDate: "2026-12-10", endDate: null });
  assert.deepEqual(nextSelection(s, "2026-12-09"), { startDate: "2026-12-09", endDate: null }, "earlier day restarts");
  s = nextSelection(s, "2026-12-10");
  assert.deepEqual(s, { startDate: "2026-12-10", endDate: "2026-12-10" }, "same day is a one-day booking");
  assert.deepEqual(nextSelection(s, "2026-12-20"), { startDate: "2026-12-20", endDate: null }, "a complete range starts over");
});

test("a lone start date resolves to a one-day range and can still extend", () => {
  const first = nextSelection({ startDate: null, endDate: null }, "2026-12-10");
  assert.deepEqual(resolveRange(first), { startDate: "2026-12-10", endDate: "2026-12-10" });
  assert.equal(validateRange(resolveRange(first)!, window), null);
  assert.equal(inclusiveDays("2026-12-10", resolveRange(first)!.endDate), 1);
  assert.deepEqual(resolveRange(nextSelection(first, "2026-12-12")), { startDate: "2026-12-10", endDate: "2026-12-12" });
  assert.equal(resolveRange({ startDate: null, endDate: null }), null);
  assert.ok(validateRange(resolveRange({ startDate: "2026-12-06", endDate: null })!, window), "blocked day");
  assert.ok(validateRange(resolveRange({ startDate: "2026-11-26", endDate: null })!, window), "past day");
});

test("month grid is Monday-first and complete", () => {
  const weeks = monthGrid("2026-12");
  assert.ok(weeks.every((w) => w.length === 7));
  assert.equal(weeks[0][0], null, "1 December 2026 is a Tuesday");
  assert.equal(weeks[0][1], "2026-12-01");
  assert.equal(weeks.flat().filter(Boolean).length, 31);
  assert.equal(monthGrid("2027-02").flat().filter(Boolean).length, 28);
});

test("booking failures: unknown outcomes keep the same request id", () => {
  assert.equal(classifyBookingFailure(null), "unknown");
  assert.equal(classifyBookingFailure(0), "unknown", "market-client network_error");
  assert.equal(classifyBookingFailure(503), "unknown");
  assert.equal(classifyBookingFailure(401), "login");
  assert.equal(classifyBookingFailure(409), "conflict");
  assert.equal(classifyBookingFailure(400), "rejected");

  let n = 0;
  const attempt = new BookingAttempt(() => `id-${++n}`);
  const first = attempt.begin();
  attempt.settle("unknown");
  assert.equal(attempt.pendingUnknown, true);
  assert.equal(attempt.begin(), first, "retry after a network failure reuses the id");
  attempt.settle("success");
  assert.notEqual(attempt.begin(), first, "a new booking gets a new id");
  attempt.settle("conflict");
  assert.equal(attempt.pendingUnknown, false);
  const third = attempt.begin();
  attempt.settle("unknown");
  attempt.abandon();
  assert.notEqual(attempt.begin(), third, "only an explicit abandon drops an unresolved id");
});
