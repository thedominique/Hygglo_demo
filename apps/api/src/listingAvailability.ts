import { calendarDateSchema } from "@demo/contracts";

/** Both absent/null means unrestricted. Dates are inclusive UTC calendar dates. */
export const listingAvailabilityFields = {
  availableFrom: calendarDateSchema.nullable().optional(),
  availableUntil: calendarDateSchema.nullable().optional(),
};
export type ListingAvailabilityWindow = { availableFrom?: string | null; availableUntil?: string | null };
const DAY = 86_400_000;
export function listingCalendarBounds(now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  return { today, maxDate: new Date(Date.parse(today) + 365 * DAY).toISOString().slice(0, 10) };
}
/** Structural validation is separate so a past successful publish remains replayable. */
export function validListingAvailabilityPair(window: ListingAvailabilityWindow): boolean {
  const { availableFrom: from, availableUntil: until } = window;
  return from == null && until == null || from != null && until != null
    && calendarDateSchema.safeParse(from).success && calendarDateSchema.safeParse(until).success && from <= until;
}
export function validateListingAvailabilityWindow(window: ListingAvailabilityWindow, now = new Date()): boolean {
  if (!validListingAvailabilityPair(window)) return false;
  if (window.availableFrom == null) return true;
  const { today, maxDate } = listingCalendarBounds(now);
  return window.availableFrom >= today && window.availableUntil! <= maxDate;
}
/** Complement within the advertised calendar horizon: older clients fail closed. */
export function listingWindowBlocked(window: ListingAvailabilityWindow, today: string, maxDate: string): { startDate: string; endDate: string }[] {
  const { availableFrom: from, availableUntil: until } = window;
  if (from == null && until == null) return [];
  if (!validListingAvailabilityPair(window) || until! < today || from! > maxDate) return [{ startDate: today, endDate: maxDate }];
  const blocked = [];
  if (from! > today) blocked.push({ startDate: today, endDate: new Date(Date.parse(from!) - DAY).toISOString().slice(0, 10) });
  if (until! < maxDate) blocked.push({ startDate: new Date(Date.parse(until!) + DAY).toISOString().slice(0, 10), endDate: maxDate });
  return blocked;
}
