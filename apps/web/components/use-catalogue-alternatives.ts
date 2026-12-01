"use client";

import { useEffect, useMemo, useState } from "react";
import { catalogueResponseSchema, type CatalogueResponse, type Listing } from "@demo/contracts";
import { marketRequest } from "../lib/market-client";
import { planAlternatives, type AlternativePlan } from "../lib/catalogue-alternatives";
import type { CatalogueFilters } from "../lib/catalogue-search";

/** Quiet time after the main page settles, so typing does not fan out extra requests. */
export const ALTERNATIVES_SETTLE_MS = 250;
type Loaded = { key: string; status: "loading" | "ready" | "error"; lists: Listing[][] };

/**
 * At most two bounded alternative queries for the search on screen, only after its first main page arrived.
 * Results are scoped to identity and plan, so a late answer for an older search or account never renders.
 */
export function useCatalogueAlternatives({ filters, primaryPage, identity, enabled, nearCity }: { filters: CatalogueFilters; primaryPage: CatalogueResponse | null; identity: string; enabled: boolean; nearCity?: string }) {
  const primaryItems = primaryPage?.items;
  // Paging appends to items; the plan only depends on the first page, so loading more never refetches.
  const firstPage = useMemo(() => primaryItems?.slice(0, 12).map((item) => item.category).join("|") ?? null, [primaryItems]);
  const plans: AlternativePlan[] = useMemo(() => !enabled || firstPage === null ? [] : planAlternatives(filters, firstPage ? firstPage.split("|").map((category) => ({ category })) : [], nearCity),
    [enabled, firstPage, filters.q, filters.category, filters.occasion, filters.city, filters.startDate, filters.endDate, filters.sort, nearCity]);
  const key = plans.length ? `${identity}\u0001${plans.map((plan) => plan.params).join("\u0001")}` : "";
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoaded({ key, status: "loading", lists: [] });
      Promise.all(plans.map(async (plan) => catalogueResponseSchema.parse(await marketRequest(`/catalogue?${plan.params}`, { signal: controller.signal })).items))
        .then((lists) => { if (!controller.signal.aborted) setLoaded({ key, status: "ready", lists }); })
        .catch(() => { if (!controller.signal.aborted) setLoaded({ key, status: "error", lists: [] }); });
    }, ALTERNATIVES_SETTLE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, attempt]);
  const current = loaded && loaded.key === key ? loaded : null;
  return { plans, status: !key ? "idle" as const : current?.status ?? "loading" as const, lists: current?.lists ?? [], retry: () => setAttempt((value) => value + 1) };
}
