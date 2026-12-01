import assert from "node:assert/strict";
import test from "node:test";
import { bookingSchema, type Booking } from "@demo/contracts";
import { accountToday, buildAccountOverview } from "../lib/account-overview";
import { canComplete, paymentLabel, pendingEarningsOre } from "../lib/booking-ui";

const userId = "00000000-0000-4000-8000-000000000001";
const otherId = "00000000-0000-4000-8000-000000000002";
const strangerId = "00000000-0000-4000-8000-000000000003";
const today = "2026-11-27";
const base: Booking = bookingSchema.parse({
  id: "00000000-0000-4000-8000-000000000004", listingId: "00000000-0000-4000-8000-000000000005",
  listingTitle: "Fictional drill", renter: { id: otherId, name: "Renter" }, owner: { id: userId, name: "Owner" },
  startDate: "2026-11-28", endDate: "2026-11-29", days: 2, dailyPriceSek: 150, totalPriceSek: 300,
  status: "confirmed", paymentStatus: "paid", environment: "mss", payment: null,
  totalOre: 30000, walletAppliedOre: 10000, swishAmountOre: 20000, walletReturnedOre: 0,
  fundingSource: "mixed", ownerCredited: false, approvedAt: null, holdExpiresAt: null, createdAt: "2026-11-27T12:00:00Z",
});
const booking = (id: string, changes: Partial<Booking> = {}): Booking => ({ ...base, id, ...changes });
const asRenter = { renter: base.owner, owner: base.renter };
const pendingOwner: Partial<Booking> = {
  financialPolicyVersion: "original-source-v1", ownerEarningsStatus: "pending",
  pricing: { policyVersion: "owner20-v1", rentalSubtotalOre: 30000, renterBookingFeeOre: 0, ownerServiceFeeOre: 6789, ownerNetOre: 23211, totalChargeOre: 30000 },
};
const overview = (bookings: readonly Booking[], balanceOre?: number | null) => buildAccountOverview({ bookings, userId, today, balanceOre });
const ids = (rows: readonly Booking[]) => rows.map((b) => b.id);

test("empty account and unknown or zero wallet have no fabricated lead", () => {
  for (const balance of [undefined, null, 0]) {
    assert.deepEqual(overview([], balance), {
      approvals: [], paymentChecks: [], upcoming: [], waiting: [], past: [], closed: [], pendingEarningsOre: 0,
      lead: { kind: "empty", count: 0, booking: null },
    });
  }
  assert.deepEqual(overview([], 12345).lead, { kind: "wallet", count: 0, booking: null });
});

test("account calendar uses Stockholm across UTC midnight and daylight saving", () => {
  assert.equal(accountToday(new Date("2026-11-27T22:59:59Z")), "2026-11-27");
  assert.equal(accountToday(new Date("2026-11-27T23:00:00Z")), "2026-11-28");
  assert.equal(accountToday(new Date("2026-06-01T21:59:59Z")), "2026-06-01");
  assert.equal(accountToday(new Date("2026-06-01T22:00:00Z")), "2026-06-02");
  assert.equal(accountToday(new Date("2026-03-29T01:00:00Z")), "2026-03-29");
});

test("both roles get disjoint actionable, waiting, upcoming, past and closed rows", () => {
  const ownerApproval = booking("approval", { status: "pending_approval" });
  const renterPayment = booking("payment", { ...asRenter, status: "pending_payment", paymentStatus: "pending" });
  const renterWaiting = booking("renter-waiting", { ...asRenter, status: "pending_approval" });
  const ownerWaiting = booking("owner-waiting", { status: "pending_payment", paymentStatus: "unknown" });
  const future = booking("future", asRenter);
  const past = booking("past", { startDate: "2026-11-20", endDate: "2026-11-26" });
  const closed = booking("closed", { status: "cancelled" });
  const rows = [ownerApproval, renterPayment, renterWaiting, ownerWaiting, future, past, closed];
  const result = overview(rows);
  assert.deepEqual(ids(result.approvals), ["approval"]);
  assert.deepEqual(ids(result.paymentChecks), ["payment"]);
  assert.deepEqual(ids(result.waiting), ["owner-waiting", "renter-waiting"]);
  assert.deepEqual(ids(result.upcoming), ["future"]);
  assert.deepEqual(ids(result.past), ["past"]);
  assert.deepEqual(ids(result.closed), ["closed"]);
  const grouped = [result.approvals, result.paymentChecks, result.waiting, result.upcoming, result.past, result.closed].flat();
  assert.equal(new Set(grouped).size, rows.length);
  assert.equal(grouped.length, rows.length);
});

