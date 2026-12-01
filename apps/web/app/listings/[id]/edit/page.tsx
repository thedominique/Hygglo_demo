import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ListingEdit } from "../../../../components/listing-edit";
import { getCategories } from "../../../../lib/api";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Edit your listing", robots: { index: false, follow: false } };
export default async function EditListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) notFound();
  const { items } = await getCategories();
  // Private listing values are fetched fresh by the authenticated owner-only API,
  // never embedded in this public server-rendered shell.
  return <main id="main-content" className="wrap"><ListingEdit id={id.toLowerCase()} categories={items} /></main>;
}
