import type { Booking } from "@demo/contracts";
import { canComplete, isOriginalSourcePolicy, pendingEarningsOre } from "./booking-ui";

export type AccountLeadKind = "approvals" | "payment-check" | "upcoming" | "waiting" | "earnings" | "wallet" | "empty";

/** The rental calendar uses Stockholm days, independently of the browser's timezone. */
export function accountToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Whole rental-calendar days from one YYYY-MM-DD to another (UTC date arithmetic, so never affected by DST). */
export function calendarDaysBetween(from: string, to: string): number {
  const n = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;
  return Math.round(n(to) - n(from));
}

/** Concise countdown to the return (end) date; never negative. A past end date is "Ended", not a count. */
export function returnCountdownLabel(endDate: string, today: string): string {
  const days = calendarDaysBetween(today, endDate);
  if (days < 0) return "Ended";
  if (days === 0) return "Return today";
  return days === 1 ? "Return tomorrow" : `${days} days until return`;
}

/** A confirmed booking that is held right now and still in Bookings (not completed into History). */
export function isOngoingBooking(b: Pick<Booking, "status" | "startDate" | "endDate" | "financialPolicyVersion" | "ownerEarningsStatus">, today: string): boolean {
  return b.startDate <= today && bookingTab(b, today) === "bookings";
}

/** Timing note for a booking row. The countdown only for a truly ongoing booking; a completed one (History) gets none. */
export function bookingTiming(b: Pick<Booking, "status" | "startDate" | "endDate" | "financialPolicyVersion" | "ownerEarningsStatus">, today: string): string {
  if (b.status !== "confirmed") return "";
  if (b.endDate < today) return "Ended";
  if (bookingTab(b, today) !== "bookings") return "";
  if (b.startDate <= today) return returnCountdownLabel(b.endDate, today);
  const days = calendarDaysBetween(today, b.startDate);
  return days === 1 ? "Starts tomorrow" : `Starts in ${days} days`;
}

const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byStart = (a: Booking, b: Booking) => compareText(a.startDate, b.startDate) || compareText(a.id, b.id);
/** The API's persisted response deadline is holdExpiresAt; never derive it from rental dates. */
export function responseDeadlineTime(value: string | null | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const day = value.slice(0, 10);
  const calendar = new Date(`${day}T00:00:00Z`);
  const time = Date.parse(value);
  return Number.isFinite(time) && Number.isFinite(calendar.getTime()) && calendar.toISOString().slice(0, 10) === day ? time : null;
}

/** Coarse, never zero or negative. The final partial minute is still one minute left. */
export function responseTimeLeft(value: string | null | undefined, now: number | null): string {
  const deadline = responseDeadlineTime(value);
  if (deadline === null) return "Response deadline unavailable";
  if (now === null) return "Checking time left…";
  const remaining = deadline - now;
  if (remaining <= 0) return "Expired";
  const hours = Math.floor(remaining / 3_600_000);
  if (hours >= 1) return `${hours} ${hours === 1 ? "hour" : "hours"} left`;
  const minutes = Math.ceil(remaining / 60_000);
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"} left`;
}

const holdDeadline = (b: Booking) => responseDeadlineTime(b.holdExpiresAt) ?? Infinity;

/** Separate incoming and own pending requests, with no role switch needed. */
export function accountRequestSections(rows: readonly Booking[], userId: string) {
  return [
    { key: "incoming", title: "Requests to review", role: "owner" as const, items: rows.filter((b) => b.owner.id === userId && b.renter.id !== userId) },
    { key: "outgoing", title: "Waiting for a response", role: "renting" as const, items: rows.filter((b) => b.renter.id === userId) },
  ];
}

