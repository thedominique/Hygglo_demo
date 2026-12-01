import { catalogueCitySchema, catalogueResponseSchema, categoriesResponseSchema, type CatalogueResponse, type Category, type Listing, type SearchAssistFilters, type SearchAssistResponse } from "@demo/contracts";
import { groupThousands } from "./format";

/**
 * Pure native catalogue helpers. They mirror the web catalogue contract (apps/web/lib/catalogue-search.ts,
 * catalogue-pager.ts, catalogue-alternatives.ts, ai-search.ts) without URLSearchParams, which React Native
 * only partly implements. Every search runs on the server: nothing here filters listings locally.
 */

export type CatalogueSort = "recommended" | "price-asc" | "price-desc" | "availability" | "nearest" | "created-desc" | "created-asc";
/** Same shape as the web CatalogueFilters, so the shared demand-signal helpers accept it. */
/** nearCity is the city distances are measured from for the "nearest" sort; native asks for it instead of GPS. */
export type CatalogueFilters = { q: string; category: string; city: string; sort: CatalogueSort; startDate: string; endDate: string; occasion: string; nearCity?: string };
export const EMPTY_FILTERS: CatalogueFilters = { q: "", category: "", city: "", sort: "recommended", startDate: "", endDate: "", occasion: "", nearCity: "" };
/** Cities the server can measure distance from (contracts catalogueCitySchema). */
export const NEAR_CITIES: readonly string[] = catalogueCitySchema.options;
export const PAGE_SIZE = 12;
export const MAX_QUERY = 100;
export const MAX_RENTAL_DAYS = 30;

/** The web measures "nearest" from the browser location; native measures from a city the user picks, no GPS. */
export const SORT_OPTIONS: readonly { value: CatalogueSort; label: string }[] = [
  { value: "recommended", label: "Recommended for you" },
  { value: "price-asc", label: "Price: low to high" },
  { value: "price-desc", label: "Price: high to low" },
  { value: "availability", label: "Next available day" },
  { value: "nearest", label: "Nearest to a city" },
  { value: "created-desc", label: "Newest first" },
  { value: "created-asc", label: "Oldest first" },
];
export const OCCASIONS = [
  { id: "ski-trip", label: "Ski trip" },
  { id: "hiking-trip", label: "Hiking trip" },
  { id: "garden-barbecue", label: "Garden barbecue" },
  { id: "birthday-party", label: "Birthday party" },
  { id: "party", label: "Party" },
] as const;

export function sortLabel(sort: CatalogueSort): string {
  return SORT_OPTIONS.find((option) => option.value === sort)?.label ?? "Recommended for you";
}
export function occasionLabel(id: string): string {
  return OCCASIONS.find((occasion) => occasion.id === id)?.label ?? id;
}

/**
 * Visible summary lines above the results: the count and plain notices only. Ranking source, scores,
 * rental history and "neutral" explanations stay in the backend and never appear in the product UI.
 */
export function catalogueSummary(page: Pick<CatalogueResponse, "total">, shown: number, filters: CatalogueFilters): { count: string; notices: string[] } {
  const searching = hasSearchFilters(filters);
  const count = `${groupThousands(page.total)} ${page.total === 1 ? "item" : "items"}${searching ? " matching your filters" : ""} · ${shown} shown`;
  const notices: string[] = [];
  if (filters.sort === "availability" || filters.startDate) notices.push("Availability checked for these results. A free day is not a confirmed reservation.");
  notices.push("Demo catalogue — fictional items and illustrative photos. No real money moves.");
  return { count, notices };
}

const DAY = 86_400_000;
export function todayUtc(now = new Date()): string { return now.toISOString().slice(0, 10); }
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
/** Same rules and copy as the web date filter. Empty dates are valid: availability is then not checked. */
export function dateRangeError(start: string, end: string, today: string): string | null {
  if (!start && !end) return null;
  if (!isCalendarDate(start) || !isCalendarDate(end)) return "Choose a valid start and end date.";
  if (start < today) return "Choose today or a future start date.";
  if (end < start) return "The end date must be on or after the start date.";
  if ((Date.parse(end) - Date.parse(start)) / DAY + 1 > MAX_RENTAL_DAYS) return "Choose a rental period of at most 30 days.";
  return null;
}
export function filtersError(filters: CatalogueFilters, today: string): string | null {
  if (filters.q.trim().length > MAX_QUERY) return `Use at most ${MAX_QUERY} characters.`;
  return dateRangeError(filters.startDate, filters.endDate, today);
}

