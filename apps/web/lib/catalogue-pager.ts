import type { CatalogueResponse } from "@demo/contracts";
import { cityCentres, distanceKm, validCoordinates, type CatalogueFilters, type Coordinates } from "./catalogue-search";

export const CATALOGUE_PAGE_SIZE = 12;
/** Device coordinates stay local. Only a supported, coarse city name crosses the wire. */
export function nearestCatalogueCity(coords?: Coordinates): string | undefined {
  if (!coords || !validCoordinates(coords)) return undefined;
  return Object.keys(cityCentres).sort((a, b) => distanceKm(coords, cityCentres[a]!) - distanceKm(coords, cityCentres[b]!))[0];
}
export function cataloguePageParams(filters: CatalogueFilters, offset = 0, nearCity?: string): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of ["q", "category", "city", "occasion", "startDate", "endDate", "sort"] as const) {
    if (filters[key]) params.set(key, filters[key]);
  }
  params.set("offset", String(offset));
  params.set("limit", String(CATALOGUE_PAGE_SIZE));
  if (filters.sort === "nearest" && nearCity && cityCentres[nearCity]) params.set("nearCity", nearCity);
  return params;
}
export type CataloguePageState = { page: CatalogueResponse | null; loading: boolean; error: string | null };
export type CataloguePageLoader = (offset: number, signal: AbortSignal) => Promise<CatalogueResponse>;

/** One request at a time; failed offsets never advance, and obsolete responses cannot publish. */
export class CataloguePager {
  private state: CataloguePageState;
  private listeners = new Set<() => void>();
  private controller: AbortController | null = null;
  private generation = 0;
  constructor(private loadPage: CataloguePageLoader, initial: CatalogueResponse | null = null) {
    this.state = { page: initial, loading: false, error: null };
  }
  snapshot = (): CataloguePageState => this.state;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(state: CataloguePageState) { this.state = state; this.listeners.forEach((listener) => listener()); }
  cancel = () => { this.generation += 1; this.controller?.abort(); this.controller = null; if (this.state.loading) this.publish({ ...this.state, loading: false }); };
  load = async (): Promise<void> => {
    if (this.controller || this.state.page?.nextOffset === null) return;
    const offset = this.state.page?.nextOffset ?? 0;
    const version = ++this.generation;
    const controller = new AbortController();
    this.controller = controller;
    this.publish({ ...this.state, loading: true, error: null });
    try {
      const response = await this.loadPage(offset, controller.signal);
      if (version !== this.generation || controller.signal.aborted) return;
      if (response.nextOffset !== null && response.nextOffset <= offset) throw new Error("Invalid page cursor");
      const items = new Map(this.state.page?.items.map((item) => [item.id, item]) ?? []);
      response.items.forEach((item) => items.set(item.id, item));
      this.publish({ page: { ...response, items: [...items.values()], nextAvailable: { ...this.state.page?.nextAvailable, ...response.nextAvailable } }, loading: false, error: null });
    } catch {
      if (version === this.generation && !controller.signal.aborted) this.publish({ ...this.state, loading: false, error: "We couldn’t load these items. Try again; your place is saved." });
    } finally { if (version === this.generation) this.controller = null; }
  };
}

export function allowAutomaticCatalogueLoad(connection?: { saveData?: boolean; effectiveType?: string }): boolean {
  return !connection?.saveData && !["slow-2g", "2g"].includes(connection?.effectiveType ?? "");
}