test("lead priority is approvals, payment checks, upcoming, waiting, earnings, wallet", () => {
  const approval = booking("approval", { status: "pending_approval" });
  const payment = booking("payment", { ...asRenter, status: "pending_payment", paymentStatus: "unknown" });
  const upcoming = booking("upcoming");
  const waiting = booking("waiting", { ...asRenter, status: "pending_approval" });
  const earnings = booking("earnings", { ...pendingOwner, startDate: "2026-11-20", endDate: "2026-11-26" });
  const rows = [approval, payment, upcoming, waiting, earnings];
  const expected = ["approvals", "payment-check", "upcoming", "waiting", "earnings"];
  for (let index = 0; index < rows.length; index++) {
    const result = overview(rows.slice(index), 90000);
    assert.equal(result.lead.kind, expected[index]);
    assert.equal(result.lead.booking, rows[index]);
    assert.equal(result.lead.count, 1);
  }
  assert.equal(overview([], 90000).lead.kind, "wallet");
});

test("approval deadline is chronological, then start date, then stable id; absent deadlines last", () => {
  const approval = (id: string, holdExpiresAt: string | null, startDate = "2026-12-02") => booking(id, { status: "pending_approval", holdExpiresAt, startDate });
  const rows = [
    approval("missing", null, "2026-11-27"),
    approval("later", "2026-11-28T09:00:00Z"),
    approval("b", "2026-11-28T10:00:00+02:00"),
    approval("a", "2026-11-28T08:00:00Z"),
    approval("earlier-start", "2026-11-28T08:00:00Z", "2026-12-01"),
    approval("soonest", "2026-11-27T18:00:00Z", "2026-12-20"),
  ];
  const result = overview(rows);
  assert.deepEqual(ids(result.approvals), ["soonest", "earlier-start", "a", "b", "later", "missing"]);
  assert.equal(result.lead.count, rows.length);
  assert.equal(result.lead.booking, rows[5]);
});

test("upcoming includes active and end-today bookings before future dates, with deterministic ties", () => {
  const rows = [booking("b"), booking("a"), booking("later", { startDate: "2026-12-01" }),
    booking("active", { startDate: "2026-11-25", endDate: today }),
    booking("ended", { startDate: "2026-11-20", endDate: "2026-11-26" })];
  const result = overview(rows);
  assert.deepEqual(ids(result.upcoming), ["active", "a", "b", "later"]);
  assert.deepEqual(ids(result.past), ["ended"]);
  assert.equal(result.lead.booking, rows[3]);
  assert.equal(result.lead.count, 4);
});

test("payment checks and waiting sort nearest start first and tie by id", () => {
  for (const status of ["pending_payment", "pending_approval"] as const) {
    const rows = [booking("b", { ...asRenter, status }), booking("a", { ...asRenter, status }),
      booking("soon", { ...asRenter, status, startDate: today })];
    const result = overview(rows);
    assert.deepEqual(ids(status === "pending_payment" ? result.paymentChecks : result.waiting), ["soon", "a", "b"]);
    assert.equal(result.lead.booking, rows[2]);
    assert.equal(result.lead.count, 3);
  }
});

