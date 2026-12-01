import type { RecommendationsResponse } from "@demo/contracts";
export type { RecommendationsResponse } from "@demo/contracts";

/** Deliberately small-demo limits. Overflow rejects the WHOLE snapshot, never a partial profile. */
export const RECOMMENDATION_LIMITS = { listings: 500, rentals: 20_000 } as const;
export type RecommendationListing = { id: string; ownerId: string | null };
export type PositiveInteraction = { userId: string; listingId: string; weight: 2 };
export const noRecommendations = (): RecommendationsResponse => ({ items: [], source: "none" });

/**
 * Item-vector cosine from qualifying completed rentals only, each weighted 2;
 * repeated actions on an item take MAX, never SUM. Own items teach nothing.
 * Two distinct overlaps admit a neighbor; two distinct neighbors must support an item.
 * This is a basic privacy guard, NOT anonymity, differential privacy or a prediction of taste.
 * Inputs must be a complete bounded snapshot; the router rejects overflow before calling.
 */
export function collaborativeRecommendations(
  userId: string, listings: readonly RecommendationListing[], interactions: readonly PositiveInteraction[],
): RecommendationsResponse {
  if (listings.length > RECOMMENDATION_LIMITS.listings
    || interactions.length > RECOMMENDATION_LIMITS.rentals) return noRecommendations();
  const catalogue = new Map(listings.map((listing) => [listing.id, listing]));
  const profiles = new Map<string, Map<string, number>>();
  for (const action of interactions) {
    const listing = catalogue.get(action.listingId);
    if (!listing || listing.ownerId === action.userId || action.weight !== 2) continue;
    let profile = profiles.get(action.userId);
    if (!profile) { profile = new Map(); profiles.set(action.userId, profile); }
    profile.set(action.listingId, Math.max(profile.get(action.listingId) ?? 0, action.weight));
  }
  const current = profiles.get(userId);
  if (!current || current.size < 2) return noRecommendations();
  const norm = (profile: Map<string, number>) => Math.sqrt([...profile.values()].reduce((sum, value) => sum + value * value, 0));
  const currentNorm = norm(current);
  const candidates = new Map<string, { support: number; weighted: number }>();
  let totalSimilarity = 0;
  // Stable accumulation order also makes floating-point ties repeatable across DB plans.
  for (const [peerId, profile] of [...profiles].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (peerId === userId) continue;
    let shared = 0, dot = 0;
    for (const [id, value] of profile) {
      const ours = current.get(id);
      if (ours) { shared++; dot += value * ours; }
    }
    if (shared < 2) continue;
    const similarity = Math.max(0, Math.min(1, dot / (currentNorm * norm(profile))));
    if (!Number.isFinite(similarity) || similarity <= 0) continue;
    totalSimilarity += similarity;
    for (const [id, value] of profile) {
      if (current.has(id) || catalogue.get(id)?.ownerId === userId) continue;
      const candidate = candidates.get(id) ?? { support: 0, weighted: 0 };
      candidate.support++;
      candidate.weighted += similarity * value / 2;
      candidates.set(id, candidate);
    }
  }
  const items = [...candidates].filter(([, item]) => item.support >= 2).map(([listingId, item]) => ({
    listingId, score: Math.max(0, Math.min(1, item.weighted / totalSimilarity)),
  })).filter((item) => Number.isFinite(item.score) && item.score > 0)
    .sort((a, b) => b.score - a.score || (a.listingId < b.listingId ? -1 : a.listingId > b.listingId ? 1 : 0));
  return items.length ? { items, source: "collaborative" } : noRecommendations();
}
