import { recommendationStatsSchema, type RecommendationImpressionsRequest, type RecommendationStats } from "@demo/contracts";
export type { RecommendationStats } from "@demo/contracts";
/**
 * Client side of the private recommendation outcome demo. The browser only reports listing ids of
 * Recommended-sort cards that were actually visible; it never receives or stores anyone's history.
 * Reporting is best effort: every failure is swallowed so search, booking and payment never depend on it.
 * source='none' still records generic Recommended cards, not individualized recommendations.
 */
export type RankingSource = RecommendationImpressionsRequest["rankingSource"];
export type ImpressionBatch = RecommendationImpressionsRequest;
export type ImpressionSend = (batch: ImpressionBatch) => Promise<unknown>;

export const IMPRESSION_BATCH_MAX = 24;
export const IMPRESSION_FLUSH_MS = 1500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only signed-in users on the Recommended sort; anything else never reports. */
export function impressionsEnabled(userId: string | null | undefined, sort: string, rankingSource: string | undefined): rankingSource is RankingSource {
  return Boolean(userId) && sort === "recommended" && ["none", "history", "collaborative", "hybrid"].includes(rankingSource ?? "");
}

type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
const defaultTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };

/**
 * One tracker per signed-in account. Each listing id is reported at most once per tracker; the server
 * also deduplicates per user/listing/hour, so observer repeats and retries are harmless. After dispose()
 * (account switch, sign-out, sort change, unmount) pending ids are dropped, never sent under another account.
 */
export function createImpressionTracker(send: ImpressionSend, rankingSource: RankingSource, timers: Timers = defaultTimers) {
  const seen = new Set<string>();
  let pending: string[] = [];
  let timer: unknown = null;
  let disposed = false;
  const flush = () => {
    if (timer !== null) { timers.clear(timer); timer = null; }
    while (!disposed && pending.length) {
      const listingIds = pending.slice(0, IMPRESSION_BATCH_MAX);
      pending = pending.slice(IMPRESSION_BATCH_MAX);
      try { void Promise.resolve(send({ rankingSource, listingIds })).catch(() => undefined); } catch { /* never affect the page */ }
    }
  };
  return {
    seen(listingId: string) {
      const id = listingId.toLowerCase();
      if (disposed || !UUID.test(id) || seen.has(id)) return;
      seen.add(id); pending.push(id);
      if (pending.length >= IMPRESSION_BATCH_MAX) flush();
      else if (timer === null) timer = timers.set(flush, IMPRESSION_FLUSH_MS);
    },
    flush,
    dispose() { disposed = true; pending = []; if (timer !== null) { timers.clear(timer); timer = null; } },
  };
}
export type ImpressionTracker = ReturnType<typeof createImpressionTracker>;

/** Validate the shared private descriptive stats contract. */
export function parseRecommendationStats(value: unknown): RecommendationStats | null {
  const result = recommendationStatsSchema.safeParse(value);
  return result.success ? result.data : null;
}
