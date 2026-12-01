import type { Listing } from "@demo/contracts";

export type RecommendationFilters = { q: string; category: string; city: string; startDate: string; endDate: string };
export type Recommendation = { item: Listing; reasons: string[]; approximateDistanceKm?: number };
export type RecommendationCoordinates = { latitude: number; longitude: number };
const centres: Record<string, RecommendationCoordinates> = {
  stockholm: { latitude: 59.3293, longitude: 18.0686 }, göteborg: { latitude: 57.7089, longitude: 11.9746 },
  karlstad: { latitude: 59.3793, longitude: 13.5036 }, malmö: { latitude: 55.605, longitude: 13.0038 },
  uppsala: { latitude: 59.8586, longitude: 17.6389 }, östersund: { latitude: 63.1792, longitude: 14.6357 },
};
const related: Record<string, string[]> = {
  outdoors: ["bikes", "sports"], bikes: ["outdoors", "sports"], sports: ["outdoors", "bikes"],
  tools: ["home", "garden"], garden: ["tools", "home"], home: ["tools", "garden", "audio"],
  cameras: ["audio"], audio: ["cameras", "home"],
  outdoor: ["transport"], transport: ["outdoor"], party: ["home", "electronics"], electronics: ["party"],
};
const aliases: Record<string, string> = { bikes: "bike", bicycle: "bike", bicycles: "bike", cykel: "bike", cyklar: "bike", cameras: "camera", kamera: "camera", tents: "tent", tält: "tent", drills: "drill", borrmaskin: "drill", tools: "tool", outdoors: "outdoor", sports: "sport" };
const stop = new Set(["a", "an", "the", "in", "for", "looking", "to", "rent", "need", "want", "and", "of", "i", "en", "ett", "hyra"]);
const words = (text: string) => (text.toLocaleLowerCase("sv").match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 1 && !stop.has(word)).map((word) => aliases[word] ?? word);
const norm = (text: string) => text.trim().toLocaleLowerCase("sv");
function distance(a: RecommendationCoordinates, b: RecommendationCoordinates) {
  const rad = Math.PI / 180;
  const x = Math.sin((b.latitude - a.latitude) * rad / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin((b.longitude - a.longitude) * rad / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
/** Suggestions, never exact search matches. No listing availability is inferred here. */
export function rentalRecommendations(items: Listing[], filters: RecommendationFilters, coords?: RecommendationCoordinates, limit = 4): Recommendation[] {
  const tokens = [...new Set(words(filters.q))];
  const origin = coords && Number.isFinite(coords.latitude) && Number.isFinite(coords.longitude) && Math.abs(coords.latitude) <= 90 && Math.abs(coords.longitude) <= 180 ? coords : centres[norm(filters.city)];
  return items.map((item) => {
    const itemWords = new Set(words(`${item.title} ${item.description} ${item.category}`));
    const overlap = tokens.filter((word) => itemWords.has(word)).length;
    const exactCategory = !!filters.category && norm(item.category) === norm(filters.category);
    const similarCategory = !!filters.category && (related[norm(filters.category)] ?? []).includes(norm(item.category));
    // A city alone is not enough to call an arbitrary product a related suggestion.
    if (!overlap && !exactCategory && !similarCategory) return null;
    const reasons: string[] = [];
    const outsideCity = !!filters.city && norm(item.city) !== norm(filters.city);
    const centre = centres[norm(item.city)];
    const km = origin && centre ? Math.round(distance(origin, centre)) : undefined;
    if (outsideCity) reasons.push(`Outside your city filter: ${item.city}${km !== undefined ? ` (about ${km} km from ${coords ? "your approximate location" : filters.city}, using city centres)` : ""}.`);
    if (filters.category && !exactCategory) reasons.push(similarCategory ? `Related category: ${item.category}, rather than ${filters.category}.` : `Outside your category filter: ${item.category}; suggested because of matching words.`);
    if (filters.q.trim() && !`${item.title} ${item.description} ${item.city}`.toLocaleLowerCase("sv").includes(norm(filters.q))) reasons.push("Broader text match: shares a search word or category, not your exact search phrase.");
    if (filters.startDate || filters.endDate) reasons.push("Availability for your selected dates has not been checked. Open the listing to check.");
    if (!reasons.length) return null;
    const score = overlap * 10 + (exactCategory ? 8 : similarCategory ? 2 : 0) + (!outsideCity ? 4 : 0);
    return { item, reasons, approximateDistanceKm: km, score };
  }).filter((value): value is NonNullable<typeof value> => value !== null)
    .sort((a, b) => b.score - a.score || (a.approximateDistanceKm ?? Infinity) - (b.approximateDistanceKm ?? Infinity) || a.item.id.localeCompare(b.item.id))
    .slice(0, Math.max(0, Math.min(8, limit))).map(({ score: _score, ...item }) => item);
}
export function rentalRequestPrefill(values: { query?: string; city?: string; category?: string; startDate?: string; endDate?: string }) {
  const params = new URLSearchParams();
  if (values.query) params.set("title", `Looking for ${values.query}`.slice(0, 160));
  for (const key of ["city", "category", "startDate", "endDate"] as const) if (values[key]) params.set(key, values[key]!);
  return `/requests/new${params.size ? `?${params}` : ""}`;
}
