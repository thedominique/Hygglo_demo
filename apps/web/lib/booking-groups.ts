import type { Booking } from "@demo/contracts";

export type BookingGroupKey = "upcoming" | "waiting" | "past" | "closed";
export type GroupableBooking = Pick<Booking, "id" | "status" | "startDate" | "endDate" | "createdAt"> & { owner: { id: string } };
export type BookingGroup<T extends GroupableBooking = GroupableBooking> = { key: BookingGroupKey; title: string; items: T[] };

export const GROUP_TITLES: Record<BookingGroupKey, string> = { upcoming: "Upcoming", waiting: "Waiting", past: "Past", closed: "Failed & closed" };

function groupKey(b: GroupableBooking, today: string): BookingGroupKey {
  if (b.status === "confirmed") return b.endDate >= today ? "upcoming" : "past";
  if (b.status === "pending_approval" || b.status === "pending_payment") return "waiting";
  return "closed";
}

const asc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Splits bookings into ordered sections; empty sections are omitted.
 * upcoming: confirmed, endDate >= today, soonest start first (in progress included).
 * waiting: pending_approval / pending_payment; requests the user must approve first, then soonest start.
 * past: confirmed, endDate < today, newest end first.
 * closed: payment_failed / declined / expired / cancelled, newest created first.
 * `today` is a YYYY-MM-DD calendar date, injected for testability.
 */
export function groupBookings<T extends GroupableBooking>(list: readonly T[], userId: string, today: string): BookingGroup<T>[] {
  const buckets: Record<BookingGroupKey, T[]> = { upcoming: [], waiting: [], past: [], closed: [] };
  for (const b of list) buckets[groupKey(b, today)].push(b);
  const needsMe = (b: T) => (b.status === "pending_approval" && b.owner.id === userId ? 0 : 1);
  buckets.upcoming.sort((a, b) => asc(a.startDate, b.startDate) || asc(a.endDate, b.endDate) || asc(a.id, b.id));
  buckets.waiting.sort((a, b) => needsMe(a) - needsMe(b) || asc(a.startDate, b.startDate) || asc(a.id, b.id));
  buckets.past.sort((a, b) => asc(b.endDate, a.endDate) || asc(b.startDate, a.startDate) || asc(a.id, b.id));
  buckets.closed.sort((a, b) => asc(b.createdAt, a.createdAt) || asc(b.startDate, a.startDate) || asc(a.id, b.id));
  return (["upcoming", "waiting", "past", "closed"] as const)
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, title: GROUP_TITLES[key], items: buckets[key] }));
}
