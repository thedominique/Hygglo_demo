import { RentalRequestForm, type RentalRequestDefaults } from "../../../components/rental-request-form";
export const metadata = { title: "Post a rental request | Dominique Demo" };
export default async function NewRequestPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams; const defaults: RentalRequestDefaults = {}; const preserved = new URLSearchParams();
  for (const key of ["title", "city", "category", "startDate", "endDate"] as const) {
    const value = query[key];
    if (typeof value === "string") { defaults[key] = value.slice(0, 160); preserved.set(key, defaults[key]!); }
  }
  // Client-reported search interface from the catalogue prompt; anything else is dropped, not guessed.
  if (query.searchSource === "traditional" || query.searchSource === "ai-search") { defaults.searchSource = query.searchSource; preserved.set("searchSource", query.searchSource); }
  return <RentalRequestForm defaults={defaults} returnTo={`/requests/new${preserved.size ? `?${preserved}` : ""}`}/>;
}
