import type { Listing } from "@demo/contracts";

export type RelatedItem = { listing: Listing; reason: "same-owner" | "same-category" };

/** Up to `max` other listings: same owner first, then same category. Never the current item. */
export function relatedListings(current: Listing, all: readonly Listing[], max = 4): RelatedItem[] {
  const others = all.filter((item) => item.id !== current.id);
  const sameOwner = current.owner ? others.filter((item) => item.owner?.id === current.owner!.id) : [];
  const taken = new Set(sameOwner.map((item) => item.id));
  const sameCategory = others.filter((item) => item.category === current.category && !taken.has(item.id));
  return [
    ...sameOwner.map((listing) => ({ listing, reason: "same-owner" as const })),
    ...sameCategory.map((listing) => ({ listing, reason: "same-category" as const })),
  ].slice(0, max);
}

export function relatedHeading(items: readonly RelatedItem[], ownerName?: string): string {
  if (items.length > 0 && items.every((item) => item.reason === "same-owner")) return ownerName ? `More from ${ownerName}` : "More from this owner";
  return items.some((item) => item.reason === "same-owner") ? "More from this owner and similar items" : "Related items";
}