test("past and closed preserve newest-first history order with stable id ties", () => {
  const past = (id: string, startDate: string, endDate: string) => booking(id, { startDate, endDate });
  const closed = (id: string, createdAt: string, startDate = "2026-12-01") => booking(id, { status: "expired", createdAt, startDate });
  const rows = [
    past("old", "2026-10-01", "2026-10-10"), past("b", "2026-11-20", "2026-11-26"),
    past("a", "2026-11-20", "2026-11-26"), past("earlier-start", "2026-11-19", "2026-11-26"),
    closed("old-closed", "2026-10-01T00:00:00Z"), closed("closed-b", "2026-11-27T00:00:00Z"),
    closed("closed-a", "2026-11-27T00:00:00Z"), closed("closed-earlier-start", "2026-11-27T00:00:00Z", "2026-11-28"),
  ];
  const result = overview(rows);
  assert.deepEqual(ids(result.past), ["a", "b", "earlier-start", "old"]);
  assert.deepEqual(ids(result.closed), ["closed-a", "closed-b", "closed-earlier-start", "old-closed"]);
  assert.deepEqual(overview([...rows].reverse()), result);
});

test("definitive closed statuses stay closed even when rental dates are future", () => {
  const rows = (["payment_failed", "declined", "expired", "cancelled"] as const).map((status) => booking(status, { status }));
  const result = overview(rows);
  assert.equal(result.closed.length, 4);
  assert.equal(result.upcoming.length + result.waiting.length + result.approvals.length + result.paymentChecks.length, 0);
  assert.equal(result.lead.kind, "empty");
});

test("new-policy completed future rows are past for both roles, never an upcoming rental", () => {
  for (const role of [{}, asRenter]) {
    const completed = booking("completed", { ...role, financialPolicyVersion: "original-source-v1", ownerEarningsStatus: "available", ownerCredited: true });
    const result = overview([completed]);
    assert.deepEqual(result.past, [completed]);
    assert.deepEqual(result.upcoming, []);
    assert.equal(result.lead.kind, "empty");
  }
});

test("legacy owner credit is approval credit, not completion; only explicit new available counts", () => {
  const rows = [
    booking("legacy", { financialPolicyVersion: "legacy-v1", ownerCredited: true, ownerEarningsStatus: "available" }),
    booking("unstamped", { ownerCredited: true }),
    booking("new-credit-only", { financialPolicyVersion: "original-source-v1", ownerCredited: true, ownerEarningsStatus: "pending" }),
    booking("new-available", { financialPolicyVersion: "original-source-v1", ownerEarningsStatus: "available" }),
  ];
  const result = overview(rows);
  assert.deepEqual(ids(result.upcoming), ["legacy", "new-credit-only", "unstamped"]);
  assert.deepEqual(ids(result.past), ["new-available"]);
});

test("legacy confirmed not-paid, unknown and pending payment preserve facts, not success", () => {
  for (const paymentStatus of ["not_paid", "unknown", "pending"] as const) {
    const row = booking(paymentStatus, { paymentStatus, financialPolicyVersion: "legacy-v1" });
    const result = overview([row]);
    assert.equal(result.upcoming[0], row);
    assert.equal(result.lead.booking?.paymentStatus, paymentStatus);
    assert.equal(result.pendingEarningsOre, 0);
    assert.equal(canComplete(result.lead.booking!, userId), false);
    assert.doesNotMatch(paymentLabel(result.lead.booking!), /^Paid|success/i);
  }
  for (const paymentStatus of ["pending", "unknown"] as const) {
    const row = booking("check", { ...asRenter, status: "pending_payment", paymentStatus });
    assert.equal(overview([row]).lead.kind, "payment-check");
    assert.equal(overview([row]).lead.booking, row);
  }
});

test("earnings use persisted owner nets and existing completion semantics, never rental-price arithmetic", () => {
  const due = booking("due", { ...pendingOwner, startDate: "2026-11-20", endDate: "2026-11-26" });
  const due2 = booking("due-2", { ...due, id: "due-2", pricing: { ...due.pricing!, ownerNetOre: 1234 } });
  const excluded = [
    booking("renter", { ...due, ...asRenter, id: "renter" }),
    booking("legacy", { ...due, id: "legacy", financialPolicyVersion: "legacy-v1" }),
    booking("unknown", { ...due, id: "unknown", paymentStatus: "unknown" }),
    booking("credited", { ...due, id: "credited", ownerCredited: true }),
    booking("completed", { ...due, id: "completed", ownerEarningsStatus: "available" }),
    booking("closed", { ...due, id: "closed", status: "expired" }),
  ];
  const rows = [due2, ...excluded, due];
  const result = overview(rows, 50000);
  assert.equal(result.pendingEarningsOre, 24445);
  assert.equal(result.pendingEarningsOre, pendingEarningsOre(rows, userId));
  assert.equal(result.lead.kind, "earnings");
  assert.equal(result.lead.count, 2);
  assert.equal(result.lead.booking, due);
  assert.ok(canComplete(result.lead.booking!, userId));
});

