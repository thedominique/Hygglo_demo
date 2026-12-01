"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { catalogueResponseSchema } from "@demo/contracts";
import { marketRequest } from "../lib/market-client";
import { filtersUrl, parseCatalogueFilters, type CatalogueFilters } from "../lib/catalogue-search";
import { cityHistoryKey, readSavedCity, readSearchChoices, resolveSearchDefaults, searchChoicesKey, validDefaultCity, type SearchChoices } from "../lib/catalogue-defaults";

// In-memory fallback keeps deliberate clears on client navigation even when storage is blocked.
// Neither map is shared with a server render; every entry is identity-scoped.
const sessionChoices = new Map<string, SearchChoices>();
const manualCities = new Map<string, string>();
function choicesFor(identity: string, today: string): SearchChoices | null {
  const memory = sessionChoices.get(identity);
  if (memory) return readSearchChoices({ getItem: () => JSON.stringify(memory) }, identity, today);
  try { return readSearchChoices(window.sessionStorage, identity, today); } catch { return null; }
}
function savedCityFor(identity: string): string | null {
  try { return manualCities.get(identity) ?? readSavedCity(window.localStorage, identity); } catch { return manualCities.get(identity) ?? null; }
}
function historyFilters(identity: string, today: string): CatalogueFilters | null {
  if (typeof window === "undefined") return null;
  const snapshot = window.history.state?.__catalogueDefaults;
  const parsed = snapshot?.identity === identity ? parseCatalogueFilters(snapshot.filters ?? {}, today) : null;
  const params = new URLSearchParams(window.location.search);
  return parsed && !params.has("startDate") && !params.has("endDate") ? { ...parsed, startDate: "", endDate: "" } : parsed;
}
function remember(identity: string, filters: CatalogueFilters) {
  const choice = { city: filters.city, startDate: filters.startDate, endDate: filters.endDate };
  sessionChoices.set(identity, choice);
  try { window.sessionStorage.setItem(searchChoicesKey(identity), JSON.stringify(choice)); } catch {}
}
/** URL filters are public and explicit. Empty values preserve All cities / Any dates on deep links. */
function choiceUrl(filters: CatalogueFilters): string {
  const url = new URL(filtersUrl(filters), window.location.origin);
  if (!filters.city) url.searchParams.set("city", "");
  if (!filters.startDate && !filters.endDate) { url.searchParams.set("startDate", ""); url.searchParams.set("endDate", ""); }
  return url.pathname + url.search + url.hash;
}

export function useCatalogueDefaults({ initialFilters, initialCities, explicitCity, explicitDates, today, identity, ready }: {
  initialFilters: CatalogueFilters; initialCities: string[]; explicitCity: boolean; explicitDates: boolean; today: string; identity: string; ready: boolean;
}) {
  const [state, setState] = useState<{ identity: string; filters: CatalogueFilters; resolved: boolean }>(() => {
    const cached = historyFilters(identity, today) ?? sessionChoices.get(identity);
    const returning = typeof window !== "undefined" && window.event?.type === "popstate";
    // Native Back must render the same query synchronously so the loaded-page and
    // scroll cache can restore before the browser's scroll-restoration turn ends.
    return cached && ready && returning
      ? { identity, filters: { ...initialFilters, ...(explicitCity ? {} : { city: cached.city }) }, resolved: true }
      : { identity, filters: initialFilters, resolved: false };
  });
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const revision = useRef(0);
  // A different account never renders the preceding account's city, even before effects run.
  const matches = state.identity === identity;
  const filters = matches ? state.filters : { ...initialFilters, city: explicitCity ? initialFilters.city : "" };
  const resolved = matches && state.resolved;

  useEffect(() => {
    if (!ready || resolved) return;
    const controller = new AbortController();
    const version = revision.current;
    const choices = choicesFor(identity, today);
    const savedCity = savedCityFor(identity);
    const base = { ...initialFilters };
    const apply = (ownCity?: string) => {
      if (controller.signal.aborted || currentIdentity.current !== identity || revision.current !== version) return;
      const next = resolveSearchDefaults(base, { city: explicitCity, dates: explicitDates }, today, initialCities, choices, savedCity, ownCity);
      remember(identity, next);
      setState({ identity, filters: next, resolved: true });
      window.history.replaceState({ ...window.history.state, __catalogueDefaults: { identity, filters: next } }, "");
      // Defaults stay private state until an intentional filter edit. Do not rewrite a
      // public URL with a city inferred from a signed-in user's listing.
    };
    if (explicitCity || validDefaultCity(choices?.city ?? savedCity, initialCities) !== null || identity === "anonymous") {
      apply();
    } else {
      // One authenticated listing is sufficient; never fetch history or the whole catalogue.
      void marketRequest("/my-listings?limit=1&offset=0", { signal: controller.signal }).then((value) => {
        const page = catalogueResponseSchema.parse(value);
        const item = page.items[0];
        apply(item?.owner?.id === identity ? item.city : undefined);
      }).catch(() => { apply(); });
    }
    return () => controller.abort();
  }, [identity, ready, resolved, initialFilters, initialCities, explicitCity, explicitDates, today]);

  const update = useCallback((next: CatalogueFilters, valid: boolean, manualCity = false) => {
    revision.current += 1;
    setState({ identity, filters: next, resolved: true });
    if (manualCity) {
      manualCities.set(identity, next.city);
      try { window.localStorage.setItem(cityHistoryKey(identity), next.city); } catch {}
    }
    if (valid) {
      remember(identity, next);
      const href = choiceUrl(next);
      if (window.location.pathname + window.location.search + window.location.hash !== href) window.history.pushState({ __catalogueDefaults: { identity, filters: next } }, "", href);
    }
  }, [identity]);
  const restore = useCallback((next: CatalogueFilters) => {
    revision.current += 1;
    const restored = historyFilters(identity, today) ?? next;
    remember(identity, restored);
    setState({ identity, filters: restored, resolved: true });
  }, [identity, today]);
  return { filters, resolved, update, restore };
}