/** The filters a request is made for: trimmed, with an occasion only when it is a known one. */
export function normaliseFilters(filters: CatalogueFilters): CatalogueFilters {
  const occasion = OCCASIONS.some((item) => item.id === filters.occasion) ? filters.occasion : "";
  const sort = SORT_OPTIONS.some((option) => option.value === filters.sort) ? filters.sort : "recommended";
  const nearCity = sort === "nearest" && NEAR_CITIES.includes(filters.nearCity ?? "") ? filters.nearCity ?? "" : "";
  return { q: filters.q.trim().replace(/\s+/g, " "), category: filters.category.trim(), city: filters.city.trim(), sort, startDate: filters.startDate, endDate: filters.endDate, occasion, nearCity };
}

/** Bounded /catalogue path. Empty values are omitted; sort is always sent so the server never guesses. */
export function cataloguePath(filters: CatalogueFilters, offset = 0, limit = PAGE_SIZE): string {
  const clean = normaliseFilters(filters);
  const parts: string[] = [];
  const add = (key: string, value: string) => { if (value) parts.push(`${key}=${encodeURIComponent(value)}`); };
  add("q", clean.q); add("category", clean.category); add("city", clean.city); add("occasion", clean.occasion);
  if (clean.startDate && clean.endDate) { add("startDate", clean.startDate); add("endDate", clean.endDate); }
  add("sort", clean.sort);
  add("nearCity", clean.nearCity ?? "");
  parts.push(`offset=${Math.max(0, Math.trunc(offset))}`, `limit=${Math.min(24, Math.max(1, Math.trunc(limit)))}`);
  return `/catalogue?${parts.join("&")}`;
}
/** Identity of a search, excluding paging. */
export function filtersKey(filters: CatalogueFilters): string { return cataloguePath(filters, 0); }

export function parseCataloguePage(value: unknown): CatalogueResponse {
  const parsed = catalogueResponseSchema.safeParse(value);
  if (!parsed.success) throw Object.assign(new Error("The catalogue returned an unreadable page."), { status: 0, code: "invalid_response" });
  return parsed.data;
}
export function parseCategories(value: unknown): Category[] {
  const parsed = categoriesResponseSchema.safeParse(value);
  return parsed.success ? parsed.data.items : [];
}

/** Appends a later page without duplicates; total, cursor and ranking come from the newest page. */
export function appendPage(previous: CatalogueResponse, next: CatalogueResponse): CatalogueResponse {
  const seen = new Set(previous.items.map((item) => item.id));
  const items = [...previous.items, ...next.items.filter((item) => !seen.has(item.id))];
  const cities = [...new Set([...previous.cities, ...next.cities])];
  return { ...next, items, cities, nextAvailable: { ...previous.nextAvailable, ...next.nextAvailable } };
}

export function hasSearchFilters(filters: CatalogueFilters): boolean {
  return Boolean(filters.q.trim() || filters.category || filters.occasion || filters.city || filters.startDate || filters.endDate);
}
export function activeFilterCount(filters: CatalogueFilters): number {
  return [filters.category, filters.occasion, filters.city, filters.startDate || filters.endDate, filters.sort !== "recommended"].filter(Boolean).length;
}

export function categoryName(slug: string, categories: readonly Category[]): string {
  return categories.find((item) => item.slug === slug)?.name ?? slug;
}

export type ErrorLike = { status?: unknown; code?: unknown; message?: unknown };
export function errorStatus(error: unknown): number { const status = (error as ErrorLike | null)?.status; return typeof status === "number" ? status : 0; }
export function errorCode(error: unknown): string { const code = (error as ErrorLike | null)?.code; return typeof code === "string" ? code : ""; }
export function isAbort(error: unknown): boolean { return error instanceof Error && error.name === "AbortError"; }

/** User-facing text for a failed catalogue page. The loaded items and filters stay on screen. */
export function catalogueErrorMessage(error: unknown, hasItems: boolean): string {
  const status = errorStatus(error);
  if (status === 401) return "Your sign-in has expired. Sign in again to see your personal order; the public catalogue still works.";
  if (status === 400) return "Those filters could not be read. Check your search and filters. Choose today or future dates, up to 30 days.";
  if (status === 429) return "Too many requests just now. Wait a moment and try again.";
  if (hasItems) return "We couldn’t load more items. Try again; your place is saved.";
  return status === 0 ? "We couldn’t reach the demo catalogue. Check your connection and try again." : "The catalogue is temporarily unavailable. The service may be waking up. Try again in a moment.";
}

/* ---------- Alternatives: separate, bounded, honest; never mixed into results ---------- */

export const ALTERNATIVES_LIMIT = 8;
export type AlternativeKind = "other-cities" | "same-category";
export type AlternativePlan = { kind: AlternativeKind; filters: CatalogueFilters; path: string; category?: string; explicitCategory?: boolean; relaxedOccasion?: boolean; city?: string };
export type AlternativeCard = { listing: Listing; kind: AlternativeKind };

