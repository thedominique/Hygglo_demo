import type { Booking, Listing } from "@demo/contracts";
import { isCalendarDate, type CatalogueSort } from "./catalogue-search";
import { hasCollaborativeSignal, type CollaborativeScores } from "./collaborative-recommendations";

const DAY = 86_400_000;
const HALF_LIFE_DAYS = 180;
export type RentalPreference = { slug: string; weight: number };
export type RentalPreferences = { completedRentals: number; categories: RentalPreference[] };
export type RentalHistoryEntry = Pick<Booking, "id" | "listingId" | "renter" | "owner" | "status" | "paymentStatus" | "endDate" | "financialPolicyVersion" | "ownerEarningsStatus">;

/** Rental dates are calendar dates in the marketplace's Swedish timezone. */
export function stockholmToday(now = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Confirmed is not proof of payment. New-policy demo completion is an explicit milestone. */
export function isCompletedRental(booking: RentalHistoryEntry, userId: string, today: string): boolean {
  return booking.renter.id === userId && booking.owner.id !== userId
    && booking.status === "confirmed" && (booking.paymentStatus === "paid" || booking.paymentStatus === "credited")
    && isCalendarDate(booking.endDate)
    && (booking.endDate < today || (booking.financialPolicyVersion === "original-source-v1" && booking.ownerEarningsStatus === "available"));
}

/** Only explicit public category metadata is used; missing listings and free text teach nothing. */
export function buildRentalPreferences(history: readonly RentalHistoryEntry[], listings: readonly Pick<Listing, "id" | "category">[], userId: string | null, today: string): RentalPreferences | null {
  if (!userId || !isCalendarDate(today)) return null;
  const categoriesById = new Map(listings.map((listing) => [listing.id, listing.category]));
  const weights = new Map<string, number>();
  const seen = new Set<string>();
  let completedRentals = 0;
  for (const booking of history) {
    const category = categoriesById.get(booking.listingId);
    if (!category || seen.has(booking.id) || !isCompletedRental(booking, userId, today)) continue;
    seen.add(booking.id);
    completedRentals++;
    const ageDays = Math.max(0, (Date.parse(today) - Date.parse(booking.endDate)) / DAY);
    const weight = 2 ** (-ageDays / HALF_LIFE_DAYS);
    weights.set(category, (weights.get(category) ?? 0) + weight);
  }
  const total = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
  if (!completedRentals || !total) return null;
  const categories = [...weights].map(([slug, weight]) => ({ slug, weight: weight / total }));
  // Equal category weights retain first qualifying rental order; listing ties retain catalogue order.
  categories.sort((a, b) => b.weight - a.weight);
  return { completedRentals, categories };
}

/** Bounded category affinity, not an inference about a person's identity or circumstances. */
export function rentalPreferenceScore(listing: Pick<Listing, "category">, profile: RentalPreferences): number {
  return Math.max(0, Math.min(1, profile.categories.find((item) => item.slug === listing.category)?.weight ?? 0));
}

export const OWN_CATEGORY_WEIGHT = 0.6;
export const COLLABORATIVE_WEIGHT = 0.4;

/**
 * Hybrid score: 60% own category affinity + 40% aggregate collaborative score
 * when both signals exist; either alone otherwise; null when there is none.
 */
export function hybridScore(listing: Pick<Listing, "id" | "category">, profile: RentalPreferences | null, collaborative: CollaborativeScores | null = null): number | null {
  const collab = hasCollaborativeSignal(collaborative) ? Math.max(0, Math.min(1, collaborative.scores.get(listing.id) ?? 0)) : null;
  const own = profile ? rentalPreferenceScore(listing, profile) : null;
  if (own !== null && collab !== null) return OWN_CATEGORY_WEIGHT * own + COLLABORATIVE_WEIGHT * collab;
  return own ?? collab;
}

/** Call after all hard filters and owner exclusion. Never adds results or overrides explicit sorts. */
export function personaliseRecommended<T extends Pick<Listing, "id" | "category">>(results: T[], sort: CatalogueSort, profile: RentalPreferences | null, collaborative: CollaborativeScores | null = null): T[] {
  if (sort !== "recommended" || (!profile && !hasCollaborativeSignal(collaborative))) return results;
  return results.map((listing, index) => ({ listing, index, score: hybridScore(listing, profile, collaborative) ?? 0 }))
    .sort((a, b) => b.score - a.score || a.index - b.index).map(({ listing }) => listing);
}
