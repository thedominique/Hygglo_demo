import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CatalogueResponse, Category, Listing } from "@demo/contracts";
import { marketRequest } from "./lib/market";
import {
  EMPTY_FILTERS, alternativeCards, appendPage, catalogueErrorMessage, cataloguePath, errorStatus, filtersError, filtersKey, isAbort, normaliseFilters,
  parseCataloguePage, parseCategories, planAlternatives, todayUtc, type AlternativeCard, type AlternativePlan, type CatalogueFilters,
} from "./lib/catalogueSearch";
import {
  DemandSignalCapture, createImpressionTracker, createSignalLedger, demandCandidate, impressionsEnabled, parseSignalResponse, reconcileIntent,
  searchIntentKey, type ImpressionTracker, type SearchIntent, type SignalSender,
} from "./lib/signals";

export type SearchSource = "traditional" | "ai-search";
export type CommittedSearch = { filters: CatalogueFilters; source: SearchSource };

/** What the catalogue keeps per account, so Back, remounts and account switches never mix identities. */
export type Snapshot = { draft: string; filters: CatalogueFilters; committed: CommittedSearch | null; intent: SearchIntent | null; page: CatalogueResponse | null; pageKey: string | null; scrollY: number };
const blank = (): Snapshot => ({ draft: "", filters: { ...EMPTY_FILTERS }, committed: null, intent: null, page: null, pageKey: null, scrollY: 0 });
const snapshots = new Map<string, Snapshot>();
/** Test hook: forget every saved catalogue state. */
export function resetCatalogueStore(): void { snapshots.clear(); }
export function identityKey(userId: string | null | undefined): string { return userId ? `user:${userId}` : "guest"; }
export function readSnapshot(identity: string): Snapshot { return snapshots.get(identity) ?? blank(); }
export function writeSnapshot(identity: string, patch: Partial<Snapshot>): Snapshot {
  const next = { ...readSnapshot(identity), ...patch };
  snapshots.set(identity, next);
  return next;
}
/** The page key a snapshot's page must carry to be shown for this identity and search. */
export function requestKeyFor(identity: string, filters: CatalogueFilters): string { return `${identity}\u0001${filtersKey(filters)}`; }

/** The demand-signal intent of a deliberate search (Search button, keyboard submit or an applied assistant search). */
export function committedIntent(current: Pick<Snapshot, "filters" | "intent">, source: SearchSource, next: CatalogueFilters): SearchIntent {
  return { intentKey: searchIntentKey(next), fromKey: searchIntentKey(current.filters), source, seq: (current.intent?.seq ?? 0) + 1 };
}

/** One ledger per app lifetime: remounting the catalogue never resends a search signal. */
const demandLedger = createSignalLedger();
const sendDemandSignal: SignalSender = async (request, expectedUserId, signal) => {
  parseSignalResponse(await marketRequest("/demand-signals", { method: "POST", body: request, expectedUserId, signal }));
};

type Status = "idle" | "loading" | "ready" | "error";
export type CatalogueState = ReturnType<typeof useCatalogue>;

/**
 * Server-side catalogue search with bounded paging. Text runs only on an explicit search; chips and sort
 * apply at once but never count as a deliberate search for demand signals. Own listings and the
 * Recommended order come from the session cookie, so nothing loads until the session is known.
 */
