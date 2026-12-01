import type { Listing } from "@demo/contracts";
// The web mapping is pure (type-only imports) and is the single source of truth for which
// photo belongs to which listing. Reusing it keeps native and web from drifting apart.
import { galleryIndex, listingImages, swipeDirection, type ListingImage } from "../../../web/lib/listing-images";
import { API_BASE_URL } from "./config";

/** The public website; seeded demo photos are static assets served from it. */
export const WEB_BASE_URL = "https://dominique-hygglo-demo.fly.dev";

export type NativeListingImage = ListingImage & { uri: string };
export type NativeListingImages = { images: NativeListingImage[]; illustrative: boolean };
export type PhotoListing = Pick<Listing, "id" | "title" | "category" | "hasPhoto"> & { photoCount?: number };

/**
 * Turns a web-relative image path into an absolute native URL.
 * Uploaded photos go through the web proxy (/api/market/...) on the website; natively the API
 * serves the same path under /v1. Seeded photos are website static assets. Anything else is
 * rejected, so the app never loads an unexpected origin.
 */
export function absoluteImageUrl(src: string, apiBase = API_BASE_URL, webBase = WEB_BASE_URL): string | null {
  if (src.startsWith("/api/market/")) return `${apiBase}/v1/${src.slice("/api/market/".length)}`;
  if (src.startsWith("/demo-images/")) return `${webBase}${src}`;
  return null;
}

/** Gallery images in web order: uploaded listings only their real photos, seeds their mapped demo photo(s), else none. */
export function nativeListingImages(listing: PhotoListing, apiBase = API_BASE_URL, webBase = WEB_BASE_URL): NativeListingImages {
  const { images, illustrative } = listingImages(listing);
  const mapped: NativeListingImage[] = [];
  for (const image of images) {
    const uri = absoluteImageUrl(image.src, apiBase, webBase);
    if (uri) mapped.push({ ...image, uri });
  }
  return { images: mapped, illustrative: illustrative && mapped.length > 0 };
}

/** Absolute photo URLs in display order; the first is the cover. Empty means show the neutral placeholder. */
export function listingPhotoUrls(listing: PhotoListing, apiBase = API_BASE_URL, webBase = WEB_BASE_URL): string[] {
  return nativeListingImages(listing, apiBase, webBase).images.map((image) => image.uri);
}

/** Cover photo or null. */
export function listingCoverUrl(listing: PhotoListing, apiBase = API_BASE_URL, webBase = WEB_BASE_URL): string | null {
  return listingPhotoUrls(listing, apiBase, webBase)[0] ?? null;
}

/*
 * Photo load state, keyed by URI. React Native (Fabric, ImageResponseObserverCoordinator::addObserver)
 * emits onLoad synchronously while mounting when the image is already cached, i.e. before the component's
 * passive effects run, so the state must never be "reset" from an effect after mount.
 */
export type PhotoSettled = { uri: string; status: "ready" | "error" } | null;
/** What a photo frame shows: no image is an error panel; an image is loading until its own URI settles. */
export function photoStatus(settled: PhotoSettled, uri: string | null): "loading" | "ready" | "error" {
  if (!uri) return "error";
  return settled && settled.uri === uri ? settled.status : "loading";
}
/**
 * Records a load result for the URI it belongs to, but only while that URI is still the one on screen.
 * A late callback from a replaced URI is ignored, so it can neither settle nor un-settle the current one.
 */
export function settlePhoto(current: PhotoSettled, uri: string, status: "ready" | "error", currentUri: string | null): PhotoSettled {
  if (uri !== currentUri) return current;
  if (current && current.uri === uri && current.status === status) return current;
  return { uri, status };
}

export { galleryIndex, swipeDirection };
