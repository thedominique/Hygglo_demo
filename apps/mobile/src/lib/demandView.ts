// Pure helpers for the local demand screen (GET /demand, GET /profile-location). Aggregates only; no accounts or raw searches.
import { demandResponseSchema, profileLocationSchema, type DemandGroup, type DemandResponse, type ProfileLocation } from "@demo/contracts";

export function demandPath(city: string | null, offset = 0): string {
  const q: string[] = [];
  if (city) q.push(`city=${encodeURIComponent(city)}`);
  if (offset > 0) q.push(`offset=${Math.floor(offset)}`);
  return `/demand${q.length ? `?${q.join("&")}` : ""}`;
}
export type Parsed<T> = { ok: true; data: T } | { ok: false; message: string };
export function parseDemand(raw: unknown): Parsed<DemandResponse> {
  const r = demandResponseSchema.safeParse(raw);
  return r.success ? { ok: true, data: r.data } : { ok: false, message: "The server sent demand data in an unexpected format." };
}
export function parseProfileLocation(raw: unknown): Parsed<ProfileLocation> {
  const r = profileLocationSchema.safeParse(raw);
  return r.success ? { ok: true, data: r.data } : { ok: false, message: "The server sent a city in an unexpected format." };
}
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Counts are distinct shared demo accounts, not people; never imply more. */
export function groupSummary(g: DemandGroup): string {
  return `${plural(g.distinctAccounts, "demo account", "demo accounts")} · ${plural(g.searchAccounts, "searched", "searched")} · ${g.wantedAccounts} posted a wanted request`;
}
export function groupStatus(g: DemandGroup): string {
  return g.promotable ? "Meets the 3-account threshold: may be suggested on Create listing" : "Below the 3-account threshold: not suggested";
}
export function lastSeen(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "—" : new Date(t).toISOString().slice(0, 10);
}
const OUTCOME: Record<string, string> = { missing: "no match", matches: "found", date_unavailable: "dates unavailable", filter_mismatch: "excluded by filters", unclassified: "not classified" };
export function diagnosticLines(d: DemandResponse): string[] {
  return d.diagnostics.searches.map(s => `${s.source === "ai-search" ? "AI search box" : "Search bar"} · ${OUTCOME[s.outcome] ?? s.outcome}: ${s.count}`);
}