/** Most common category among the first page of genuine matches; ties go to the first shown. */
export function matchedCategory(items: readonly Pick<Listing, "category">[]): string | null {
  const counts = new Map<string, number>();
  for (const item of items.slice(0, PAGE_SIZE)) counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  let best: string | null = null, top = 0;
  for (const [category, count] of counts) if (count > top) { best = category; top = count; }
  return best;
}

/**
 * Same plan as the web: other-cities drops only the chosen city; same-category keeps city, dates and sort and
 * swaps text/occasion for the user's category, else the main category of the genuine matches. A search that
 * names no item gets none. At most two queries.
 */
export function planAlternatives(filters: CatalogueFilters, primaryItems: readonly Pick<Listing, "category">[]): AlternativePlan[] {
  if (!(filters.q.trim() || filters.category || filters.occasion)) return [];
  const plans: AlternativePlan[] = [];
  const plan = (kind: AlternativeKind, next: CatalogueFilters, extra: Partial<AlternativePlan>): AlternativePlan => ({ kind, filters: next, path: cataloguePath(next, 0, ALTERNATIVES_LIMIT), ...extra });
  if (filters.city) plans.push(plan("other-cities", { ...filters, city: "" }, { city: filters.city }));
  const category = filters.category || matchedCategory(primaryItems);
  if (category && (filters.q.trim() || filters.occasion)) plans.push(plan("same-category", { ...filters, q: "", occasion: "", category }, { category, explicitCategory: Boolean(filters.category), relaxedOccasion: Boolean(filters.occasion) }));
  return plans.slice(0, 2);
}

/** Cards in plan order: never a main result, never the chosen city for other-cities, never twice. */
export function alternativeCards(plans: readonly AlternativePlan[], pages: readonly (readonly Listing[])[], primaryIds: ReadonlySet<string>): AlternativeCard[] {
  const seen = new Set(primaryIds);
  const cards: AlternativeCard[] = [];
  plans.forEach((entry, index) => {
    for (const listing of pages[index] ?? []) {
      if (seen.has(listing.id)) continue;
      if (entry.kind === "other-cities" && entry.city && listing.city.trim().toLocaleLowerCase("sv") === entry.city.trim().toLocaleLowerCase("sv")) continue;
      if (entry.kind === "same-category" && listing.category !== entry.category) continue;
      seen.add(listing.id);
      cards.push({ listing, kind: entry.kind });
    }
  });
  return cards;
}

export function alternativeReason(card: AlternativeCard, plan: AlternativePlan | undefined, name: (slug: string) => string): string {
  if (card.kind === "other-cities") return `Same search, in ${card.listing.city} — outside ${plan?.city ?? "your city"}`;
  const label = name(plan?.category ?? card.listing.category);
  const occasion = plan?.relaxedOccasion ? ", occasion filter removed" : "";
  return plan?.explicitCategory ? `Same category (${label}) — broader item search${occasion}` : `Same category as your matches (${label}) — broader item search${occasion}`;
}
export function expandLabel(plan: AlternativePlan, name: (slug: string) => string): string {
  if (plan.kind === "other-cities") return "Search all cities";
  return `Show all ${name(plan.category ?? "")}${plan.filters.city ? ` in ${plan.filters.city}` : ""}`;
}

/* ---------- Search assistant: explicit ask, explicit apply ---------- */

export const MAX_ASSIST_MESSAGE = 800;
export type AssistMissing = SearchAssistResponse["missing"][number];
export const ASSIST_GREETING = "Describe what you need.";
export const ASSIST_HELP = "Say the item, place and dates, in English or Swedish. Matching is rule-based, not AI. Chat is not saved.";
export const MISSING_HELP: Record<AssistMissing, string> = { item: "What item", location: "Where", dates: "Which dates" };

