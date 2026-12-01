// Pure calendar-date helpers for listing availability. Dates are "YYYY-MM-DD"
// strings in UTC so they match the API and never shift with the browser zone.
// The server is authoritative; these checks only give fast, clear feedback.

export type DateRange = { startDate: string; endDate: string };

export const MAX_BOOKING_DAYS = 30;
const DAY_MS = 86_400_000;

function toMs(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`);
}

export function addDays(date: string, days: number): string {
  return new Date(toMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Inclusive number of days between two dates (same day = 1). */
export function inclusiveDays(startDate: string, endDate: string): number {
  return Math.round((toMs(endDate) - toMs(startDate)) / DAY_MS) + 1;
}

export function isBlocked(date: string, blocked: readonly DateRange[]): boolean {
  return blocked.some((range) => date >= range.startDate && date <= range.endDate);
}

export function overlapsBlocked(range: DateRange, blocked: readonly DateRange[]): boolean {
  return blocked.some((b) => range.startDate <= b.endDate && b.startDate <= range.endDate);
}

export type AvailabilityWindow = { blocked: readonly DateRange[]; today: string; maxDate: string };

/** Whether a single day can be part of a booking at all. */
export function isSelectable(date: string, window: AvailabilityWindow): boolean {
  return date >= window.today && date <= window.maxDate && !isBlocked(date, window.blocked);
}

/** Returns a user-facing problem with the range, or null when it looks bookable. */
export function validateRange(range: DateRange, window: AvailabilityWindow): string | null {
  if (range.endDate < range.startDate) return "The end date must be on or after the start date.";
  if (range.startDate < window.today) return "The start date is in the past.";
  if (range.endDate > window.maxDate) return `Bookings can end at the latest on ${formatDate(window.maxDate)}.`;
  if (inclusiveDays(range.startDate, range.endDate) > MAX_BOOKING_DAYS) return `A booking can be at most ${MAX_BOOKING_DAYS} days.`;
  if (overlapsBlocked(range, window.blocked)) return "Those dates include days that are unavailable.";
  return null;
}

export type Selection = { startDate: string | null; endDate: string | null };

/**
 * Resolves a selection to the range to quote and submit. A lone start date
 * (first click, endDate null) is already a one-day rental; a second click can
 * still extend it.
 */
export function resolveRange(selection: Selection): DateRange | null {
  if (!selection.startDate) return null;
  return { startDate: selection.startDate, endDate: selection.endDate ?? selection.startDate };
}

/**
 * Next selection after clicking a day: first click picks the start (a one-day
 * rental, see resolveRange), a later (or same) day picks the end, an earlier
 * day restarts from it, and a click on a completed range starts a new one.
 */
export function nextSelection(current: Selection, date: string): Selection {
  if (!current.startDate || current.endDate) return { startDate: date, endDate: null };
  if (date < current.startDate) return { startDate: date, endDate: null };
  return { startDate: current.startDate, endDate: date };
}

export function monthKey(date: string): string {
  return date.slice(0, 7);
}

export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

/** Weeks (Monday first) for a "YYYY-MM" month; null pads days outside it. */
export function monthGrid(month: string): (string | null)[][] {
  const first = `${month}-01`;
  const offset = (new Date(toMs(first)).getUTCDay() + 6) % 7;
  const days: (string | null)[] = Array.from({ length: offset }, () => null);
  for (let d = first; monthKey(d) === month; d = addDays(d, 1)) days.push(d);
  while (days.length % 7) days.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return weeks;
}

const longDate = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const monthTitle = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

export function formatDate(date: string): string {
  return longDate.format(new Date(toMs(date)));
}

const shortDate = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Checkout summary dates: a single day once; the year only when the range crosses years. */
export function formatCheckoutRange(startDate: string, endDate: string, days: number): string {
  const count = `${days} ${days === 1 ? "day" : "days"}`;
  if (startDate === endDate) return `${shortDate.format(new Date(toMs(startDate)))} · ${count}`;
  if (startDate.slice(0, 4) === endDate.slice(0, 4)) return `${shortDate.format(new Date(toMs(startDate)))} – ${shortDate.format(new Date(toMs(endDate)))} · ${count}`;
  return `${formatDate(startDate)} – ${formatDate(endDate)} · ${count}`;
}

export function formatMonth(month: string): string {
  return monthTitle.format(new Date(toMs(`${month}-01`)));
}
