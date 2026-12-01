import { catalogueQuerySchema, catalogueResponseSchema, type CatalogueQuery, type CatalogueResponse } from "@demo/contracts";
import { API_TIMEOUT_MS, buildApiUrl, CatalogueUnavailableError, type ApiFetch } from "./catalogue";

/** Private request path: deliberately bypasses both React's shared cache and Next's Data Cache. */
export async function fetchCataloguePage(baseUrl: string, query: CatalogueQuery, sessionCookie?: string, fetcher: ApiFetch = fetch): Promise<CatalogueResponse> {
  try {
    const parsed = catalogueQuerySchema.parse(query);
    const url = buildApiUrl(baseUrl, "categories");
    url.pathname = url.pathname.replace(/categories$/, "catalogue");
    Object.entries(parsed).forEach(([key, value]) => { if (value !== undefined && value !== "") url.searchParams.set(key, String(value)); });
    const headers = new Headers({ Accept: "application/json" });
    // This value is only passed by the server page; it must never enter client props.
    if (sessionCookie) headers.set("Cookie", `demo_session=${encodeURIComponent(sessionCookie)}`);
    const response = await fetcher(url, { headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    if (!response.ok) throw new CatalogueUnavailableError();
    return catalogueResponseSchema.parse(await response.json());
  } catch { throw new CatalogueUnavailableError(); }
}
