import { listingSchema } from "@demo/contracts";

export type Screen = { kind: "catalogue" } | { kind: "detail"; id: string };
export const catalogueScreen: Screen = { kind: "catalogue" };
export function openListing(id: string): Screen {
  return { kind: "detail", id: listingSchema.shape.id.parse(id) };
}
export function backFrom(screen: Screen): Screen {
  return screen.kind === "detail" ? catalogueScreen : screen;
}
// Never accept a URL from listing data or permit arbitrary external origins.
export function listingWebsiteUrl(id: string): string {
  return `https://dominique-hygglo-demo.fly.dev/listings/${listingSchema.shape.id.parse(id)}`;
}
