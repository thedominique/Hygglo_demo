"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { listingProvenanceSummarySchema, type DemandGroup, type DemandResponse, type ListingProvenanceSummary } from "@demo/contracts";
import { marketRequest } from "../lib/market-client";
import { EXPECTED_USER_HEADER, demandPath, parseDemandResponse, type DemandCity } from "../lib/local-demand";

type Loaded = { scope: string; first: DemandResponse; items: DemandGroup[]; nextOffset: number | null };
type State = { scope: string; data: Loaded | null; loading: boolean; error: boolean };
export type LocalDemandView = { data: Loaded | null; loading: boolean; error: boolean; loadMore: () => void; retry: () => void };

/**
 * Private, per-account aggregate demand. Data is scoped to identity and city before it renders:
 * a response for a previous account or city is aborted and can never publish.
 */
export function useLocalDemand(userId: string | null, city: DemandCity | null, limit: number, enabled = true): LocalDemandView {
  const scope = `${userId ?? ""}\u0001${city ?? "*"}\u0001${limit}`;
  const [state, setState] = useState<State>({ scope: "", data: null, loading: false, error: false });
  const controller = useRef<AbortController | null>(null);
  const [attempt, setAttempt] = useState(0);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  const load = useCallback((offset: number, previous: Loaded | null) => {
    if (!userId) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const requestScope = scope;
    setState({ scope: requestScope, data: previous, loading: true, error: false });
    marketRequest<unknown>(demandPath(city, offset, limit), { signal: current.signal }).then((value) => {
      const page = parseDemandResponse(value);
      if (current.signal.aborted || scopeRef.current !== requestScope) return;
      const seen = new Set(previous?.items.map((item) => item.intentId + item.city));
      const items = [...(previous?.items ?? []), ...page.items.filter((item) => !seen.has(item.intentId + item.city))];
      const nextOffset = page.nextOffset !== null && page.nextOffset > offset ? page.nextOffset : null;
      setState({ scope: requestScope, data: { scope: requestScope, first: previous?.first ?? page, items, nextOffset }, loading: false, error: false });
    }).catch(() => {
      if (!current.signal.aborted && scopeRef.current === requestScope) setState({ scope: requestScope, data: previous, loading: false, error: true });
    });
  }, [scope, userId, city, limit]);

  useEffect(() => {
    if (!enabled || !userId) return;
    load(0, null);
    return () => { controller.current?.abort(); controller.current = null; };
  }, [enabled, userId, load, attempt]);

  const visible = enabled && userId && state.scope === scope ? state : { data: null, loading: Boolean(enabled && userId), error: false };
  const loadMore = useCallback(() => {
    const data = state.scope === scopeRef.current ? state.data : null;
    if (!data || data.nextOffset === null || state.loading) return;
    load(data.nextOffset, data);
  }, [state, load]);
  return { data: visible.data, loading: visible.loading, error: visible.error, loadMore, retry: () => setAttempt((value) => value + 1) };
}

export type ProvenanceView = { summary: ListingProvenanceSummary | null; loading: boolean; error: boolean };
/** Catalogue-wide listing origin counts, bound to the rendering account; one request, no retry loop. */
export function useProvenanceSummary(userId: string | null): ProvenanceView {
  const [state, setState] = useState<{ userId: string | null } & ProvenanceView>({ userId: null, summary: null, loading: false, error: false });
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    setState({ userId, summary: null, loading: true, error: false });
    marketRequest<unknown>("/listing-provenance-summary", { signal: controller.signal, headers: { [EXPECTED_USER_HEADER]: userId } })
      .then((value) => { if (!controller.signal.aborted) setState({ userId, summary: listingProvenanceSummarySchema.parse(value), loading: false, error: false }); })
      .catch(() => { if (!controller.signal.aborted) setState({ userId, summary: null, loading: false, error: true }); });
    return () => controller.abort();
  }, [userId]);
  return userId && state.userId === userId ? { summary: state.summary, loading: state.loading, error: state.error } : { summary: null, loading: Boolean(userId), error: false };
}
