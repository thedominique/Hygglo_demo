import { demandResponseSchema, demandSignalResponseSchema, type CatalogueQuery, type DemandGroup, type DemandResponse, type DemandSignalRequest } from "@demo/contracts";
import type { CatalogueFilters } from "./catalogue-search";

/** The six coarse catalogue cities local demand is grouped by. */
export const DEMAND_CITIES = ["Stockholm", "Göteborg", "Karlstad", "Malmö", "Uppsala", "Östersund"] as const;
/** The API accepts any coarse city name; the six above are the picker's defaults. */
export type DemandCity = string;
const coarseCity = /^[\p{L}][\p{L} '\-]{0,79}$/u;
export type DemandSource = NonNullable<DemandSignalRequest["source"]>;
export const EXPECTED_USER_HEADER = "X-Demo-Expected-User-Id";
/** Short coalescing delay after an explicit search settled; the explicit action, not a pause, is the trigger. */
export const DEMAND_SETTLE_MS = 250;
/** Hard caps per page lifetime: a broken backend or a runaway effect can never flood the API. */
export const MAX_SIGNALS_PER_PAGE = 20;
export const MAX_CONSECUTIVE_FAILURES = 2;
export const MAX_SUGGESTIONS = 3;

export function isDemandCity(value: unknown): value is DemandCity {
  return typeof value === "string" && coarseCity.test(value) && value.trim() === value;
}

/**
 * An explicit search action: Enter or the Search button (traditional), or a successful AI-search apply.
 * Typing pauses, URL restores, defaults, profile or city changes never create one.
 */
export type SearchIntent = { intentKey: string; fromKey: string; source: DemandSource; seq: number };
/** What a search asks for. Sort, paging and near-me ordering are not part of it. */
export function searchIntentKey(filters: CatalogueFilters): string {
  return [normaliseText(filters.q), filters.category, filters.city, filters.occasion ?? "", filters.startDate, filters.endDate].join("\u0001");
}
/**
 * Next intent state after the filters on screen changed. An AI apply may still show the filters it came from;
 * once its own filters appear that origin is dropped, so returning to either by hand never revives the intent.
 */
export function reconcileIntent(intent: SearchIntent | null, filters: CatalogueFilters): SearchIntent | null {
  if (!intent) return null;
  const key = searchIntentKey(filters);
  if (key === intent.intentKey) return intent.fromKey === key ? intent : { ...intent, fromKey: key };
  return key === intent.fromKey ? intent : null;
}
/** Source of the search on screen: the latest explicit search if it still matches, otherwise traditional. */
export function searchSourceFor(intent: SearchIntent | null, filters: CatalogueFilters): DemandSource {
  return intent && intent.intentKey === searchIntentKey(filters) ? intent.source : "traditional";
}

/** What the catalogue knows about the search on screen. Only an explicit search's settled, exact page may become a signal. */
export type SearchObservation = {
  userId: string | null;
  filters: CatalogueFilters;
  /** Canonical query string of the filters on screen. */
  queryKey: string;
  /** Query string the loaded page belongs to, or null while nothing for it has loaded. */
  pageKey: string | null;
  total: number | null;
  loading: boolean;
  error: boolean;
  /** False while session, defaults or filters are unsettled or invalid. */
  enabled: boolean;
  intent: SearchIntent | null;
};
export type DemandCandidate = { userId: string; key: string; request: DemandSignalRequest };

/** Normalise for dedup only; the server re-runs and classifies the query itself. */
function normaliseText(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("sv-SE");
}

/**
 * Returns the one signal a settled search may produce, or null.
 * Without an explicit intent for exactly this query nothing counts; neither do empty queries,
 * loading or failed pages, invalid filters, or pages that belong to another query.
 */
export function demandCandidate(observation: SearchObservation): DemandCandidate | null {
  const { userId, filters, queryKey, pageKey, total, loading, error, enabled, intent } = observation;
  if (!intent || intent.intentKey !== searchIntentKey(filters)) return null;
  const source = intent.source;
  if (!userId || !enabled || loading || error || total === null || pageKey === null || pageKey !== queryKey) return null;
  const q = filters.q.trim().replace(/\s+/g, " ");
  if (q.length < 2 || q.length > 100) return null;
  if (Boolean(filters.startDate) !== Boolean(filters.endDate)) return null;
  const query: CatalogueQuery = {
    q, category: filters.category, city: filters.city,
    occasion: (filters.occasion ?? "") as CatalogueQuery["occasion"],
    startDate: filters.startDate, endDate: filters.endDate,
    sort: "recommended", nearCity: "", offset: 0, limit: 12,
  };
  const key = [userId, source, normaliseText(q), query.category, query.city, query.occasion, query.startDate, query.endDate].join("\u0001");
  return { userId, key, request: { query, source } };
}

export type Timers = { set: (callback: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
const realTimers: Timers = { set: (callback, ms) => setTimeout(callback, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
export type SignalLedger = { sent: Set<string>; sends: number; failures: number };
export function createSignalLedger(): SignalLedger { return { sent: new Set(), sends: 0, failures: 0 }; }
export type SignalSender = (request: DemandSignalRequest, expectedUserId: string, signal: AbortSignal) => Promise<unknown>;

/**
 * Turns explicit, settled searches into at most one fire-and-forget POST per user and query.
 * Never throws, never retries, and stops entirely after repeated failures.
 */
export class DemandSignalCapture {
  private pending: { candidate: DemandCandidate; handle: unknown } | null = null;
  private inflight: { userId: string; controller: AbortController } | null = null;
  private identity: string | null = null;
  private disposed = false;
  /** The ledger may be shared so a remounted catalogue does not resend what this page already sent. */
  constructor(private readonly send: SignalSender, private readonly delayMs = DEMAND_SETTLE_MS, private readonly timers: Timers = realTimers, private readonly ledger: SignalLedger = createSignalLedger()) {}

  /** Call on every render-relevant change after setIdentity; an unchanged candidate keeps its timer. */
  observe(candidate: DemandCandidate | null): void {
    if (this.disposed) return;
    if (candidate && candidate.userId !== this.identity) candidate = null; // render from another account
    if (this.pending && this.pending.candidate.key === candidate?.key) return;
    this.cancelPending();
    if (!candidate || this.ledger.sent.has(candidate.key) || this.stopped()) return;
    const handle = this.timers.set(() => { this.pending = null; void this.fire(candidate); }, this.delayMs);
    this.pending = { candidate, handle };
  }

  /** Account switch or sign-out: forget the pending search and abort the other account's request. */
  setIdentity(userId: string | null): void {
    if (userId === this.identity) return;
    this.identity = userId;
    this.cancelPending();
    if (this.inflight && this.inflight.userId !== userId) { this.inflight.controller.abort(); this.inflight = null; }
  }

  dispose(): void {
    this.disposed = true;
    this.cancelPending();
    this.inflight?.controller.abort();
    this.inflight = null;
  }

  private stopped(): boolean { return this.ledger.sends >= MAX_SIGNALS_PER_PAGE || this.ledger.failures >= MAX_CONSECUTIVE_FAILURES; }
  private cancelPending(): void {
    if (this.pending) this.timers.clear(this.pending.handle);
    this.pending = null;
  }
  private async fire(candidate: DemandCandidate): Promise<void> {
    if (this.disposed || candidate.userId !== this.identity || this.ledger.sent.has(candidate.key) || this.stopped()) return;
    this.ledger.sent.add(candidate.key); // once per key, success or not: failures are never retried
    this.ledger.sends += 1;
    this.inflight?.controller.abort();
    const controller = new AbortController();
    this.inflight = { userId: candidate.userId, controller };
    try {
      await this.send(candidate.request, candidate.userId, controller.signal);
      this.ledger.failures = 0;
    } catch {
      // An account switch aborted it: not a failure, and that account may send it again later.
      if (controller.signal.aborted) { this.ledger.sent.delete(candidate.key); this.ledger.sends -= 1; } else this.ledger.failures += 1;
    } finally {
      if (this.inflight?.controller === controller) this.inflight = null;
    }
  }
}

/** Parses and validates the signal response; callers ignore the outcome either way. */
export function parseSignalResponse(value: unknown) { return demandSignalResponseSchema.parse(value); }

export function demandPath(city: DemandCity | null, offset = 0, limit = 24): string {
  const params = new URLSearchParams();
  if (city) params.set("city", city);
  params.set("offset", String(offset));
  params.set("limit", String(limit));
  return `/demand?${params}`;
}
export function parseDemandResponse(value: unknown): DemandResponse { return demandResponseSchema.parse(value); }

/** At most three promotable groups, each shown once, strongest first as the server ordered them. */
export function suggestionCards(response: DemandResponse | null): DemandGroup[] {
  if (!response) return [];
  const seen = new Set<string>();
  const minimum = response.methodology.minimumDistinctAccounts;
  return response.suggestions.filter((group) => {
    if (!group.promotable || group.distinctAccounts < minimum || seen.has(group.intentId)) return false;
    seen.add(group.intentId);
    return true;
  }).slice(0, MAX_SUGGESTIONS);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
/** Source breakdown in words; the numbers are the server's distinct-account counts, never estimates. */
export function sourceSummary(group: DemandGroup): string {
  const parts: string[] = [];
  if (group.searchAccounts > 0) parts.push(`${plural(group.searchAccounts, "account", "accounts")} searched and found nothing`);
  if (group.wantedAccounts > 0) parts.push(`${plural(group.wantedAccounts, "account", "accounts")} posted a wanted request`);
  return parts.length ? parts.join(" · ") : "No recent signals";
}
export function sourceTypes(group: DemandGroup): ("Search" | "Wanted post")[] {
  return [...(group.searchAccounts > 0 ? ["Search" as const] : []), ...(group.wantedAccounts > 0 ? ["Wanted post" as const] : [])];
}
export function thresholdProgress(group: DemandGroup, minimum: number): string {
  return group.promotable ? `${plural(group.distinctAccounts, "distinct account", "distinct accounts")} in 30 days` : `${group.distinctAccounts} of ${minimum} distinct accounts needed`;
}