test("future pending earnings stay pending without outranking upcoming or waiting", () => {
  const future = booking("future", pendingOwner);
  assert.equal(overview([future]).pendingEarningsOre, 23211);
  assert.equal(overview([future]).lead.kind, "upcoming");
  const due = booking("due", { ...pendingOwner, startDate: "2026-11-20", endDate: "2026-11-26" });
  const waiting = booking("waiting", { ...asRenter, status: "pending_approval" });
  assert.equal(overview([due, waiting]).lead.kind, "waiting");
  const missingPricing = booking("missing", { ...due, id: "missing", pricing: undefined });
  assert.equal(overview([missingPricing]).pendingEarningsOre, 0);
  assert.equal(overview([missingPricing]).lead.kind, "empty");
});

test("switching accounts filters stale unrelated records, including pending earnings", () => {
  const rows = [booking("approval", { status: "pending_approval" }), booking("due", { ...pendingOwner, endDate: "2026-11-26" })];
  const owner = overview(rows);
  const renter = buildAccountOverview({ bookings: rows, userId: otherId, today });
  const stranger = buildAccountOverview({ bookings: rows, userId: strangerId, today });
  assert.equal(owner.approvals.length, 1);
  assert.equal(owner.pendingEarningsOre, 23211);
  assert.equal(renter.approvals.length, 0);
  assert.equal(renter.waiting.length, 1);
  assert.equal(renter.pendingEarningsOre, 0);
  assert.deepEqual(stranger, overview([]));
});

test("unrelated unread messages cannot affect the booking lead", () => {
  const args = { bookings: [booking("future")], userId, today };
  const withUnread = { ...args, unreadCount: 999, notifications: [{ bookingId: "unrelated", readAt: null }] };
  assert.deepEqual(buildAccountOverview(withUnread), buildAccountOverview(args));
});

test("does not mutate input arrays or records and returns persisted object identities", () => {
  const first = booking("z");
  const second = booking("a");
  Object.freeze(first); Object.freeze(second);
  const rows = Object.freeze([first, second]);
  const before = JSON.stringify(rows);
  const result = overview(rows);
  assert.equal(JSON.stringify(rows), before);
  assert.deepEqual(ids(rows), ["z", "a"]);
  assert.equal(result.upcoming[0], second);
  assert.equal(result.upcoming[1], first);
  assert.equal(result.lead.booking, second);
  assert.deepEqual(overview([...rows].reverse()), result);
});

test("preview: first two by priority, counts refer to the full set, past/closed never fill it", async () => {
  const { accountBookingGroups, accountBookingPreview } = await import("../lib/account-overview");
  const approval = booking("p-approval", { status: "pending_approval", paymentStatus: "paid" });
  const later = booking("p-later", { status: "confirmed", startDate: "2027-03-01", endDate: "2027-03-02" });
  const sooner = booking("p-sooner", { ...asRenter, status: "confirmed", startDate: "2026-12-01", endDate: "2026-12-02" });
  const waiting = booking("p-waiting", { ...asRenter, status: "pending_approval" });
  const past = booking("p-past", { status: "confirmed", startDate: "2020-01-01", endDate: "2020-01-02" });
  const closed = booking("p-closed", { ...asRenter, status: "declined", paymentStatus: "refunded" });
  const foreign = booking("p-foreign", { renter: { id: strangerId, name: "S" }, owner: { id: strangerId, name: "S" } });
  const all = [later, waiting, past, closed, sooner, approval, foreign];
  const ov = overview(all);
  const p = accountBookingPreview(ov, userId);
  assert.deepEqual(ids(p.shown), ["p-approval", "p-sooner"]);
  assert.equal(p.relevant, 4);
  const groups = accountBookingGroups(ov, all, userId);
  assert.equal(groups.reduce((n, g) => n + g.items.length, 0), 6, "every own booking once, no stranger rows");
  assert.deepEqual(groups.map((g) => g.key), ["approvals", "upcoming", "waiting", "past", "closed"]);
  assert.deepEqual(ids(accountBookingPreview(overview([past, closed]), userId).shown), []);
  // A completable finished rental outranks upcoming dates, matching the earnings lead.
  const done = booking("p-done", { ...pendingOwner, startDate: "2020-01-01", endDate: "2020-01-02" });
  assert.deepEqual(ids(accountBookingPreview(overview([later, done]), userId).shown), ["p-done", "p-later"]);
});

