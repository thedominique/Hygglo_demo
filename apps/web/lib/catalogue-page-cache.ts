import type { CatalogueResponse } from "@demo/contracts";

/**
 * Catalogue pages the user already loaded, used ONLY to restore a history
 * traversal (browser Back/Forward, or the listing's Back link that calls
 * history.back). A fresh navigation, search or reload always fetches, so
 * filters, ranking and server data are never silently stale.
 *
 * Memory only for this tab: nothing goes to URLs or storage. One identity at a
 * time; a different identity empties it before anything is read or written, and
 * writes for any other identity are ignored, so a late response for an earlier
 * account cannot be cached for, or shown to, the next one.
 */
export const CATALOGUE_CACHE_ENTRIES = 4;
export const CATALOGUE_CACHE_ITEMS = 480;

let owner: string | null = null;
let traversal = false;
const entries = new Map<string, CatalogueResponse>();

export function clearCataloguePages() { entries.clear(); }

/** Call during render with the current identity; switching identity drops every entry first. */
export function claimCatalogueIdentity(identity: string) {
  if (owner !== identity) { entries.clear(); owner = identity; }
}

/** Mark that the next catalogue mount comes from history traversal. Exported for tests. */
export function noteHistoryTraversal(value = true) { traversal = value; }

/** Loaded pages for this query, only while rendering a history traversal. */
export function restoreCataloguePages(identity: string, query: string): CatalogueResponse | null {
  claimCatalogueIdentity(identity);
  // React renders the traversal inside Next's popstate handler, which may run before ours.
  const fromHistory = traversal || (typeof window !== "undefined" && window.event?.type === "popstate");
  if (!fromHistory) return null;
  const page = entries.get(query);
  if (!page) return null;
  entries.delete(query); entries.set(query, page); // most recently used last
  return page;
}

export function saveCataloguePages(identity: string, query: string, page: CatalogueResponse | null) {
  if (owner !== identity) return;
  entries.delete(query);
  if (!page || page.items.length > CATALOGUE_CACHE_ITEMS) return;
  entries.set(query, page);
  let total = 0;
  for (const value of entries.values()) total += value.items.length;
  while (entries.size > CATALOGUE_CACHE_ENTRIES || total > CATALOGUE_CACHE_ITEMS) {
    const oldest = entries.keys().next().value!;
    total -= entries.get(oldest)!.items.length;
    entries.delete(oldest);
  }
}

export function cachedCatalogueQueries(): string[] { return [...entries.keys()]; }

if (typeof window !== "undefined") {
  // popstate is history traversal; a click, key press, input or submit starts something fresh.
  window.addEventListener("popstate", () => { traversal = true; }, true);
  const fresh = () => { traversal = false; };
  for (const type of ["click", "keydown", "input", "submit"]) window.addEventListener(type, fresh, true);
  // Bookings and approvals change availability; drop snapshots rather than show stale days.
  for (const type of ["demo-wallet-change", "booking-approvals-changed"]) window.addEventListener(type, clearCataloguePages);
}
