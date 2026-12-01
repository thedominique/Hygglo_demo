"use client";

import { useEffect, useRef, type RefObject } from "react";
import { marketRequest } from "../lib/market-client";
import { createImpressionTracker, impressionsEnabled, type ImpressionTracker } from "../lib/recommendation-impressions";

type ObserverCtor = new (callback: IntersectionObserverCallback, options?: IntersectionObserverInit) => Pick<IntersectionObserver, "observe" | "disconnect">;
type Container = { querySelectorAll: (selector: string) => ArrayLike<Element> | Iterable<Element> };

/**
 * Observes `[data-listing-id]` cards inside the results container. A card counts only once at least half
 * of it intersects the viewport; rendered or prefetched but off-screen pages never count.
 * Returns a cleanup. Missing IntersectionObserver support simply disables reporting.
 */
export function observeImpressions(container: Container, tracker: Pick<ImpressionTracker, "seen">, Observer: ObserverCtor | undefined): () => void {
  if (!Observer) return () => undefined;
  const observer = new Observer((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting || entry.intersectionRatio < 0.5) continue;
      const id = (entry.target as HTMLElement).dataset?.listingId;
      if (id) tracker.seen(id);
    }
  }, { threshold: [0.5] });
  for (const element of Array.from(container.querySelectorAll("[data-listing-id]"))) observer.observe(element);
  return () => observer.disconnect();
}

/**
 * Best-effort Recommended-sort impression reporting for the signed-in account. `itemsKey` changes when
 * more cards render so new cards are observed. Account, sort or ranking-source changes dispose the
 * tracker, dropping unsent ids so nothing is reported under the next account.
 */
export function useRecommendationImpressions(container: RefObject<HTMLElement | null>, userId: string | null | undefined, sort: string, rankingSource: string | undefined, itemsKey: string) {
  const trackerRef = useRef<{ key: string; tracker: ImpressionTracker } | null>(null);
  const enabled = impressionsEnabled(userId, sort, rankingSource);
  const key = enabled ? `${userId}:${rankingSource}` : "";
  useEffect(() => {
    if (!key) return;
    const source = key.slice(key.lastIndexOf(":") + 1) as Parameters<typeof createImpressionTracker>[1];
    const expectedUser = key.slice(0, key.lastIndexOf(":"));
    const tracker = createImpressionTracker(batch => marketRequest("/recommendation-impressions", {
      method: "POST", headers: { "x-demo-expected-user-id": expectedUser }, body: JSON.stringify(batch), keepalive: true,
    }), source);
    trackerRef.current = { key, tracker };
    const flush = () => { if (document.visibilityState === "hidden") tracker.flush(); };
    document.addEventListener("visibilitychange", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      tracker.dispose();
      if (trackerRef.current?.tracker === tracker) trackerRef.current = null;
    };
  }, [key]);
  useEffect(() => {
    const current = trackerRef.current;
    const element = container.current;
    if (!key || !current || current.key !== key || !element) return;
    try { return observeImpressions(element, current.tracker, typeof IntersectionObserver === "undefined" ? undefined : IntersectionObserver); }
    catch { return undefined; }
  }, [container, key, itemsKey]);
}
