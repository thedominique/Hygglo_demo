import { cookies } from "next/headers";
import { Suspense } from "react";
import Loading from "./loading";
import { getCategories, getCataloguePage } from "../lib/api";
import { cataloguePageParams } from "../lib/catalogue-pager";
import { catalogueQuerySchema } from "@demo/contracts";
import type { SearchParams } from "../lib/catalogue";
import { emptyFilters, parseCatalogueFilters } from "../lib/catalogue-search";
import { stockholmToday } from "../lib/catalogue-personalization";
import { CatalogueSearch } from "../components/catalogue-search";
import { RemovalNotice } from "../components/account-removal-controls";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function Home({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  return <Suspense key={JSON.stringify(params)} fallback={<Loading />}><Catalogue params={params} /></Suspense>;
}

async function Catalogue({ params }: { params: SearchParams }) {
  const sessionCookie = (await cookies()).get("demo_session")?.value;
  const sessionHint = Boolean(sessionCookie);
  const today = stockholmToday();
  const filters = parseCatalogueFilters(params, today);
  const query = catalogueQuerySchema.parse(Object.fromEntries(cataloguePageParams(filters ?? emptyFilters)));
  // Only the first 12 filtered cards cross the SSR boundary. The cookie stays server-only.
  const [categoriesResult, listingsResult] = await Promise.allSettled([getCategories(), filters ? getCataloguePage(query, sessionCookie) : Promise.resolve(null)]);
  const categories = categoriesResult.status === "fulfilled" ? categoriesResult.value.items : [];
  const initialPage = listingsResult.status === "fulfilled" ? listingsResult.value : null;
  return <main id="main-content"><section className="catalogue wrap" id="catalogue" aria-labelledby="catalogue-heading">
    <div className="section-heading"><h1 id="catalogue-heading">Catalogue</h1><p>Find something to borrow, in a city near you.</p></div>
    <RemovalNotice />
    <CatalogueSearch key={JSON.stringify(params)} initialPage={initialPage} categories={categories} initialFilters={filters ?? emptyFilters} invalidFilters={filters === null} categoriesUnavailable={categoriesResult.status === "rejected"} listingsUnavailable={listingsResult.status === "rejected"} today={today} sessionHint={sessionHint} explicitCity={params.city !== undefined} explicitDates={params.startDate !== undefined || params.endDate !== undefined} />
  </section></main>;
}