/** Server fields are untrusted; unusable values are reported and block applying, never silently dropped. */
export function sanitizeAssistFilters(filters: SearchAssistFilters, known: { categories: string[]; cities: string[]; today: string }): { filters: SearchAssistFilters; issues: string[] } {
  const issues: string[] = [];
  let { category, city, startDate, endDate } = filters;
  const q = filters.q.trim();
  if (category && !known.categories.includes(category)) { issues.push(`Category “${category}” is not in this catalogue, so it cannot be applied.`); category = ""; }
  const matchedCity = city ? known.cities.find((item) => item.toLowerCase() === city.toLowerCase()) : "";
  if (city && !matchedCity) { issues.push(`No demo items are listed in “${city}”, so the location cannot be applied.`); city = ""; } else city = matchedCity ?? "";
  const error = dateRangeError(startDate, endDate, known.today);
  if (error) { issues.push(`Those dates cannot be applied: ${error}`); startDate = ""; endDate = ""; }
  return { filters: { q, category, city, startDate, endDate }, issues };
}
export function hasAnyAssistFilter(filters: SearchAssistFilters): boolean {
  return Boolean(filters.q || filters.category || filters.city || filters.startDate);
}
export function assistChips(filters: SearchAssistFilters, name: (slug: string) => string): { key: string; label: string }[] {
  const chips: { key: string; label: string }[] = [];
  if (filters.q) chips.push({ key: "q", label: `Item: ${filters.q}` });
  if (filters.category) chips.push({ key: "category", label: `Category: ${name(filters.category)}` });
  if (filters.city) chips.push({ key: "city", label: `Near: ${filters.city}` });
  if (filters.startDate) chips.push({ key: "startDate", label: filters.endDate && filters.endDate !== filters.startDate ? `${filters.startDate} – ${filters.endDate}` : filters.startDate });
  return chips;
}
export function assistContext(filters: CatalogueFilters): SearchAssistFilters {
  return { q: filters.q.trim().slice(0, MAX_QUERY), category: filters.category, city: filters.city, startDate: filters.startDate, endDate: filters.endDate };
}
/** Applying the assistant's search replaces its fields; occasion is cleared like on the web, sort is kept. */
export function applyAssist(current: CatalogueFilters, assist: SearchAssistFilters): CatalogueFilters {
  return { ...current, ...assist, occasion: "" };
}
export function assistErrorMessage(error: unknown): string {
  const status = errorStatus(error);
  if (status === 429) return "Too many requests just now. Wait a moment and try again.";
  if (status === 0) return "The assistant did not answer in time. Try again, or use the regular search.";
  return "The assistant is unavailable right now. You can still use the regular search.";
}

/* ---------- Wanted request call-to-action ---------- */

export type WantedRoute = { name: "wanted"; query?: string; city?: string; category?: string; startDate?: string; endDate?: string; searchSource?: "traditional" | "ai-search" };
/** Carries the last committed search, never unsubmitted text, to the wanted-request form. */
export function wantedRoute(committed: { filters: CatalogueFilters; source: "traditional" | "ai-search" } | null): WantedRoute {
  if (!committed) return { name: "wanted" };
  const { filters, source } = committed;
  const route: WantedRoute = { name: "wanted", searchSource: source };
  const q = filters.q.trim();
  if (q) route.query = q.slice(0, MAX_QUERY);
  if (filters.city) route.city = filters.city;
  if (filters.category) route.category = filters.category;
  if (filters.startDate && filters.endDate) { route.startDate = filters.startDate; route.endDate = filters.endDate; }
  return route;
}

/* ---------- Listing removal (DELETE /v1/listings/:id) ---------- */

const BLOCKED_FALLBACK: Record<string, string> = {
  active_rentals: "Complete or settle your confirmed demo rentals first.",
  payment_unresolved: "A payment is still being resolved. Wait for its final status first.",
  payout_unresolved: "A payout is still being resolved. Wait for its final status first.",
  balance_remaining: "Your demo wallet still has available credit. Settle the balance first.",
  pending_earnings: "Complete your confirmed demo rentals and settle their earnings first.",
  renter_requests_pending: "Cancel or settle your pending rental requests first.",
};
export type RemovalProblem = { text: string; signIn: boolean; blocked: boolean };
/** Same mapping as the web removal flow. Nothing is removed locally on failure. */
export function describeRemovalError(status: number, code: string, message: string): RemovalProblem {
  if (status === 401) return { text: "Your sign-in has expired. Sign in again, then try once more.", signIn: true, blocked: false };
  if (status === 403) return { text: "Only the owner can remove this listing.", signIn: false, blocked: false };
  if (status === 404) return { text: "This listing was not found. It may already have been removed.", signIn: false, blocked: false };
  if (status === 409 && code === "removal_retry") return { text: message.trim() || "Something changed while deleting. Please try again.", signIn: false, blocked: false };
  if (status === 409) return { text: `This listing can't be removed yet. ${message.trim() || BLOCKED_FALLBACK[code] || "Something still needs to be settled first."}`, signIn: false, blocked: true };
  if (status === 0) return { text: "The connection was interrupted. Refresh to check whether anything changed before trying again.", signIn: false, blocked: false };
  return { text: "The listing could not be removed. Refresh to check it, then try again.", signIn: false, blocked: false };
}
export function removalSuccessText(title: string): string {
  return `${title} was removed. Any pending requests were declined and their money returned to the renters.`;
}
