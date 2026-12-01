import type { Category, Listing } from "@demo/contracts";

/** Deterministic thousands grouping ("1,250"), matching the web demo and independent of device Intl data. */
export function groupThousands(value: number): string {
  return Math.trunc(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function formatDailyPrice(dailyPriceSek: number): string {
  return `${groupThousands(dailyPriceSek)} SEK / day`;
}

/** Screen readers would read "SEK" letter by letter; spell the currency out. */
export function dailyPriceAccessibilityLabel(dailyPriceSek: number): string {
  const unit = dailyPriceSek === 1 ? "Swedish krona" : "Swedish kronor";
  return `${groupThousands(dailyPriceSek)} ${unit} per day`;
}

export function categoryName(slug: string, categories: readonly Category[]): string {
  return categories.find((c) => c.slug === slug)?.name ?? slug;
}

export function listingAccessibilityLabel(listing: Listing, categories: readonly Category[]): string {
  return [
    listing.title,
    `Category: ${categoryName(listing.category, categories)}`,
    `Location: ${listing.city}`,
    `Price: ${dailyPriceAccessibilityLabel(listing.dailyPriceSek)}`,
    "Fictional demo item",
  ].join(". ");
}

export function resultsSummary(total: number, filtered: boolean): string {
  const noun = total === 1 ? "fictional item" : "fictional items";
  return `${groupThousands(total)} ${noun}${filtered ? " matching your filters" : " to spark an idea"}`;
}