export function useCatalogue({ userId, sessionLoading, revision }: { userId: string | null; sessionLoading: boolean; revision: number }) {
  const identity = identityKey(userId);
  const [held, setHeld] = useState(() => ({ identity, snap: readSnapshot(identity) }));
  // An account switch swaps to that account's own saved state; another account's page never shows.
  if (held.identity !== identity) setHeld({ identity, snap: readSnapshot(identity) });
  const shown = held.identity === identity ? held.snap : readSnapshot(identity);
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const update = useCallback((patch: Partial<Snapshot>) => {
    const owner = identityRef.current;
    const snap = writeSnapshot(owner, patch);
    setHeld({ identity: owner, snap });
  }, []);

  const filters = shown.filters;
  const today = todayUtc();
  const invalid = filtersError(filters, today);
  const requestKey = requestKeyFor(identity, filters);
  const [status, setStatus] = useState<Status>(shown.page && shown.pageKey === requestKey ? "ready" : "idle");
  const [error, setError] = useState<string | null>(null);
  const [failedStatus, setFailedStatus] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [moreStatus, setMoreStatus] = useState<"idle" | "loading" | "error">("idle");
  const [moreError, setMoreError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const moreController = useRef<AbortController | null>(null);
  const lastRun = useRef({ revision, attempt });

  // First page of the search on screen. Revision changes, retries and pull-to-refresh keep old cards visible.
  useEffect(() => {
    if (sessionLoading || invalid) { controller.current?.abort(); return; }
    const saved = readSnapshot(identity);
    const forced = lastRun.current.revision !== revision || lastRun.current.attempt !== attempt;
    lastRun.current = { revision, attempt };
    if (saved.page && saved.pageKey === requestKey && !forced) { setStatus("ready"); return; }
    controller.current?.abort(); moreController.current?.abort(); moreController.current = null;
    const request = new AbortController();
    controller.current = request;
    const keepVisible = Boolean(saved.page && saved.pageKey === requestKey);
    if (!keepVisible) update({ page: null, pageKey: null });
    setStatus("loading"); setError(null); setMoreStatus("idle"); setMoreError(null);
    marketRequest(cataloguePath(saved.filters, 0), { signal: request.signal })
      .then((payload) => {
        if (request.signal.aborted || identityRef.current !== identity) return;
        update({ page: parseCataloguePage(payload), pageKey: requestKey });
        setStatus("ready");
      })
      .catch((caught: unknown) => {
        if (request.signal.aborted || isAbort(caught) || identityRef.current !== identity) return;
        setStatus(keepVisible ? "ready" : "error");
        setError(catalogueErrorMessage(caught, keepVisible)); setFailedStatus(errorStatus(caught));
      })
      .finally(() => { if (controller.current === request) { controller.current = null; setRefreshing(false); } });
    return () => { request.abort(); if (controller.current === request) { controller.current = null; setRefreshing(false); } };
  }, [requestKey, sessionLoading, invalid, revision, attempt, identity, update]);

  useEffect(() => () => { controller.current?.abort(); moreController.current?.abort(); }, []);

  const page = shown.page && shown.pageKey === requestKey ? shown.page : null;
  const loadMore = useCallback(() => {
    const owner = identityRef.current;
    const current = readSnapshot(owner);
    if (!current.page || current.pageKey !== requestKey || current.page.nextOffset === null || moreController.current || controller.current) return;
    const request = new AbortController();
    moreController.current = request;
    setMoreStatus("loading"); setMoreError(null);
    marketRequest(cataloguePath(current.filters, current.page.nextOffset), { signal: request.signal })
      .then((payload) => {
        if (request.signal.aborted || identityRef.current !== owner) return;
        const latest = readSnapshot(owner);
        if (!latest.page || latest.pageKey !== requestKey) return;
        update({ page: appendPage(latest.page, parseCataloguePage(payload)) });
        setMoreStatus("idle");
      })
      .catch((caught: unknown) => {
        if (request.signal.aborted || isAbort(caught)) return;
        setMoreStatus("error"); setMoreError(catalogueErrorMessage(caught, true));
      })
      .finally(() => { if (moreController.current === request) moreController.current = null; });
  }, [requestKey, update]);

  const refresh = useCallback(() => { setRefreshing(true); setAttempt((value) => value + 1); }, []);
  const retry = useCallback(() => { setError(null); setAttempt((value) => value + 1); }, []);

  /** Explicit search: the Search button / keyboard submit (traditional) or an applied assistant search (ai-search). */
  const search = useCallback((source: SearchSource, next: CatalogueFilters) => {
    const current = readSnapshot(identityRef.current);
    const clean = normaliseFilters(next);
    update({ filters: clean, draft: clean.q, intent: committedIntent(current, source, clean), committed: { filters: clean, source }, scrollY: 0 });
  }, [update]);
  /** Chips, sort and dates apply at once; they are not a deliberate search and record nothing. */
  const setFilters = useCallback((next: CatalogueFilters) => {
    const current = readSnapshot(identityRef.current);
    const clean = normaliseFilters(next);
    update({ filters: clean, intent: reconcileIntent(current.intent, clean), scrollY: 0 });
  }, [update]);
  const setDraft = useCallback((draft: string) => update({ draft }), [update]);
  const clear = useCallback(() => update({ filters: { ...EMPTY_FILTERS }, draft: "", intent: null, committed: null, scrollY: 0 }), [update]);
  const saveScroll = useCallback((y: number) => { writeSnapshot(identityRef.current, { scrollY: y }); }, []);

  // Demand signals: only a deliberate search's settled exact page, once per account and query.
  const capture = useRef<DemandSignalCapture | null>(null);
  useEffect(() => {
    const instance = new DemandSignalCapture(sendDemandSignal, undefined, undefined, demandLedger);
    capture.current = instance;
    return () => { instance.dispose(); if (capture.current === instance) capture.current = null; };
  }, []);
  const candidate = demandCandidate({
    userId, filters, queryKey: requestKey, pageKey: page ? requestKey : null, total: page?.total ?? null,
    loading: status === "loading", error: status === "error", enabled: !sessionLoading && !invalid, intent: shown.intent,
  });
  const candidateKey = candidate ? `${candidate.userId}\u0001${candidate.key}` : "";
  const candidateRef = useRef(candidate);
  candidateRef.current = candidate;
  useEffect(() => {
    try { capture.current?.setIdentity(sessionLoading ? null : userId); capture.current?.observe(candidateRef.current); } catch { /* tracking never breaks search */ }
  }, [candidateKey, userId, sessionLoading]);

  const alternatives = useAlternatives(filters, page, identity, !sessionLoading && !invalid && page !== null);

  return {
    identity, filters, draft: shown.draft, committed: shown.committed, page, items: page?.items ?? [], status, error, errorStatus: failedStatus, invalid,
    refreshing, moreStatus, moreError, hasMore: Boolean(page && page.nextOffset !== null), scrollY: shown.scrollY,
    search, setFilters, setDraft, clear, loadMore, refresh, retry, saveScroll, alternatives, today,
  };
}

/** Bounded alternative queries for the search on screen, fetched after its first page and a short settle. */
export function useAlternatives(filters: CatalogueFilters, page: CatalogueResponse | null, identity: string, enabled: boolean) {
  const firstCategories = page ? page.items.slice(0, 12).map((item) => item.category).join("|") : null;
  const searchKey = filtersKey(filters);
  const plans: AlternativePlan[] = useMemo(
    () => !enabled || firstCategories === null ? [] : planAlternatives(filters, firstCategories ? firstCategories.split("|").map((category) => ({ category })) : []),
    // filters is identified by searchKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabled, firstCategories, searchKey],
  );
  const key = plans.length ? `${identity}\u0001${plans.map((plan) => plan.path).join("\u0001")}` : "";
  const [loaded, setLoaded] = useState<{ key: string; status: Status; lists: Listing[][] } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const plansRef = useRef(plans);
  plansRef.current = plans;
  useEffect(() => {
    if (!key) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      setLoaded({ key, status: "loading", lists: [] });
      Promise.all(plansRef.current.map(async (plan) => parseCataloguePage(await marketRequest(plan.path, { signal: request.signal })).items))
        .then((lists) => { if (!request.signal.aborted) setLoaded({ key, status: "ready", lists }); })
        .catch(() => { if (!request.signal.aborted) setLoaded({ key, status: "error", lists: [] }); });
    }, 250);
    return () => { clearTimeout(timer); request.abort(); };
  }, [key, attempt]);
  const current = loaded && loaded.key === key ? loaded : null;
  const primaryIds = useMemo(() => new Set(page?.items.map((item) => item.id) ?? []), [page]);
  const cards: AlternativeCard[] = current?.status === "ready" ? alternativeCards(plans, current.lists, primaryIds) : [];
  const status: Status = !key ? "idle" : current?.status ?? "loading";
  return { plans, cards, status, retry: () => setAttempt((value) => value + 1) };
}

