import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Category, Listing } from "@demo/contracts";

const read = (f: string) => readFileSync(new URL(`../components/${f}`, import.meta.url), "utf8");

// CSS modules are bundled by Next; identity class names for this Node SSR test.
registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  return nextLoad(url, context);
} });
const { ListingCard } = await import("../components/catalogue-search");
const { CatalogueAlternatives } = await import("../components/rental-request-recommendations");
const { RelatedListings } = await import("../components/related-listings");
const { marketPathAllowed } = await import("../lib/market-proxy");
const { CurrencyProvider } = await import("../components/currency-provider");
const render = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(CurrencyProvider, { children: element }));

const categories: Category[] = [{ slug: "tools", name: "Tools" }];
// Seeded drill: three photos, so the gallery controls render. Description and history must never reach a card.
const listing = {
  id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001", title: "Borrmaskin med slagfunktion", description: "SECRET-DESCRIPTION-TEXT",
  category: "tools", city: "Uppsala", dailyPriceSek: 150, rentalHistory: { completedRentals: 7, trustScore: 92 },
} as unknown as Listing;

function text(html: string) { return html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(); }
function assertMinimal(html: string, label: string) {
  assert.match(html, /<img\b/, `${label}: photo`);
  assert.match(html, /Tools/, `${label}: category`);
  assert.match(html, new RegExp(`<a[^>]+href="/listings/${listing.id}"[^>]*>Borrmaskin med slagfunktion</a>`), `${label}: linked title`);
  assert.match(html, /Uppsala/, `${label}: city`);
  assert.match(html, /150/, `${label}: price`);
  assert.match(html, /\/ day/, `${label}: per day`);
  assert.doesNotMatch(html, /SECRET-DESCRIPTION-TEXT/, `${label}: no description`);
  assert.doesNotMatch(html, /aria-pressed|heart|[Ff]avou?rite|\bSave\b|Saved|Log in to save/, `${label}: no heart or save control`);
  assert.doesNotMatch(html, /rental|Rented|score|trust|history|92|\b7\b|Same owner|Related<|Next free|km/i, `${label}: no history, score or extra metadata`);
}

test("catalogue card renders only photo, category, title, city and price/day, keeping lazy gallery controls", () => {
  const html = render(createElement(ListingCard, { listing, categories }));
  assertMinimal(html, "catalogue");
  assert.equal(text(html), "Tools Borrmaskin med slagfunktion Uppsala SEK 150 / day");
  assert.match(html, /loading="lazy"/, "card photo stays lazy");
  assert.match(html, /aria-label="View Borrmaskin med slagfunktion"/, "photo link stays accessible");
  assert.match(html, /aria-label="Next photo of Borrmaskin med slagfunktion"/, "gallery controls stay");
});

test("alternative card renders only photo, category, title, city and price/day", () => {
  const html = render(createElement(CatalogueAlternatives, { slides: [{ item: listing, category: "Tools" }], actions: [], status: "ready", onRetry: () => {} }));
  assertMinimal(html, "alternative");
  const card = html.slice(html.indexOf("<article"), html.indexOf("</article>"));
  assert.equal(text(card), "Tools Borrmaskin med slagfunktion Uppsala · SEK 150 / day");
  assert.match(card, /loading="lazy"/);
});

test("related card on listing detail has no heart or reason flag", () => {
  const html = render(createElement(RelatedListings, { items: [{ listing, reason: "same-owner" }], categories, ownerName: "Sara" }));
  const card = html.slice(html.indexOf("<article"), html.indexOf("</article>"));
  assertMinimal(card, "related");
  assert.equal(text(card), "Tools Borrmaskin med slagfunktion Uppsala SEK 150 / day");
});

test("favourites are retired from the web: no component, no proxied route, old page redirects", () => {
  assert.equal(existsSync(new URL("../components/listing-favorite.tsx", import.meta.url)), false);
  assert.equal(existsSync(new URL("../components/listing-favorites-store.ts", import.meta.url)), false);
  for (const [path, method] of [[["favorites"], "GET"], [["favorites", listing.id], "PUT"], [["favorites", listing.id], "DELETE"]] as const) assert.equal(marketPathAllowed([...path], method), false, `${method} /${path.join("/")}`);
  assert.equal(marketPathAllowed(["bookings"], "GET"), true, "other account routes stay proxied");
  assert.match(readFileSync(new URL("../app/favorites/page.tsx", import.meta.url), "utf8"), /redirect\("\/#catalogue"\)/);
  const dashboard = read("account-dashboard.tsx");
  assert.doesNotMatch(dashboard, /\/favorites|[Ff]avou?rite/);
});

test("listing owner card has no Save action (it looked like saving a person)", () => {
  const src = read("listing-booking.tsx");
  const owner = src.slice(src.indexOf("export function ListingOwner"), src.indexOf("type BookingFormProps"));
  assert.match(owner, /aria-label="Listing owner"/);
  assert.doesNotMatch(owner, /FavoriteButton|Save/);
});

test("no public renderer exposes rental-history or ranking scores, including detail and tooltips", () => {
  assert.equal(existsSync(new URL("../components/rental-history.tsx", import.meta.url)), false, "obsolete score renderer is removed, not merely hidden");
  const detail = readFileSync(new URL("../app/listings/[id]/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(detail, /RentalHistory|rentalHistory|trustScore|FavoriteButton/);
  // Scope the audit to UI sources, not ranking helpers: the algorithm remains unchanged.
  for (const root of ["app", "components"]) {
    const dir = new URL(`../${root}/`, import.meta.url);
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(f => f.endsWith(".tsx"))) {
      const source = readFileSync(new URL(file, dir), "utf8");
      assert.doesNotMatch(source, /trustScore|\.rentalHistory|New · neutral history|History score|About rental history|50\s*\+\s*50/, `${root}/${file}`);
    }
  }
  const about = readFileSync(new URL("../app/about/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(about, /60%|40%|85%|15%|50\/100/);
});
