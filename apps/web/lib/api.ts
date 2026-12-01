import "server-only";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { fetchCategories, fetchListing, fetchListings } from "./catalogue";
import type { CatalogueQuery, ListingQuery } from "@demo/contracts";
import { fetchCataloguePage } from "./catalogue-page-request";

// Only validated, read-only catalogue results enter the Data Cache. Rejected
// requests (including malformed payloads and 404s) are never stored. Arguments
// include the API origin and every filter/id so environments cannot share data.
const cachedListings = unstable_cache(
  (base: string, q: string, category: string) => fetchListings(base, { q, category }),
  ["catalogue-listings-v1"], { revalidate: 60, tags: ["catalogue"] },
);
const cachedCategories = unstable_cache(
  (base: string) => fetchCategories(base),
  ["catalogue-categories-v1"], { revalidate: 60 },
);
const cachedListing = unstable_cache(
  (base: string, id: string) => fetchListing(base, id),
  ["catalogue-listing-v1"], { revalidate: 60, tags: ["catalogue"] },
);

// Read at request time, not at build time. This value never enters client props.
function apiBaseUrl(): string {
  return process.env.API_BASE_URL ?? "http://127.0.0.1:4000";
}

const listingsForRequest = cache(cachedListings);
export const getListings = (query: ListingQuery) => listingsForRequest(apiBaseUrl(), query.q ?? "", query.category ?? "");
export const getCategories = cache(() => cachedCategories(apiBaseUrl()));
// Session-aware catalogue pages must never enter the public listings cache.
export const getCataloguePage = (query: CatalogueQuery, sessionCookie?: string) => fetchCataloguePage(apiBaseUrl(), query, sessionCookie);
// Share the same promise between generateMetadata and the page, even on failure.
export const getListing = cache((id: string) => cachedListing(apiBaseUrl(), id));
