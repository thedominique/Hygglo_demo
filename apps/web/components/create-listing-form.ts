import { cityCentres, distanceKm } from "../lib/catalogue-search";
import { validCoordinates } from "../lib/currency-location";

type Coordinates = { latitude: number; longitude: number };

/** Beyond this distance from every known city centre we make no suggestion; the owner types a city. */
export const MAX_CITY_SUGGESTION_KM = 120;
export const MAX_AVAILABILITY_DAYS = 365;

/** Approximate nearest known demo city centre, or null when coordinates are invalid or too far away. Never exact. */
export function suggestCity(coords: Coordinates | null | undefined, maxKm = MAX_CITY_SUGGESTION_KM): string | null {
  if (!coords || !validCoordinates(coords)) return null;
  let best: { city: string; km: number } | null = null;
  for (const [city, centre] of Object.entries(cityCentres)) {
    const km = distanceKm(coords, centre);
    if (!best || km < best.km) best = { city, km };
  }
  return best && best.km <= maxKm ? best.city : null;
}

export type CityState = { value: string; edited: boolean; appliedKey: string | null };
export const initialCityState: CityState = { value: "", edited: false, appliedKey: null };
const coordsKey = (coords: Coordinates) => `${coords.latitude},${coords.longitude}`;

/** The owner typing always wins; from then on location only offers a suggestion. */
export function editCity(state: CityState, value: string): CityState {
  return { ...state, value, edited: true };
}
/** Applies a location-derived city only to an untouched field, and only once per distinct coordinates. */
export function applyLocationCity(state: CityState, coords: Coordinates | null | undefined): CityState {
  const suggestion = suggestCity(coords);
  if (!coords || !suggestion) return state;
  const key = coordsKey(coords);
  if (state.appliedKey === key) return state;
  if (state.edited) return { ...state, appliedKey: key };
  return { value: suggestion, edited: false, appliedKey: key };
}
/** Explicit "use suggestion" click. */
export function acceptSuggestedCity(state: CityState, city: string): CityState {
  return { ...state, value: city, edited: true };
}

export type AvailabilityMode = "all" | "range";
export type AvailabilityInput = { mode: AvailabilityMode; from: string; until: string };
export type AvailabilityResult =
  | { ok: true; payload: { availableFrom: string; availableUntil: string } | Record<string, never>; summary: string }
  | { ok: false; error: string };

function parseIso(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}
export function addDays(iso: string, days: number): string {
  const date = parseIso(iso)!;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
export function validateAvailability(input: AvailabilityInput, today: string): AvailabilityResult {
  if (input.mode === "all") return { ok: true, payload: {}, summary: "All dates" };
  const max = addDays(today, MAX_AVAILABILITY_DAYS);
  if (!input.from || !input.until) return { ok: false, error: "Choose both an available-from and an available-until date, or select All dates." };
  if (!parseIso(input.from) || !parseIso(input.until)) return { ok: false, error: "Enter valid dates." };
  if (input.from < today || input.until < today) return { ok: false, error: "Availability dates cannot be in the past." };
  if (input.until < input.from) return { ok: false, error: "Available until must be on or after available from." };
  if (input.from > max || input.until > max) return { ok: false, error: `Availability can be set up to ${MAX_AVAILABILITY_DAYS} days ahead (${max}).` };
  return { ok: true, payload: { availableFrom: input.from, availableUntil: input.until }, summary: `${input.from} to ${input.until} (both days included)` };
}

export function cityError(city: string): string | null {
  const value = city.trim();
  return !value ? "Enter a pickup city." : value.length > 100 ? "Pickup city must be 100 characters or fewer." : null;
}

export type PublishInput = { title: string; photoDataUrls: string[]; description: string; category: string; city: string; dailyPriceSek: number; requestId: string; suggestionReceipt?: string; availableFrom?: string; availableUntil?: string };
export function buildPublishInput(
  fields: { title: string; photos: string[]; description: string; category: string; city: string; price: string; availability: AvailabilityInput },
  today: string, requestId: string,
): PublishInput | { error: string } {
  const cityProblem = cityError(fields.city);
  if (cityProblem) return { error: cityProblem };
  const availability = validateAvailability(fields.availability, today);
  if (!availability.ok) return { error: availability.error };
  return { title: fields.title, photoDataUrls: fields.photos, description: fields.description, category: fields.category, city: fields.city.trim(), dailyPriceSek: Number(fields.price), requestId, ...availability.payload };
}

/** One-shot sessionStorage key holding the id of a listing this tab just published; the detail page reads then removes it. */
export const PUBLISHED_MARKER = "demo:published-listing";
