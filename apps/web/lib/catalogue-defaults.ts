import { dateRangeError, type CatalogueFilters } from "./catalogue-search";

export const cityHistoryKey = (identity: string) => `demo.catalogue.city.v1:${identity}`;
export const searchChoicesKey = (identity: string) => `demo.catalogue.choices.v1:${identity}`;
export type SearchChoices = { city: string; startDate: string; endDate: string };
export type StorageReader = Pick<Storage, "getItem">;

export function readSavedCity(storage: StorageReader, identity: string): string | null {
  try {
    const value = storage.getItem(cityHistoryKey(identity));
    return value !== null && value.length <= 100 && !/[\u0000-\u001f\u007f]/u.test(value) ? value : null;
  } catch { return null; }
}
export function readSearchChoices(storage: StorageReader, identity: string, today: string): SearchChoices | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(searchChoicesKey(identity)) ?? "null");
    if (!value || typeof value !== "object") return null;
    const choice = value as SearchChoices;
    if (typeof choice.city !== "string" || choice.city.length > 100 || typeof choice.startDate !== "string" || typeof choice.endDate !== "string") return null;
    // An expired range is no longer a current choice; an intentional empty range remains empty.
    return { city: choice.city, ...(dateRangeError(choice.startDate, choice.endDate, today) ? { startDate: "", endDate: "" } : { startDate: choice.startDate, endDate: choice.endDate }) };
  } catch { return null; }
}
export function validDefaultCity(value: string | null, cities: readonly string[], ownCity?: string): string | null {
  if (value === "") return ""; // Explicit All cities is a choice, not missing history.
  return value && (cities.includes(value) || value === ownCity) ? value : null;
}
export function resolveSearchDefaults(initial: CatalogueFilters, explicit: { city: boolean; dates: boolean }, today: string, cities: readonly string[], choices: SearchChoices | null, savedCity: string | null, ownCity?: string): CatalogueFilters {
  return {
    ...initial,
    city: explicit.city ? initial.city : validDefaultCity(choices?.city ?? savedCity, cities, ownCity) ?? ownCity ?? "",
    ...(explicit.dates ? {} : { startDate: "", endDate: "" }),
  };
}
