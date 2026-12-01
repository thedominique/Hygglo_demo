import {
  categoriesResponseSchema,
  listingSchema,
  listingQuerySchema,
  listingsResponseSchema,
  type CategoriesResponse,
  type Listing,
  type ListingQuery,
  type ListingsResponse,
} from "@demo/contracts";

export const API_TIMEOUT_MS = 5_000;
export type SearchParams = Record<string, string | string[] | undefined>;
export type ApiFetch = (input: URL, init: RequestInit) => Promise<Response>;

export class CatalogueUnavailableError extends Error {
  constructor() {
    super("The demo catalogue is temporarily unavailable.");
    this.name = "CatalogueUnavailableError";
  }
}

export class ListingNotFoundError extends Error {
  constructor() {
    super("Listing not found.");
    this.name = "ListingNotFoundError";
  }
}

/** Accept the same bounded query as the API; never silently choose a repeated value. */
export function parseSearchParams(params: SearchParams): ListingQuery | null {
  const parsed = listingQuerySchema.safeParse({ q: params.q, category: params.category });
  return parsed.success ? parsed.data : null;
}

export function buildApiUrl(baseUrl: string, resource: "listings" | "categories", query: ListingQuery = {}): URL {
  const base = new URL(baseUrl);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new CatalogueUnavailableError();
  }
  base.pathname = `${base.pathname.replace(/\/$/, "")}/`;
  const url = new URL(`v1/${resource}`, base);
  if (resource === "listings") {
    const parsed = listingQuerySchema.parse(query);
    if (parsed.q) url.searchParams.set("q", parsed.q);
    if (parsed.category) url.searchParams.set("category", parsed.category);
  }
  return url;
}

async function requestJson(baseUrl: string, resource: "listings" | "categories", query: ListingQuery, fetcher: ApiFetch): Promise<unknown> {
  try {
    const response = await fetcher(buildApiUrl(baseUrl, resource, query), {
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
      // Do not follow a redirect away from the configured API.
      redirect: "error",
    });
    if (!response.ok) throw new CatalogueUnavailableError();
    return await response.json();
  } catch {
    // Never expose upstream addresses, response bodies, or validation details to visitors.
    throw new CatalogueUnavailableError();
  }
}

export async function fetchListings(baseUrl: string, query: ListingQuery = {}, fetcher: ApiFetch = fetch): Promise<ListingsResponse> {
  const data = listingsResponseSchema.safeParse(await requestJson(baseUrl, "listings", query, fetcher));
  if (!data.success) throw new CatalogueUnavailableError();
  return data.data;
}

export async function fetchCategories(baseUrl: string, fetcher: ApiFetch = fetch): Promise<CategoriesResponse> {
  const data = categoriesResponseSchema.safeParse(await requestJson(baseUrl, "categories", {}, fetcher));
  if (!data.success) throw new CatalogueUnavailableError();
  return data.data;
}

/** Fetch one listing. Throws ListingNotFoundError for unknown/malformed ids, CatalogueUnavailableError for outages. */
export async function fetchListing(baseUrl: string, id: string, fetcher: ApiFetch = fetch): Promise<Listing> {
  const parsedId = listingSchema.shape.id.safeParse(id);
  if (!parsedId.success) throw new ListingNotFoundError();
  let response: Response;
  try {
    const url = buildApiUrl(baseUrl, "categories");
    url.pathname = `${url.pathname.replace(/categories$/, "")}listings/${parsedId.data}`;
    response = await fetcher(url, {
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
      redirect: "error",
    });
    if (response.status === 404) throw new ListingNotFoundError();
    if (!response.ok) throw new CatalogueUnavailableError();
    const data = listingSchema.safeParse(await response.json());
    if (!data.success) throw new CatalogueUnavailableError();
    return data.data;
  } catch (error) {
    if (error instanceof ListingNotFoundError) throw error;
    throw new CatalogueUnavailableError();
  }
}
