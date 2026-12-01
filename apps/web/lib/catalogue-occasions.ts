import type { Listing } from "@demo/contracts";

/** Event/occasion catalogue filters. Pure: matching uses only public category, title and description. */
export const OCCASIONS = [
  { id: "ski-trip", label: "Ski trip" },
  { id: "hiking-trip", label: "Hiking trip" },
  { id: "garden-barbecue", label: "Garden barbecue" },
  { id: "birthday-party", label: "Birthday party" },
  { id: "party", label: "Party" },
] as const;
export type OccasionId = typeof OCCASIONS[number]["id"];

type Rule = { categories: readonly string[]; pattern: RegExp };
// Swedish compounds put the item noun last ("Fällbord"), so most terms match as a suffix,
// but each term must start a word or compound part we list, and every rule is category-gated.
const start = "(?<![\\p{L}])";
const rule = (categories: string[], source: string): Rule => ({ categories, pattern: new RegExp(source, "iu") });
const OUTDOOR = ["outdoors", "outdoor"];
const EVENT = ["home"];
const TABLES = rule([...EVENT, ...OUTDOOR, "garden"], "bord|bänk|stol|\\btables?\\b|\\bchairs?\\b|\\bbench");
const PARTY_TENT = rule(EVENT, `${start}(party|fest)tält|party ?tent|paviljong|pavilion|marquee`);
const SPEAKERS = rule(["audio"], "högtalare|speaker|pa-system|\\bpa system");
const PARTY_SOUND = rule(["audio"], "mixer|mixing|mikrofon|microphone|karaoke|\\bdj\\b");
const PARTY_HOME = rule(EVENT, `glas|ljusslinga|party.?ljus|fest|bubbel|${start}projektor|\\bprojector|ballong|disco`);
const BIRTHDAY: Rule[] = [TABLES, PARTY_TENT, SPEAKERS, PARTY_SOUND, PARTY_HOME];

const RULES: Record<OccasionId, Rule[]> = {
  "ski-trip": [rule(["sports", "outdoors", "outdoor"], `${start}skid|${start}skis?\\b|pjäx|snöskor|snowshoe|snowboard|ski boots?`)],
  "hiking-trip": [rule(OUTDOOR, `tält|\\btents?\\b|sovsäck|sleeping bag|ryggsäck|backpack|campingkök|camping stove|vandring|\\bhiking|trekking`)],
  "garden-barbecue": [rule([...EVENT, ...OUTDOOR, "garden"], "grill|\\bbbq|barbecue|gasol"), TABLES, PARTY_TENT, SPEAKERS, rule(EVENT, "ljusslinga|string lights")],
  "birthday-party": BIRTHDAY,
  party: [...BIRTHDAY, rule(["audio"], "förstärkare|amplifier")],
};

export function isOccasionId(value: unknown): value is OccasionId {
  return typeof value === "string" && OCCASIONS.some((occasion) => occasion.id === value);
}
export function occasionLabel(id: OccasionId): string {
  return OCCASIONS.find((occasion) => occasion.id === id)!.label;
}
export function listingMatchesOccasion(listing: Pick<Listing, "category" | "title" | "description">, id: OccasionId): boolean {
  const text = `${listing.title} ${listing.description}`;
  return RULES[id].some((r) => r.categories.includes(listing.category) && r.pattern.test(text));
}
/** Empty occasion means no filter. An unknown id matches nothing rather than everything. */
export function filterByOccasion<T extends Pick<Listing, "category" | "title" | "description">>(items: T[], occasion: string | undefined): T[] {
  if (!occasion) return items;
  if (!isOccasionId(occasion)) return [];
  return items.filter((item) => listingMatchesOccasion(item, occasion));
}
