import type { Listing } from "@demo/contracts";
import { CATALOGUE_PAGE_SIZE, cataloguePageParams } from "./catalogue-pager";
import type { CatalogueFilters } from "./catalogue-search";

/** Cards per alternative query. The carousel never loads the whole catalogue. */
export const ALTERNATIVES_LIMIT = 8;
/** At most one query per kind: same item in other cities, then the same category. */
export const MAX_ALTERNATIVE_QUERIES = 2;

export type AlternativeKind = "other-cities" | "same-category";
export type AlternativePlan = {
  kind: AlternativeKind;
  /** Filters this query asks for; also what "Expand your search" applies on an explicit click. */
  filters: CatalogueFilters;
  /** Request parameters for /catalogue, limit included. */
  params: string;
  /** Category of a same-category query and whether the user chose it themselves. */
  category?: string;
  explicitCategory?: boolean;
  /** True when a same-category query dropped the user's occasion filter. */
  relaxedOccasion?: boolean;
  /** City the user chose; listings there are excluded from an other-cities query. */
  city?: string;
};
export type AlternativeCard = { listing: Listing; kind: AlternativeKind };

const describesItem = (filters: CatalogueFilters) => Boolean(filters.q.trim() || filters.category || filters.occasion);

/** True when the search narrows the catalogue at all. Sort alone does not. */
export function hasSearchFilters(filters: CatalogueFilters): boolean {
  return Boolean(filters.q.trim() || filters.category || filters.occasion || filters.city || filters.startDate || filters.endDate);
}

/** Most common category among genuine matches; ties go to the first one shown. Only the first page counts, so paging never changes it. */
export function matchedCategory(items: readonly Pick<Listing, "category">[]): string | null {
  const counts = new Map<string, number>();
  for (const item of items.slice(0, CATALOGUE_PAGE_SIZE)) counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  let best: string | null = null, top = 0;
  for (const [category, count] of counts) if (count > top) { best = category; top = count; }
  return best;
}

function plan(kind: AlternativeKind, filters: CatalogueFilters, nearCity: string | undefined, extra: Partial<AlternativePlan>): AlternativePlan {
  const params = cataloguePageParams(filters, 0, nearCity);
  params.set("limit", String(ALTERNATIVES_LIMIT));
  return { kind, filters, params: params.toString(), ...extra };
}

/**
 * Bounded, honest alternatives for the search on screen.
 * - other-cities keeps q, category, occasion, dates and sort, and only drops the chosen city.
 * - same-category keeps city, dates and sort, and only swaps the text/occasion for one category:
 *   the user's own category, else the main category of the genuine matches. No category is invented.
 * A search that names no item (city or dates only, or nothing) gets no alternatives.
 */
export function planAlternatives(filters: CatalogueFilters, primaryItems: readonly Pick<Listing, "category">[], nearCity?: string): AlternativePlan[] {
  if (!describesItem(filters)) return [];
  const plans: AlternativePlan[] = [];
  if (filters.city) plans.push(plan("other-cities", { ...filters, city: "" }, nearCity, { city: filters.city }));
  const narrowedBeyondCategory = Boolean(filters.q.trim() || filters.occasion);
  const category = filters.category || matchedCategory(primaryItems);
  if (category && narrowedBeyondCategory) plans.push(plan("same-category", { ...filters, q: "", occasion: "", category }, nearCity, { category, explicitCategory: Boolean(filters.category), relaxedOccasion: Boolean(filters.occasion) }));
  return plans.slice(0, MAX_ALTERNATIVE_QUERIES);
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

/**
 * Why a card is shown, naming every filter that was widened. Main results are only excluded as far as they are loaded,
 * so a same-category card may still match the text on a later main page: never call it a different item or a non-match.
 */
export function alternativeReason(card: AlternativeCard, plan: AlternativePlan | undefined, categoryName: (slug: string) => string): string {
  if (card.kind === "other-cities") return `Same search, in ${card.listing.city} — outside ${plan?.city ?? "your city"}`;
  const name = categoryName(plan?.category ?? card.listing.category);
  const occasion = plan?.relaxedOccasion ? ", occasion filter removed" : "";
  return plan?.explicitCategory ? `Same category (${name}) — broader item search${occasion}` : `Same category as your matches (${name}) — broader item search${occasion}`;
}

/** Label of the explicit "Expand your search" action for a plan. */
export function expandLabel(plan: AlternativePlan, categoryName: (slug: string) => string): string {
  if (plan.kind === "other-cities") return "Search all cities";
  const name = categoryName(plan.category ?? "");
  return `Show all ${name}${plan.filters.city ? ` in ${plan.filters.city}` : ""}`;
}
