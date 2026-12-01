import type { DemandGroup } from "@demo/contracts";

// Fixed interpretable dictionaries. Text is transient input, never a persisted or returned field.
export const demandIntents = [
  { id: "car-jack", label: "Car jack / domkraft", category: "tools", pattern: /\bcar[ -]?jack\b|domkraft/iu },
  { id: "tyres", label: "Tyres / bildäck", category: "tools", pattern: /\b(?:tyres?|tires?)\b|bildäck|vinterdäck|sommardäck/iu },
  { id: "drill", label: "Drill / borrmaskin", category: "tools", pattern: /\bdrill\b|borrmaskin|skruvdragare/iu },
  { id: "ladder", label: "Ladder / stege", category: "tools", pattern: /\bladder\b|\bstege\b/iu },
  { id: "pressure-washer", label: "Pressure washer / högtryckstvätt", category: "tools", pattern: /pressure washer|högtryckstvätt/iu },
  { id: "tent", label: "Tent / tält", category: "outdoors", pattern: /\btents?\b|tält/iu },
  { id: "sleeping-bag", label: "Sleeping bag / sovsäck", category: "outdoors", pattern: /sleeping bag|sovsäck/iu },
  { id: "backpack", label: "Backpack / ryggsäck", category: "outdoors", pattern: /backpack|ryggsäck/iu },
  { id: "skis", label: "Skis / skidor", category: "sports", pattern: /\bskis?\b|skidor|skidpaket/iu },
  { id: "bicycle", label: "Bicycle / cykel", category: "sports", pattern: /bicycle|\bbike\b|cykel/iu },
  { id: "kayak", label: "Kayak / kajak", category: "sports", pattern: /kayak|kajak/iu },
  { id: "speaker", label: "Speaker / högtalare", category: "audio", pattern: /speakers?|högtalare|pa-system/iu },
  { id: "microphone", label: "Microphone / mikrofon", category: "audio", pattern: /microphone|mikrofon|karaoke/iu },
  { id: "projector", label: "Projector / projektor", category: "home", pattern: /projector|projektor/iu },
  { id: "table", label: "Table / bord", category: "home", pattern: /\btables?\b|\bbord\b/iu },
  { id: "chair", label: "Chair / stol", category: "home", pattern: /\bchairs?\b|\bstolar?\b/iu },
  { id: "barbecue", label: "Barbecue / grill", category: "garden", pattern: /barbecue|\bbbq\b|grill/iu },
  { id: "lawn-mower", label: "Lawn mower / gräsklippare", category: "garden", pattern: /lawn ?mower|gräsklippare/iu },
  { id: "camera", label: "Camera / kamera", category: "electronics", pattern: /\bcamera\b|kamera/iu },
] as const;
export function recognizeDemand(text: string) { return demandIntents.filter((intent) => intent.pattern.test(text)); }
export type DemandEvidence = { actor: string; intentId: string; city: string; source: "search" | "wanted"; seen: string };
export function aggregateDemand(evidence: DemandEvidence[], now = Date.now()): DemandGroup[] {
  const groups = new Map<string, { intentId: string; city: string; actors: Map<string, number>; searches: Set<string>; wanted: Set<string>; latest: number }>();
  for (const row of evidence) {
    const at = Date.parse(row.seen); if (!Number.isFinite(at) || at < now - 30 * 86400000 || at > now) continue;
    const key = `${row.intentId}:${row.city}`;
    const group = groups.get(key) ?? { intentId: row.intentId, city: row.city, actors: new Map(), searches: new Set(), wanted: new Set(), latest: at };
    group.actors.set(row.actor, Math.max(at, group.actors.get(row.actor) ?? 0));
    (row.source === "search" ? group.searches : group.wanted).add(row.actor);
    group.latest = Math.max(group.latest, at); groups.set(key, group);
  }
  return [...groups.values()].flatMap(group => {
    const intent = demandIntents.find(i => i.id === group.intentId); if (!intent) return [];
    const count = group.actors.size;
    return [{ intentId: intent.id, label: intent.label, category: intent.category, city: group.city as DemandGroup["city"],
      distinctAccounts: count, searchAccounts: group.searches.size, wantedAccounts: group.wanted.size,
      lastSeenAt: new Date(group.latest).toISOString(), score: count + [...group.actors.values()].reduce((sum, at) => sum + 2 ** (-(now - at) / (7 * 86400000)), 0) / (100 * count),
      promotable: count >= 3, explanation: count >= 3 ? "At least 3 distinct demo accounts expressed this need in the last 30 days." : "Below the minimum of 3 distinct demo accounts in 30 days; not a listing suggestion." }];
  }).sort((a, b) => b.score - a.score || b.lastSeenAt.localeCompare(a.lastSeenAt) || a.intentId.localeCompare(b.intentId) || a.city.localeCompare(b.city));
}