test("owner amount is the persisted net, renter never gets it; zero legacy fee has no line", async () => {
  const { ownerAmount, ownerFeeLine } = await import("../components/account-dashboard-pricing");
  const owned = booking("o", pendingOwner);
  assert.deepEqual(ownerAmount(owned, userId), { label: "Net pending", ore: 23211 });
  assert.equal(ownerAmount(owned, otherId), null);
  assert.match(ownerFeeLine(owned, userId) ?? "", /Owner service fee \(20%\)/);
  const legacy = booking("l", { pricing: { policyVersion: "legacy-v0" as never, rentalSubtotalOre: 30000, renterBookingFeeOre: 0, ownerServiceFeeOre: 0, ownerNetOre: 30000, totalChargeOre: 30000 } });
  assert.equal(ownerFeeLine(legacy, userId), null);
});

test("requests URL state is readable and round-trips; attention excludes upcoming", async () => {
  const { parseRequestsQuery, requestsHref, accountAttention } = await import("../lib/account-overview");
  assert.equal(requestsHref("owner", "approvals"), "/account/requests?role=owner&show=approvals");
  assert.equal(requestsHref("all", "all"), "/account/requests");
  assert.deepEqual(parseRequestsQuery("?role=owner&show=approvals"), { role: "owner", show: "approvals" });
  assert.deepEqual(parseRequestsQuery("?role=boss&show=x"), { role: "all", show: "all" });
  const approval = booking("a1", { status: "pending_approval", paymentStatus: "paid" });
  const upcoming = booking("u1", { status: "confirmed", startDate: "2027-03-01", endDate: "2027-03-02" });
  assert.deepEqual(ids(accountAttention(overview([upcoming, approval]), userId)), ["a1"]);
});

test("tabs: requests vs bookings never overlap; initial tab favours actionable requests", async () => {
  const { accountPriorityList, bookingTab, initialAccountTab, initialAccountRole, requestsHref, parseTab } = await import("../lib/account-overview");
  const approval = booking("t-appr", { status: "pending_approval", paymentStatus: "paid" });
  const upcoming = booking("t-up", { ...asRenter, status: "confirmed", startDate: "2027-03-01", endDate: "2027-03-02" });
  const declined = booking("t-dec", { ...asRenter, status: "declined", paymentStatus: "refunded" });
  const all = [upcoming, declined, approval];
  const list = accountPriorityList(overview(all), all, userId);
  assert.equal(list.length, 3);
  assert.deepEqual(list.filter((b) => bookingTab(b, today) === "requests").map((b) => b.id).sort(), ["t-appr"]);
  assert.deepEqual(list.filter((b) => bookingTab(b, today) === "history").map((b) => b.id), ["t-dec"]);
  assert.deepEqual(list.filter((b) => bookingTab(b) === "bookings").map((b) => b.id), ["t-up"]);
  assert.equal(initialAccountTab(overview(all), all, userId), "requests");
  assert.equal(initialAccountTab(overview([upcoming, declined]), [upcoming, declined], userId), "bookings");
  assert.equal(initialAccountRole([approval, declined], overview(all), userId), "owner");
  assert.equal(requestsHref("owner", "approvals", "requests"), "/account/requests?tab=requests&role=owner&show=approvals");
  assert.equal(parseTab("?tab=bookings"), "bookings"); assert.equal(parseTab("?tab=x"), null);
});

