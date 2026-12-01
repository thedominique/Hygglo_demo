import type { Availability, Listing } from "@demo/contracts";
import { parseSearchParams, type SearchParams } from "./catalogue";
import { filterByOccasion, isOccasionId } from "./catalogue-occasions";
import { validCoordinates, type Coordinates } from "./currency-location";
export { validCoordinates, type Coordinates } from "./currency-location";

export const sorts = ["recommended", "price-asc", "price-desc", "availability", "nearest", "created-desc", "created-asc"] as const;
/** Listing as the public API may return it: createdAt is an optional ISO timestamp (the persisted creation time). */
export type DatedListing = Listing & { createdAt?: string };
const createdMs = (item: Listing): number | undefined => { const value = Date.parse((item as DatedListing).createdAt ?? ""); return Number.isFinite(value) ? value : undefined; };
export type CatalogueSort = typeof sorts[number];
export type CatalogueFilters = { q: string; category: string; city: string; sort: CatalogueSort; startDate: string; endDate: string; occasion?: string };
export type AvailabilityMap = Record<string, Availability | undefined>;
export const emptyFilters: CatalogueFilters = { q: "", category: "", city: "", sort: "recommended", startDate: "", endDate: "", occasion: "" };
const DAY = 86_400_000;

export function todayUtc(): string { return new Date().toISOString().slice(0, 10); }

// Explicit locale: a bare localeCompare uses the runtime default, so SSR (Node) and the browser
// can order "Östersund" differently and break hydration of the city <select>.
const cityCollator = new Intl.Collator("sv");
export function sortedCities(items: Pick<Listing, "city">[]): string[] {
  return [...new Set(items.map((item) => item.city))].sort(cityCollator.compare);
}
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function dateRangeError(start: string, end: string, today: string): string | null {
  if (!start && !end) return null;
  if (!isCalendarDate(start) || !isCalendarDate(end)) return "Choose a valid start and end date.";
  if (start < today) return "Choose today or a future start date.";
  if (end < start) return "The end date must be on or after the start date.";
  if ((Date.parse(end) - Date.parse(start)) / DAY + 1 > 30) return "Choose a rental period of at most 30 days.";
  return null;
}

/** Reject repeated or unbounded values rather than silently choosing one. */
export function parseCatalogueFilters(params: SearchParams, today = todayUtc()): CatalogueFilters | null {
  const query = parseSearchParams(params);
  if (!query) return null;
  for (const key of ["city", "sort", "startDate", "endDate", "occasion"]) if (params[key] !== undefined && typeof params[key] !== "string") return null;
  const city = (params.city as string | undefined)?.trim() ?? "";
  const sort = (params.sort || "recommended") as CatalogueSort;
  const startDate = (params.startDate as string | undefined) ?? "";
  const endDate = (params.endDate as string | undefined) ?? "";
  const occasion = (params.occasion as string | undefined) ?? "";
  if (city.length > 100 || (occasion && !isOccasionId(occasion)) || !sorts.includes(sort) || dateRangeError(startDate, endDate, today)) return null;
  return { q: query.q ?? "", category: query.category ?? "", city, sort, startDate, endDate, occasion };
}
export function filtersFromUrl(params: URLSearchParams, today: string): CatalogueFilters | null {
  const values: SearchParams = {};
  params.forEach((value, key) => { values[key] = params.getAll(key).length > 1 ? params.getAll(key) : value; });
  return parseCatalogueFilters(values, today);
}
/** Only public filter values enter the URL. Device coordinates never do. */
export function filtersUrl(filters: CatalogueFilters): string {
  const params = new URLSearchParams();
  for (const key of ["q", "category", "city", "sort", "startDate", "endDate", "occasion"] as const) {
    if (filters[key] && !(key === "sort" && filters[key] === "recommended")) params.set(key, filters[key]);
  }
  return `/${params.size ? `?${params}` : ""}#catalogue`;
}

