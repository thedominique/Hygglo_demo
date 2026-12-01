"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { catalogueResponseSchema, type CatalogueResponse } from "@demo/contracts";
import { CataloguePager } from "../lib/catalogue-pager";
import { marketRequest } from "../lib/market-client";
import { claimCatalogueIdentity, restoreCataloguePages, saveCataloguePages } from "../lib/catalogue-page-cache";

/** Scope data to both query and identity before rendering, not after an effect. */
export function useCataloguePages(query: string, identity: string, enabled: boolean, initialPage: CatalogueResponse | null, initialQuery: string, allowInitial: boolean) {
  const initialIdentity = useRef(identity);
  const initialAvailable = useRef(true);
  claimCatalogueIdentity(identity); // drop another identity's pages before anything renders
  const pager = useMemo(() => new CataloguePager(async (offset, signal) => {
    const params = new URLSearchParams(query);
    params.set("offset", String(offset));
    return catalogueResponseSchema.parse(await marketRequest(`/catalogue?${params}`, { signal }));
  }, restoreCataloguePages(identity, query) ?? (initialAvailable.current && allowInitial && query === initialQuery && identity === initialIdentity.current ? initialPage : null)), [query, identity]); // initial props are a one-time SSR seed; only history traversal reuses loaded pages
  useEffect(() => pager.subscribe(() => saveCataloguePages(identity, query, pager.snapshot().page)), [pager, identity, query]);
  const state = useSyncExternalStore(pager.subscribe, pager.snapshot, pager.snapshot);
  useEffect(() => {
    initialAvailable.current = false;
    if (enabled && !pager.snapshot().page) void pager.load();
    return pager.cancel;
  }, [pager, enabled]);
  return { ...state, loadMore: pager.load, pager };
}