test("my listings request is one bounded, server-filtered page", async () => {
  const { myListingsPath } = await import("../lib/account-overview");
  assert.equal(myListingsPath(0, 3), "/my-listings?offset=0&limit=3&sort=created-desc");
  assert.equal(myListingsPath(12, 12), "/my-listings?offset=12&limit=12&sort=created-desc");
});

test("overview slices exclude closed/completed/past from both booking roles and keep pending only in Requests", async () => {
  const { bookingTab, accountPriorityList, bookingRole } = await import("../lib/account-overview");
  for (const role of [{}, asRenter]) {
    const rows = [
      booking("upcoming", role), booking("ongoing", { ...role, startDate: "2026-11-25", endDate: today }),
      booking("past", { ...role, endDate: "2026-11-26" }),
      booking("completed", { ...role, financialPolicyVersion: "original-source-v1", ownerEarningsStatus: "available" }),
      ...(["declined", "cancelled", "expired", "payment_failed", "pending_approval", "pending_payment"] as const).map(status => booking(status, { ...role, status })),
      booking("foreign", { owner: { id: strangerId, name: "Stranger" }, renter: { id: strangerId, name: "Stranger" } }),
    ];
    const list = accountPriorityList(overview(rows), rows, userId);
    assert.deepEqual(ids(list.filter(b => bookingTab(b, today) === "bookings")).sort(), ["ongoing", "upcoming"]);
    assert.deepEqual(ids(list.filter(b => bookingTab(b, today) === "requests")).sort(), ["pending_approval", "pending_payment"]);
    assert.deepEqual(ids(list.filter(b => bookingTab(b, today) === "history")).sort(), ["cancelled", "completed", "declined", "expired", "past", "payment_failed"]);
    assert.equal(new Set(list.map(b => bookingRole(b, userId))).size, 1);
    assert(!list.some(b => b.id === "foreign"));
  }
});


test("response countdown uses persisted deadlines, fixed clocks and sensible boundary plurals", async () => {
  const { responseTimeLeft } = await import("../lib/account-overview");
  const now = Date.parse("2026-11-28T12:00:00Z");
  const at = (ms: number) => new Date(now + ms).toISOString();
  for (const [ms, expected] of [
    [7_200_000, "2 hours left"], [3_600_000, "1 hour left"],
    [3_540_000, "59 minutes left"], [60_000, "1 minute left"],
    [59_000, "1 minute left"], [1, "1 minute left"],
    [0, "Expired"], [-1, "Expired"], [-7_200_000, "Expired"],
  ] as const) assert.equal(responseTimeLeft(at(ms), now), expected);
  assert.equal(responseTimeLeft("2026-11-28T15:00:00+01:00", now), "2 hours left");
  assert.equal(responseTimeLeft("2026-11-28T10:00:00-04:00", now), "2 hours left");
  assert.equal(responseTimeLeft(at(7_200_000), null), "Checking time left…", "server and initial client stay deterministic");
});

test("response countdown never invents time for missing, invalid or timezone-less deadlines", async () => {
  const { responseTimeLeft, responseDeadlineTime } = await import("../lib/account-overview");
  for (const bad of [null, undefined, "", "not-a-date", "2026-11-28", "2026-11-28T14:00:00", "2026-02-30T14:00:00Z", "2026-11-28T14:00:00+25:00", "2026-11-28T25:00:00Z"]) {
    assert.equal(responseDeadlineTime(bad), null, String(bad));
    assert.equal(responseTimeLeft(bad, Date.parse("2026-11-28T12:00:00Z")), "Response deadline unavailable");
  }
});