/** Persisted booking facts only: confirmation never implies successful payment. */
export function buildAccountOverview({ bookings, userId, today, balanceOre = null }: {
  bookings: readonly Booking[];
  userId: string;
  today: string;
  balanceOre?: number | null;
}): {
  approvals: Booking[];
  paymentChecks: Booking[];
  upcoming: Booking[];
  waiting: Booking[];
  past: Booking[];
  closed: Booking[];
  pendingEarningsOre: number;
  lead: { kind: AccountLeadKind; count: number; booking: Booking | null };
} {
  const approvals: Booking[] = [], paymentChecks: Booking[] = [], upcoming: Booking[] = [];
  const waiting: Booking[] = [], past: Booking[] = [], closed: Booking[] = [];
  const mine = bookings.filter((b) => b.owner.id === userId || b.renter.id === userId);

  for (const b of mine) {
    switch (b.status) {
      case "pending_approval":
        (b.owner.id === userId ? approvals : waiting).push(b);
        break;
      case "pending_payment":
        (b.renter.id === userId ? paymentChecks : waiting).push(b);
        break;
      case "confirmed": {
        // Legacy owner credit happens on approval, not completion. Only the new
        // policy's explicit available milestone can complete even future dates.
        const completed = isOriginalSourcePolicy(b) && b.ownerEarningsStatus === "available";
        (completed || b.endDate < today ? past : upcoming).push(b);
        break;
      }
      case "declined":
      case "payment_failed":
      case "expired":
      case "cancelled":
        closed.push(b);
        break;
    }
  }

  approvals.sort((a, b) => holdDeadline(a) - holdDeadline(b) || byStart(a, b));
  for (const group of [paymentChecks, upcoming, waiting]) group.sort(byStart);
  // Preserve the account history's newest-first order, independently of lead priority.
  past.sort((a, b) => compareText(b.endDate, a.endDate) || compareText(b.startDate, a.startDate) || compareText(a.id, b.id));
  closed.sort((a, b) => compareText(b.createdAt, a.createdAt) || compareText(b.startDate, a.startDate) || compareText(a.id, b.id));
  const pending = pendingEarningsOre(mine, userId);
  const earnings = past.filter((b) => canComplete(b, userId)).sort(byStart);
  let lead: { kind: AccountLeadKind; count: number; booking: Booking | null } = { kind: "empty", count: 0, booking: null };
  if (approvals.length) lead = { kind: "approvals", count: approvals.length, booking: approvals[0] };
  else if (paymentChecks.length) lead = { kind: "payment-check", count: paymentChecks.length, booking: paymentChecks[0] };
  else if (upcoming.length) lead = { kind: "upcoming", count: upcoming.length, booking: upcoming[0] };
  else if (waiting.length) lead = { kind: "waiting", count: waiting.length, booking: waiting[0] };
  else if (pending > 0 && earnings.length) lead = { kind: "earnings", count: earnings.length, booking: earnings[0] };
  else if (balanceOre !== null && balanceOre > 0) lead = { kind: "wallet", count: 0, booking: null };

  return { approvals, paymentChecks, upcoming, waiting, past, closed, pendingEarningsOre: pending, lead };
}

export type AccountOverview = ReturnType<typeof buildAccountOverview>;
export type AccountGroupKey = "approvals" | "payment" | "upcoming" | "waiting" | "past" | "closed" | "other";
export type AccountGroup = { key: AccountGroupKey; title: string; items: Booking[]; fold: boolean };

/** Every booking of this user exactly once, in its most relevant group. Presentation only; no money logic. */
export function accountBookingGroups(overview: AccountOverview, bookings: readonly Booking[], userId: string): AccountGroup[] {
  const seen = new Set<string>();
  const take = (list: readonly Booking[]) => list.filter((b) => (seen.has(b.id) ? false : (seen.add(b.id), true)));
  const mine = bookings.filter((b) => b.owner.id === userId || b.renter.id === userId);
  const groups: AccountGroup[] = [
    { key: "approvals", title: "Needs your approval", items: take(overview.approvals), fold: false },
    { key: "payment", title: "Payment to check", items: take(overview.paymentChecks), fold: false },
    { key: "upcoming", title: "Upcoming", items: take(overview.upcoming), fold: false },
    { key: "waiting", title: "Waiting for a reply", items: take(overview.waiting), fold: false },
    { key: "past", title: "Past", items: take(overview.past), fold: true },
    { key: "closed", title: "Declined, failed & cancelled", items: take(overview.closed), fold: true },
    { key: "other", title: "Other", items: take(mine), fold: true },
  ];
  return groups.filter((g) => g.items.length > 0);
}

/**
 * The short overview list, in the same priority as the lead card: your approvals, a payment to check,
 * a finished rental you can complete, then upcoming dates and requests waiting for a reply.
 * Past and closed bookings never fill it; they stay on the full list.
 */
export function accountBookingPreview(overview: AccountOverview, userId: string, limit = 2): { shown: Booking[]; relevant: number } {
  const seen = new Set<string>();
  const ordered = [...overview.approvals, ...overview.paymentChecks, ...overview.past.filter((b) => canComplete(b, userId)), ...overview.upcoming, ...overview.waiting]
    .filter((b) => (seen.has(b.id) ? false : (seen.add(b.id), true)));
  return { shown: ordered.slice(0, limit), relevant: ordered.length };
}

