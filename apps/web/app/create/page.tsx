import type { Metadata } from "next";
import { CreateListing } from "../../components/create-listing";
import { LocalDemandSuggestions } from "../../components/local-demand-panel";
import { getCategories } from "../../lib/api";

// Categories are fetched at request time, never from an API during image builds.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Create a demo listing" };
export default async function CreateListingPage() {
  const { items } = await getCategories();
  return <main className="wrap"><CreateListing categories={items} /><LocalDemandSuggestions /></main>;
}
