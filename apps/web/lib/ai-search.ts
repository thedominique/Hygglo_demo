import { searchAssistResponseSchema, type SearchAssistFilters, type SearchAssistResponse } from "@demo/contracts";
import { dateRangeError } from "./catalogue-search";
import { marketRequest } from "./market-client";

export type AssistFilters = SearchAssistFilters;
export type AssistResponse = SearchAssistResponse;
export type AssistMissing = AssistResponse["missing"][number];

export const MAX_MESSAGE = 800;
export const ASSIST_TIMEOUT_MS = 10_000;
export const demoNotice = "Demo interpretation — no AI service connected";
export const fallbackNotice = "Demo interpretation — rule-based, not AI";

export function parseAssistResponse(value: unknown): AssistResponse | null {
  const parsed = searchAssistResponseSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Server fields are untrusted. Unusable values are never silently dropped (that would broaden the search): they are reported as issues and block applying until the user rephrases. */
export function sanitizeAssistFilters(filters: AssistFilters, known: { categories: string[]; cities: string[]; today: string }): { filters: AssistFilters; issues: string[] } {
  const issues: string[] = [];
  let { category, city, startDate, endDate } = filters;
  const q = filters.q.trim();
  if (category && !known.categories.includes(category)) { issues.push(`Category “${category}” is not in this catalogue, so it cannot be applied.`); category = ""; }
  const matchedCity = city ? known.cities.find((item) => item.toLowerCase() === city.toLowerCase()) : "";
  if (city && !matchedCity) { issues.push(`No demo items are listed in “${city}”, so the location cannot be applied.`); city = ""; } else city = matchedCity ?? "";
  const error = dateRangeError(startDate, endDate, known.today);
  if (error) { issues.push(`Those dates cannot be applied: ${error}`); startDate = ""; endDate = ""; }
  return { filters: { q, category, city, startDate, endDate }, issues };
}

export function hasAnyFilter(filters: AssistFilters): boolean {
  return Boolean(filters.q || filters.category || filters.city || filters.startDate);
}

export function filterChips(filters: AssistFilters, categoryName: (slug: string) => string): { key: keyof AssistFilters; label: string }[] {
  const chips: { key: keyof AssistFilters; label: string }[] = [];
  if (filters.q) chips.push({ key: "q", label: `Item: ${filters.q}` });
  if (filters.category) chips.push({ key: "category", label: `Category: ${categoryName(filters.category)}` });
  if (filters.city) chips.push({ key: "city", label: `Near: ${filters.city}` });
  if (filters.startDate) chips.push({ key: "startDate", label: filters.endDate && filters.endDate !== filters.startDate ? `${filters.startDate} – ${filters.endDate}` : filters.startDate });
  return chips;
}

export async function askAssistant(message: string, context: AssistFilters, signal: AbortSignal): Promise<AssistResponse> {
  const body = { message: message.slice(0, MAX_MESSAGE), context };
  const payload = await marketRequest<unknown>("/search/assist", { method: "POST", body: JSON.stringify(body), signal });
  const parsed = parseAssistResponse(payload);
  if (!parsed) throw new Error("invalid_assist_response");
  return parsed;
}

export async function fetchAiConfig(signal: AbortSignal): Promise<boolean> {
  const payload = await marketRequest<{ aiAvailable?: unknown }>("/search/config", { signal });
  return payload.aiAvailable === true;
}