test("pending request sections are disjoint, incoming vs own; confirmed and history stay elsewhere", async () => {
  const { accountRequestSections, bookingTab } = await import("../lib/account-overview");
  const rows = [booking("incoming", { status: "pending_approval" }),
    booking("own", { ...asRenter, status: "pending_approval" }),
    booking("unpaid-incoming", { status: "pending_payment", paymentStatus: "unknown" }),
    booking("unpaid-own", { ...asRenter, status: "pending_payment", paymentStatus: "unknown" }),
    booking("confirmed"), booking("cancelled", { status: "cancelled" })];
  const sections = accountRequestSections(rows.filter(b => bookingTab(b, today) === "requests"), userId);
  assert.deepEqual(sections.map(g => g.title), ["Requests to review", "Waiting for a response"]);
  assert.deepEqual(sections.map(g => ids(g.items)), [["incoming", "unpaid-incoming"], ["own", "unpaid-own"]]);
  assert.equal(new Set(sections.flatMap(g => ids(g.items))).size, 4);
});

test("return countdown uses rental calendar days: today, tomorrow, plural, year boundary, DST, never negative", async () => {
  const { returnCountdownLabel, calendarDaysBetween, isOngoingBooking } = await import("../lib/account-overview");
  assert.equal(returnCountdownLabel("2026-11-28", "2026-11-28"), "Return today");
  assert.equal(returnCountdownLabel("2026-11-29", "2026-11-28"), "Return tomorrow");
  assert.equal(returnCountdownLabel("2026-12-01", "2026-11-28"), "3 days until return");
  assert.equal(returnCountdownLabel("2027-01-02", "2026-12-30"), "3 days until return");
  assert.equal(returnCountdownLabel("2027-01-01", "2026-12-31"), "Return tomorrow");
  // Stockholm DST: 2026-03-29 has 23 hours, 2026-10-25 has 25; calendar days still count whole.
  assert.equal(calendarDaysBetween("2026-03-28", "2026-03-30"), 2);
  assert.equal(calendarDaysBetween("2026-10-24", "2026-10-26"), 2);
  assert.equal(returnCountdownLabel("2026-03-30", "2026-03-28"), "2 days until return");
  assert.equal(returnCountdownLabel("2026-10-26", "2026-10-25"), "Return tomorrow");
  assert.equal(returnCountdownLabel("2026-02-28", "2026-03-01"), "Ended");
  assert.equal(returnCountdownLabel("2028-03-01", "2028-02-27"), "3 days until return");
  const t = "2026-11-28";
  assert(isOngoingBooking(booking("a", { startDate: "2026-11-27", endDate: t }), t));
  assert(isOngoingBooking(booking("b", { startDate: t, endDate: "2026-11-30" }), t));
  assert(!isOngoingBooking(booking("c", { startDate: "2026-11-29", endDate: "2026-11-30" }), t));
  assert(!isOngoingBooking(booking("d", { startDate: "2026-11-20", endDate: "2026-11-27" }), t));
  assert(!isOngoingBooking(booking("e", { startDate: "2026-11-27", endDate: t, financialPolicyVersion: "original-source-v1", ownerEarningsStatus: "available" }), t));
  assert(!isOngoingBooking(booking("f", { startDate: "2026-11-27", endDate: t, status: "pending_approval" }), t));
});

test("booking timing: countdown only for ongoing; completed History rows get none even with a current or future end", async () => {
  const { bookingTiming } = await import("../lib/account-overview");
  const t = "2026-11-28";
  const done = { financialPolicyVersion: "original-source-v1", ownerEarningsStatus: "available" } as const;
  assert.equal(bookingTiming(booking("a", { startDate: "2026-11-27", endDate: "2026-11-29" }), t), "Return tomorrow");
  assert.equal(bookingTiming(booking("b", { startDate: "2026-11-27", endDate: "2026-11-29", ...done }), t), "");
  assert.equal(bookingTiming(booking("c", { startDate: t, endDate: t, ...done }), t), "");
  assert.equal(bookingTiming(booking("d", { startDate: "2026-12-05", endDate: "2026-12-06", ...done }), t), "");
  assert.equal(bookingTiming(booking("e", { startDate: "2026-12-01", endDate: "2026-12-02" }), t), "Starts in 3 days");
  assert.equal(bookingTiming(booking("f", { startDate: "2026-11-20", endDate: "2026-11-27" }), t), "Ended");
  assert.equal(bookingTiming(booking("g", { startDate: "2026-11-27", endDate: "2026-11-29", status: "pending_approval" }), t), "");
});