let categoriesCache: Category[] | null = null;
/** Categories for chips and names; a failure leaves search by text and city working. */
export function useCategories() {
  const [items, setItems] = useState<Category[]>(categoriesCache ?? []);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (categoriesCache && attempt === 0) return;
    const request = new AbortController();
    marketRequest("/categories", { signal: request.signal })
      .then((payload) => { const list = parseCategories(payload); if (list.length) { categoriesCache = list; setItems(list); setFailed(false); } else setFailed(true); })
      .catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [attempt]);
  return { categories: items, failed, retry: () => setAttempt((value) => value + 1) };
}

/**
 * Best-effort Recommended-sort impressions for the signed-in account: only cards at least half visible
 * while the catalogue is the active route. Account, sort or ranking changes drop unsent ids.
 */
export function useRecommendationImpressions(userId: string | null, sort: string, rankingSource: string | undefined, active: boolean) {
  const enabled = active && impressionsEnabled(userId, sort, rankingSource);
  const key = enabled ? `${userId}\u0001${rankingSource}` : "";
  const tracker = useRef<ImpressionTracker | null>(null);
  useEffect(() => {
    if (!key) return;
    const [expectedUser, source] = key.split("\u0001") as [string, Parameters<typeof createImpressionTracker>[1]];
    const instance = createImpressionTracker((batch) => marketRequest("/recommendation-impressions", { method: "POST", body: batch, expectedUserId: expectedUser }), source);
    tracker.current = instance;
    return () => { instance.flush(); instance.dispose(); if (tracker.current === instance) tracker.current = null; };
  }, [key]);
  return useCallback((ids: readonly string[]) => { if (!key) return; for (const id of ids) tracker.current?.seen(id); }, [key]);
}
