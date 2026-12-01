import type { Category, Listing } from "@demo/contracts";

export type ListingFilter = { q?: string | undefined; category?: string | undefined };

export interface Repository {
  listCategories(): Promise<Category[]>;
  searchListings(filter: ListingFilter): Promise<{ items: Listing[]; total: number }>;
  /** Resolves null when no listing has this id. */
  getListing(id: string): Promise<Listing | null>;
  /** Resolves when the database is usable, rejects otherwise. */
  ping(): Promise<void>;
}
