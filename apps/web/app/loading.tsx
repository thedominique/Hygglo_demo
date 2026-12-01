"use client";

import { usePathname } from "next/navigation";
import { CatalogueSkeleton } from "../components/catalogue-skeleton";
import { ListingDetailSkeleton } from "../components/listing-detail-skeleton";

export default function Loading() {
  // Unprefetched detail navigation can use this root boundary before the route's own one.
  const pathname = usePathname();
  if (pathname?.startsWith("/listings/")) return <ListingDetailSkeleton />;
  return <main id="main-content" aria-busy="true"><section className="catalogue wrap" aria-labelledby="catalogue-heading">
    <div className="section-heading"><h1 id="catalogue-heading">Catalogue</h1><p>Find something to borrow, in a city near you.</p></div>
    <p className="sr-only" role="status">Loading the catalogue…</p>
    <CatalogueSkeleton controls />
  </section></main>;
}
