"use client";

import { useEffect, useState } from "react";
import { marketRequest } from "../lib/market-client";
import { parseRecommendationStats, type RecommendationStats } from "../lib/recommendation-impressions";
import { useSession } from "./session-provider";

/**
 * Self-contained, unobtrusive panel with the signed-in account's private recommendation outcome stats.
 * Renders nothing when signed out or when stats are unavailable; never blocks the surrounding page.
 */
export function RecommendationOutcomeStats() {
  const { user, loading } = useSession();
  const userId = loading ? null : user?.id ?? null;
  const [state, setState] = useState<{ userId: string; stats: RecommendationStats } | null>(null);
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    marketRequest<unknown>("/recommendation-stats", { signal: controller.signal, headers: { "x-demo-expected-user-id": userId } })
      .then((value) => { const stats = parseRecommendationStats(value); if (stats && !controller.signal.aborted) setState({ userId, stats }); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [userId]);
  // Scope to the current account at render time so a switched account never sees the previous numbers.
  const stats = state && state.userId === userId ? state.stats : null;
  if (!stats) return null;
  const rate = stats.conversionRate === null ? "–" : `${Math.round(stats.conversionRate * 100)}%`;
  return <details className="hd-recommendation-outcomes" data-testid="recommendation-outcome-stats">
    <summary>Your recommendation outcomes (demo)</summary>
    <p>Recommended cards you saw: {stats.shownListings} listings ({stats.impressions} hourly views). Completed rentals you made: {stats.completedRentals}, of which {stats.attributedRentals} followed a view of the same listing within {stats.attributionWindowDays} days ({stats.attributedListings} listings, {rate} of listings seen).</p>
    <p><small>Descriptive only, not proof that the recommendation caused the rental. Counted since tracking began, server time (UTC), only for completed paid rentals; views are reported by your browser. Algorithm {stats.algorithmVersion}. Private to you.</small></p>
  </details>;
}