export type AccountRole = "renting" | "owner";
export const ACCOUNT_ROLE_LABEL: Record<AccountRole, string> = { renting: "I’m renting", owner: "Renting from me" };

export function bookingRole(b: Pick<Booking, "renter">, userId: string): AccountRole {
  return b.renter.id === userId ? "renting" : "owner";
}

/** Rows that need you now, in lead-card priority: your approvals, a payment to check, a finished rental to complete. */
export function accountAttention(overview: AccountOverview, userId: string): Booking[] {
  const seen = new Set<string>();
  return [...overview.approvals, ...overview.paymentChecks, ...overview.past.filter((b) => canComplete(b, userId))]
    .filter((b) => (seen.has(b.id) ? false : (seen.add(b.id), true)));
}

/** Readable URL state for /account/requests: ?role=renting|owner&show=<group>. Unknown values mean "all". */
export function parseRequestsQuery(search: string): { role: AccountRole | "all"; show: AccountGroupKey | "all" } {
  const q = new URLSearchParams(search);
  const role = q.get("role"), show = q.get("show");
  const groups: AccountGroupKey[] = ["approvals", "payment", "upcoming", "waiting", "past", "closed", "other"];
  return { role: role === "renting" || role === "owner" ? role : "all", show: groups.includes(show as AccountGroupKey) ? (show as AccountGroupKey) : "all" };
}

export function requestsHref(role: AccountRole | "all", show: AccountGroupKey | "all", tab?: AccountTab): string {
  const q = new URLSearchParams();
  if (tab) q.set("tab", tab);
  if (role !== "all") q.set("role", role);
  if (show !== "all") q.set("show", show);
  const qs = q.toString();
  return `/account/requests${qs ? `?${qs}` : ""}`;
}

export type AccountTab = "requests" | "bookings" | "history";
export const ACCOUNT_TAB_LABEL: Record<AccountTab, string> = { requests: "Requests", bookings: "Bookings", history: "History" };

/** Only confirmed upcoming/ongoing rentals are Bookings. Closed and completed rows belong to History. */
export function bookingTab(b: Pick<Booking, "status" | "endDate" | "financialPolicyVersion" | "ownerEarningsStatus">, today = accountToday()): AccountTab {
  if (b.status === "pending_approval" || b.status === "pending_payment") return "requests";
  if (b.status === "confirmed" && b.endDate >= today && !(isOriginalSourcePolicy(b) && b.ownerEarningsStatus === "available")) return "bookings";
  return "history";
}

/** Every own booking once, in overview priority; tab and role filters are presentation only. */
export function accountPriorityList(overview: AccountOverview, bookings: readonly Booking[], userId: string): Booking[] {
  const seen = new Set<string>();
  const done = overview.past.filter((b) => canComplete(b, userId));
  return [...overview.approvals, ...overview.paymentChecks, ...done, ...overview.upcoming, ...overview.waiting, ...overview.past, ...overview.closed,
    ...bookings.filter((b) => b.owner.id === userId || b.renter.id === userId)]
    .filter((b) => (seen.has(b.id) ? false : (seen.add(b.id), true)));
}

/** Open on Requests when something there needs you (an approval or payment check), otherwise Bookings when there are any. */
export function initialAccountTab(overview: AccountOverview, bookings: readonly Booking[], userId: string): AccountTab {
  const list = accountPriorityList(overview, bookings, userId);
  const actionable = [...overview.approvals, ...overview.paymentChecks].some((b) => bookingTab(b) === "requests");
  if (actionable) return "requests";
  return list.some((b) => bookingTab(b) === "bookings") || !list.length ? "bookings" : "requests";
}

/** Prefer the role with something to act on, then the role that has rows, then renting. */
export function initialAccountRole(rows: readonly Booking[], overview: AccountOverview, userId: string): AccountRole {
  const ids = new Set(rows.map((b) => b.id));
  if (overview.approvals.some((b) => ids.has(b.id))) return "owner";
  if (rows.some((b) => bookingRole(b, userId) === "renting")) return "renting";
  return rows.length ? "owner" : "renting";
}

export function parseTab(search: string): AccountTab | null {
  const t = new URLSearchParams(search).get("tab");
  return t === "requests" || t === "bookings" || t === "history" ? t : null;
}

/** One bounded page of the signed-in owner's listings; the server filters by session owner, never a client filter. */
export function myListingsPath(offset: number, limit: number): string {
  return `/my-listings?offset=${offset}&limit=${limit}&sort=created-desc`;
}