// Fictional catalogue city centres, not owner addresses.
export const cityCentres: Record<string, Coordinates> = {
  Stockholm: { latitude: 59.3293, longitude: 18.0686 },
  Göteborg: { latitude: 57.7089, longitude: 11.9746 },
  Karlstad: { latitude: 59.3793, longitude: 13.5036 },
  Malmö: { latitude: 55.605, longitude: 13.0038 },
  Uppsala: { latitude: 59.8586, longitude: 17.6389 },
  Östersund: { latitude: 63.1792, longitude: 14.6357 },
};
export function distanceKm(from: Coordinates, to: Coordinates): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const deltaLat = radians(to.latitude - from.latitude);
  const deltaLon = radians(to.longitude - from.longitude);
  const a = Math.sin(deltaLat / 2) ** 2 + Math.cos(radians(from.latitude)) * Math.cos(radians(to.latitude)) * Math.sin(deltaLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(Math.min(1, a)), Math.sqrt(Math.max(0, 1 - a)));
}
export function listingDistance(listing: Listing, position?: Coordinates): number | undefined {
  const centre = cityCentres[listing.city];
  return position && validCoordinates(position) && centre ? distanceKm(position, centre) : undefined;
}

export function rangeAvailable(value: Availability, start: string, end: string): boolean {
  return start >= value.today && end <= value.maxDate && start <= end && !value.blocked.some((range) => range.startDate <= end && range.endDate >= start);
}
/** Earliest single free day in the published window, not a multi-day promise. */
export function nextAvailableDay(value: Availability): string | null {
  let next = value.today;
  for (const range of [...value.blocked].sort((a, b) => a.startDate.localeCompare(b.startDate))) {
    if (range.endDate < next) continue;
    if (range.startDate > next) break;
    next = new Date(Date.parse(range.endDate) + DAY).toISOString().slice(0, 10);
  }
  return next <= value.maxDate ? next : null;
}
/** Hide the signed-in user's own listings; unknown owners and signed-out users keep everything. */
export function excludeOwnListings(items: Listing[], userId?: string | null): Listing[] {
  return userId ? items.filter((item) => item.owner?.id !== userId) : items;
}
export function candidateListings(items: Listing[], filters: CatalogueFilters): Listing[] {
  const q = filters.q.trim().toLocaleLowerCase();
  return filterByOccasion(items, filters.occasion).filter((item) => (!q || [item.title, item.description, item.city].some((value) => value.toLocaleLowerCase().includes(q)))
    && (!filters.category || item.category === filters.category) && (!filters.city || item.city === filters.city));
}
/** Bound on-demand calendar fan-out for larger demo catalogues; never poll. */
export async function fetchCandidateAvailability(ids: string[], load: (id: string) => Promise<Availability>, signal: AbortSignal): Promise<{ items: AvailabilityMap; failed: string[] }> {
  const values: AvailabilityMap = {};
  const failed: string[] = [];
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, async () => {
    while (!signal.aborted) {
      const id = ids[index++];
      if (!id) return;
      try { values[id] = await load(id); } catch { if (!signal.aborted) failed.push(id); }
    }
  }));
  return { items: values, failed };
}

export function searchListings(items: Listing[], filters: CatalogueFilters, availability: AvailabilityMap = {}, position?: Coordinates): Listing[] {
  const candidates = candidateListings(items, filters).filter((item) => !filters.startDate || Boolean(availability[item.id] && rangeAvailable(availability[item.id]!, filters.startDate, filters.endDate)));
  const compareOptional = (a: number | undefined, b: number | undefined) => (a ?? Infinity) - (b ?? Infinity) || 0;
  return candidates.sort((a, b) => {
    if (filters.sort === "price-asc") return a.dailyPriceSek - b.dailyPriceSek;
    if (filters.sort === "price-desc") return b.dailyPriceSek - a.dailyPriceSek;
    if (filters.sort === "nearest") return compareOptional(listingDistance(a, position), listingDistance(b, position));
    if (filters.sort === "created-desc" || filters.sort === "created-asc") {
      // Real timestamps only; items without one keep catalogue order after dated ones.
      const x = createdMs(a), y = createdMs(b);
      if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1;
      return filters.sort === "created-desc" ? y - x : x - y;
    }
    if (filters.sort === "availability") {
      const dayA = availability[a.id] && nextAvailableDay(availability[a.id]!);
      const dayB = availability[b.id] && nextAvailableDay(availability[b.id]!);
      return compareOptional(dayA ? Date.parse(dayA) : undefined, dayB ? Date.parse(dayB) : undefined);
    }
    return 0;
  });
}
