import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Listing } from "@demo/contracts";
import { galleryIndex, isSeedListing, listingImages, swipeDirection } from "../lib/listing-images";

const drill: Listing = { id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001", title: "Borrmaskin med slagfunktion", description: "Fictional demo listing", category: "tools", city: "Stockholm", dailyPriceSek: 150 };

// CSS modules are bundled by Next; use identity class names for this native Node SSR test.
registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  return nextLoad(url, context);
} });
const { ListingGallery } = await import("../components/listing-gallery");

test("seeded fixtures get a local, explicitly illustrative lead photo plus only labelled other photos of the same item or same-photo detail crops", async () => {
  const sources = await Promise.all(["seed.ts", "catalogueFixtures.ts"].map((name) => readFile(new URL(`../../api/src/db/${name}`, import.meta.url), "utf8")));
  const fixtures = sources.flatMap((source) => [...source.matchAll(/\{ id: "([^"]+)", title: "([^"]+)", description: "[^"]+", category: "([^"]+)"/g)].map((match) => ({ ...drill, id: match[1]!, title: match[2]!, category: match[3]! })));
  assert.equal(fixtures.length, 42);
  for (const listing of fixtures) {
    const result = listingImages(listing);
    assert.ok(result.images.length <= 5, listing.title);
    assert.equal(result.illustrative, result.images.length >= 1, listing.title);
    for (const extra of result.images.slice(1)) {
      if (extra.detailOf) { assert.equal(extra.detailOf, result.images[0]!.src); assert.match(extra.alt, /^Detail crop of the same photo: /); }
      else assert.match(extra.alt, /^Another photo of the same item: /);
    }
    assert.equal(new Set(result.images.map((image) => image.src)).size, result.images.length);
    for (const image of result.images) {
      assert.match(image.src, /^\/demo-images\/[a-z0-9-]+\.jpg$/);
      assert.match(image.alt, /illustrative demo photo, not the listed item/);
      const file = await readFile(new URL(`../public${image.src}`, import.meta.url));
      assert.equal(file.subarray(0, 2).toString("hex"), "ffd8", image.src);
      assert.ok(file.length < 150_000, image.src);
    }
  }
});

test("seed photos follow an exact id policy: no maskin->skis, party canopy->tent or other generic guesses", () => {
  const seed = (n: number, title: string) => listingImages({ ...drill, id: `7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a${String(n).padStart(4, "0")}`, title, category: "x" });
  const src = (n: number, title: string) => seed(n, title).images[0]?.src;
  assert.equal(src(11, "Golvslipmaskin"), "/demo-images/floor-sander.jpg");
  assert.equal(src(24, "Bubbelmaskin och ljusslinga för fest"), "/demo-images/bubble-machine.jpg");
  assert.equal(src(1, "Borrmaskin med slagfunktion"), "/demo-images/drill.jpg");
  assert.equal(src(41, "Alpina skidor med pjäxor"), "/demo-images/ski.jpg");
  assert.equal(src(5, "Partytält 6x3 meter"), "/demo-images/party-tent.jpg");
  assert.equal(src(3, "Tvåmannatält för fjällvandring"), "/demo-images/tent.jpg");
  for (const [n, t] of [[2, "Högtryckstvätt 150 bar"], [4, "Kanot med paddlar"], [14, "Campingkök med två brännare"], [17, "Actionkamera med 4K och fäste"], [27, "Elcykel med låg ram"], [28, "Lastcykel med två barnsäten"], [31, "Hopfällbar pendlarcykel"], [34, "Jordfräs för köksland"], [35, "Lövblås och lövsug"], [39, "Gitarrförstärkare 50 watt"]] as const) assert.ok(src(n, t), t);
  assert.deepEqual(listingImages({ ...drill, id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0005", title: "Partytält", hasPhoto: true, photoCount: 3 }).images.length, 3);
});

test("local photo set stays under 15 MB with source, author and reuse licence for every asset", async () => {
  const manifest = JSON.parse(await readFile(new URL("../public/demo-images/attribution.json", import.meta.url), "utf8")) as { file: string; source: string; author: string; license: string; licenseUrl: string }[];
  const credits = await readFile(new URL("../public/demo-images/credits.txt", import.meta.url), "utf8");
  assert.equal(manifest.length, 169);
  assert.equal(new Set(manifest.map((item) => item.file)).size, manifest.length);
  assert.equal(new Set(manifest.map((item) => item.source)).size, manifest.length, "every image has a distinct source");
  let bytes = 0;
  for (const item of manifest) {
    assert.match(item.source, /^(?:https:\/\/commons\.wikimedia\.org\/wiki\/File:|\/demo-images\/drywall-sander\.svg$)/);
    assert.ok(item.author);
    assert.match(item.license, /^(?:Original project artwork|CC0|Public domain|CC BY(?:-SA)? [\d.]+(?: [a-z]{2})?)$/);
    if (item.license.startsWith("CC BY")) assert.match(item.licenseUrl, /^https?:\/\/creativecommons.org\/licenses\//);
    assert.ok(credits.includes(item.file) && credits.includes(item.author) && credits.includes(item.source));
    const data = await readFile(new URL(`../public/demo-images/${item.file}`, import.meta.url));
    assert.ok(data.length <= 150_000, `${item.file} exceeds the per-photo bandwidth budget`);
    bytes += data.length;
  }
  assert.ok(bytes < 15_000_000);
});

test("Seeded listings across categories have coherent multi-image galleries; lead image unchanged", async () => {
  const seed = (n: number) => listingImages({ ...drill, id: `7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a${String(n).padStart(4, "0")}`, title: "x", category: "x" });
  const multi = Array.from({ length: 42 }, (_, i) => i + 1).filter((n) => seed(n).images.length > 1);
  assert.deepEqual(multi, [1, 3, 6, 8, 10, 12, 13, 15, 18, 19, 21, 22, 26, 29, 30, 32, 33, 35, 36, 37, 38, 40, 41, 42]);
  assert.equal(seed(25).images.length, 1, "abstract glasses photo has no meaningful detail");
  assert.equal(seed(1).images[0]!.src, "/demo-images/drill.jpg");
  assert.equal(seed(6).images.length, 3);
  assert.equal(seed(22).images.length, 3);
  for (const n of multi) {
    const { images } = seed(n);
    assert.equal(new Set(images.map((image) => image.src)).size, images.length, `no duplicate slide for ${n}`);
    assert.equal(new Set(images.map((image) => image.alt)).size, images.length);
    for (const image of images.slice(1)) {
      const base = images[0]!.src.split("/").pop()!.replace(".jpg", "");
      if (image.detailOf) assert.ok(image.src.startsWith(`/demo-images/${base}-detail`) || n === 18, image.src);
      else assert.match(image.src, new RegExp(`^/demo-images/${base}-\\d\\.jpg$`));
      const file = await readFile(new URL(`../public${image.src}`, import.meta.url));
      assert.ok(file.length <= 150_000, image.src);
    }
  }
  const html = renderToStaticMarkup(createElement(ListingGallery, { listing: { ...drill, id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0006" }, variant: "detail" }));
  assert.equal((html.match(/<img /g) ?? []).length, 1, "only the active slide is in the DOM");
  assert.ok(html.includes("Next photo of"));
  // uploads and non-seeds are untouched
  assert.equal(listingImages({ ...drill, hasPhoto: true, photoCount: 2 }).images.length, 2);
  assert.equal(listingImages({ ...drill, id: "00000000-0000-4000-8000-000000000001" }).images.length, 0);
});

test("exact seed ids choose relevant lead photos, one per listing", () => {
  const at = (n: number, title: string) => listingImages({ ...drill, id: `7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a${String(n).padStart(4, "0")}`, title });
  assert.deepEqual(at(1, "x").images.map((image) => image.src), ["/demo-images/drill.jpg", "/demo-images/drill-detail.jpg"]);
  assert.deepEqual(at(3, "x").images.map((image) => image.src), ["/demo-images/tent.jpg", "/demo-images/tent-detail-entrance.jpg"]);
  assert.deepEqual(at(19, "x").images.map((image) => image.src), ["/demo-images/drone.jpg", "/demo-images/drone-2.jpg", "/demo-images/drone-3.jpg", "/demo-images/drone-4.jpg", "/demo-images/drone-detail-gimbal.jpg"]);
  assert.equal(at(19, "x").images[1]!.detailOf, undefined);
  assert.match(at(19, "x").images[1]!.alt, /^Another photo of the same item: folded, side view \(camera drone\) — illustrative demo photo, not the listed item$/);
  assert.match(at(8, "x").images[0]!.src, /saw.jpg$/);
  assert.match(at(19, "x").images[0]!.src, /drone.jpg$/);
  assert.match(at(21, "x").images[0]!.src, /tripod.jpg$/);
  assert.equal(at(2, "Högtryckstvätt 150 bar").images[0]?.src, "/demo-images/pressure-washer.jpg");
  assert.equal(at(7, "Vinkelslip 125 mm").images[0]?.src, "/demo-images/angle-grinder-work.jpg");
  assert.deepEqual(listingImages({ ...drill, id: "00000000-0000-4000-8000-000000000001", title: "Alpina skidor" }).images, []);
});

test("uploaded images use exactly their declared count, default to one and never receive fake extra angles", () => {
  const listing = { ...drill, id: "new-listing", hasPhoto: true };
  assert.deepEqual(listingImages(listing), { illustrative: false, images: [{ src: "/api/market/listings/new-listing/photos/0", alt: "Borrmaskin med slagfunktion — uploaded photo 1" }] });
  assert.equal(listingImages({ ...listing, photoCount: 3 }).images.length, 3);
  assert.match(listingImages({ ...listing, photoCount: 3 }).images[2]!.src, /\/photos\/2$/);
  for (const photoCount of [0, -1, NaN, 1.5]) assert.equal(listingImages({ ...listing, photoCount }).images.length, 1);
  assert.equal(listingImages({ ...listing, photoCount: 100 }).images.length, 5);
  assert.deepEqual(listingImages({ ...drill, id: "new-listing" }).images, []);
  assert.equal(isSeedListing("7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0043"), false);
});

test("gallery wraps both ways and only deliberate horizontal swipes change slides", () => {
  assert.equal(galleryIndex(0, -1, 3), 2);
  assert.equal(galleryIndex(2, 1, 3), 0);
  assert.equal(galleryIndex(0, 1, 0), 0);
  assert.equal(galleryIndex(0, -1, 1), 0);
  assert.equal(swipeDirection({ x: 100, y: 100 }, { x: 20, y: 110 }), 1);
  assert.equal(swipeDirection({ x: 100, y: 100 }, { x: 180, y: 100 }), -1);
  assert.equal(swipeDirection({ x: 100, y: 100 }, { x: 80, y: 100 }), 0);
  assert.equal(swipeDirection({ x: 100, y: 100 }, { x: 20, y: 200 }), 0);
});

test("real card SSR has one lazy low-priority image and sibling accessible controls, not nested interactive links", () => {
  const html = renderToStaticMarkup(createElement(ListingGallery, { listing: { ...drill, id: "7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0025" } }));
  assert.equal([...html.matchAll(/<img /g)].length, 1, "unvisited slides are not loaded");
  assert.equal([...html.matchAll(/aria-busy="true"/g)].length, 1, "only the selected missing photo is busy");
  assert.match(html, /aria-hidden="true" class="hd-skeleton placeholder"/);
  assert.match(html, /width="800" height="600" loading="lazy" decoding="async" fetchPriority="low"/);
  assert.match(html, /alt="[^"]*illustrative demo photo/);
  assert.doesNotMatch(html, /Fictional|hd-card__badge/);
  assert.doesNotMatch(html, /Illustrative demo photos|1 \/ 3/);
  assert.doesNotMatch(html, /carousel|<button|Next photo|Previous photo|aria-label="Show photo /);
  const uploaded = renderToStaticMarkup(createElement(ListingGallery, { listing: { ...drill, id: "new-listing", hasPhoto: true, photoCount: 3 } as Listing }));
  assert.match(uploaded, /aria-roledescription="carousel"/);
  assert.match(uploaded, /aria-label="Next photo of Borrmaskin med slagfunktion"/);
  assert.equal([...uploaded.matchAll(/aria-label="Show photo /g)].length, 3);
  assert.equal([...uploaded.matchAll(/aria-current="true"/g)].length, 1);
  assert.match(html, /<a[^>]+href="\/listings\//);
  assert.doesNotMatch(html, /<a[^>]*>(?:(?!<\/a>)[\s\S])*<button/);
  assert.doesNotMatch(html, /demo-images\/(?:saw|mixer)\.jpg/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(ListingGallery, { listing: { ...drill, id: "new-listing" } })), /<img|<button/);
});

test("detail is reusable without self-navigation; a single upload has no carousel controls", () => {
  const html = renderToStaticMarkup(createElement(ListingGallery, { listing: { ...drill, hasPhoto: true }, variant: "detail" }));
  assert.match(html, /\/api\/market\/listings\/.+\/photos\/0/);
  assert.match(html, /loading="eager" decoding="async" fetchPriority="high"/);
  assert.doesNotMatch(html, /hd-card__badge|Fictional/);
  assert.doesNotMatch(html, /<a|<button|Illustrative demo photos|carousel/);
  const empty = renderToStaticMarkup(createElement(ListingGallery, { listing: { ...drill, id: "new-listing" } }));
  assert.match(empty, /No photos added yet/);
  assert.doesNotMatch(empty, /<img|<button|hd-skeleton|aria-busy/);
});

test("extended fixtures map only exact ids to a matching photo plus same-item photos or same-photo detail crops", async () => {
  const { existsSync, statSync } = await import("node:fs");
  const ext = (n: number) => listingImages({ ...drill, id: `5e0d0000-0c1e-4a57-9a6e-${String(n).padStart(12, "0")}` });
  const mapped = Array.from({ length: 100 }, (_, i) => i + 1).filter((n) => ext(n).images.length > 0);
  assert.deepEqual(mapped, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100]);
  assert.equal(ext(101).images.length, 0);
  assert.equal(ext(0).images.length, 0);
  assert.match(ext(81).images[0]!.src, /camera\.jpg$/);
  assert.match(ext(96).images[0]!.src, /projector\.jpg$/);
  for (const n of mapped) {
    const { images, illustrative } = ext(n);
    assert.equal(illustrative, true);
    assert.ok(images.length >= 1, `fixture ${n} has an overview`);
    assert.equal(images[0]!.detailOf, undefined);
    assert.equal(new Set(images.map((i) => i.src)).size, images.length);
    for (const image of images.slice(1)) assert.ok(image.detailOf === images[0]!.src || /^Another photo of the same item: /.test(image.alt), image.src);
    for (const image of images) {
      const file = new URL(`../public${image.src}`, import.meta.url);
      assert.ok(existsSync(file), image.src);
      assert.ok(statSync(file).size < 3_000_000);
    }
  }
});

test("extended fixtures: exact-row galleries, new power-tool series, totals", async () => {
  const source = await readFile(new URL("../../api/src/db/catalogueHundredFixtures.ts", import.meta.url), "utf8");
  const titles = [...source.matchAll(/^  \["[a-z]+", [A-ZÖ], "([^"]+)"/gm)].map((match) => match[1]!);
  assert.equal(titles.length, 100);
  const row = (n: number) => listingImages({ ...drill, id: `5e0d0000-0c1e-4a57-9a6e-${String(n).padStart(12, "0")}`, title: titles[n - 1]!, category: "x" });
  const expected: Record<number, [RegExp, string]> = { 2: [/^Slagborrhammare/, "rotary-hammer"], 4: [/^Excenterslip/, "sander"], 6: [/^Kapsåg med gering/, "mitre-saw"], 10: [/^Elhyvel/, "planer"], 12: [/^Sticksåg/, "jigsaw"], 22: [/^Motorsåg/, "chainsaw"] };
  for (const [n, [title, base]] of Object.entries(expected)) {
    assert.match(titles[Number(n) - 1]!, title);
    const { images } = row(Number(n));
    assert.equal(images[0]!.src, `/demo-images/${base}.jpg`);
    assert.ok(images.length >= 2);
    for (const image of images.slice(1)) { assert.equal(image.detailOf, undefined); assert.match(image.src, new RegExp(`^/demo-images/${base}-\\d\\.jpg$`)); }
  }
  assert.deepEqual(row(31).images.map((image) => image.src), ["/demo-images/hedge.jpg", "/demo-images/hedge-2.jpg", "/demo-images/hedge-3.jpg", "/demo-images/hedge-detail-battery.jpg"]);
  const hundred = Array.from({ length: 100 }, (_, i) => row(i + 1));
  const seeds = Array.from({ length: 42 }, (_, i) => listingImages({ ...drill, id: `7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a${String(i + 1).padStart(4, "0")}` }));
  const all = [...seeds, ...hundred];
  assert.equal(all.filter((r) => r.images.length >= 1).length, 142);
  assert.equal(all.filter((r) => r.images.length > 1).length, 65);
  assert.equal(all.filter((r) => r.images.slice(1).some((image) => !image.detailOf)).length, 32, "galleries with genuinely separate photos");
  for (const r of all) {
    assert.equal(new Set(r.images.map((image) => image.src)).size, r.images.length);
    for (const image of r.images) assert.ok((await readFile(new URL(`../public${image.src}`, import.meta.url))).length <= 150_000, image.src);
  }
});

test("authored 142-row subject manifest pins fixture identity, reviewed lead photo, attribution and upload priority", async () => {
  const subjects = JSON.parse(await readFile(new URL("./fixtures/listing-photo-subjects.json", import.meta.url), "utf8")) as { id: string; title: string; photo: string | null }[];
  const credits = JSON.parse(await readFile(new URL("../public/demo-images/attribution.json", import.meta.url), "utf8")) as { file: string }[];
  const creditedFiles = new Set(credits.map(({ file }) => file));
  const seedSources = await Promise.all(["seed.ts", "catalogueFixtures.ts"].map((name) => readFile(new URL(`../../api/src/db/${name}`, import.meta.url), "utf8")));
  const actualTitles = new Map(seedSources.flatMap((source) => [...source.matchAll(/\{ id: "([^"]+)", title: "([^"]+)"/g)].map((match) => [match[1]!, match[2]!] as const)));
  const hundredSource = await readFile(new URL("../../api/src/db/catalogueHundredFixtures.ts", import.meta.url), "utf8");
  [...hundredSource.matchAll(/^  \["[a-z]+", [A-ZÖ], "([^"]+)"/gm)].forEach((match, i) => actualTitles.set(`5e0d0000-0c1e-4a57-9a6e-${String(i + 1).padStart(12, "0")}`, match[1]!));
  assert.equal(subjects.length, 142);
  assert.ok(subjects.every(({ photo }) => photo), "every immutable mock fixture has a reviewed image");
  assert.equal(actualTitles.size, 142);
  assert.equal(new Set(subjects.map(({ id }) => id)).size, 142);
  for (const subject of subjects) {
    assert.equal(actualTitles.get(subject.id), subject.title, `fixture id/title drift: ${subject.id}`);
    const listing = { ...drill, id: subject.id, title: subject.title };
    const gallery = listingImages(listing);
    assert.equal(gallery.images[0]?.src ?? null, subject.photo ? `/demo-images/${subject.photo}` : null, subject.title);
    for (const image of gallery.images) {
      if (!image.detailOf) assert.ok(creditedFiles.has(image.src.split("/").pop()!), `uncredited source: ${image.src}`);
      else assert.equal(image.detailOf, gallery.images[0]!.src, subject.title);
    }
    const uploaded = listingImages({ ...listing, hasPhoto: true, photoCount: 2 });
    assert.equal(uploaded.illustrative, false);
    assert.deepEqual(uploaded.images.map(({ src }) => src), [0, 1].map((i) => `/api/market/listings/${subject.id}/photos/${i}`));
  }
});


test("original drywall-sander artwork is never presented as a photograph", () => {
  const listing = { ...drill, id: "5e0d0000-0c1e-4a57-9a6e-000000000016", title: "Rotationsslip för putsning" };
  const { images } = listingImages(listing);
  assert.equal(images.length, 1);
  assert.equal(images[0]!.artwork, true);
  assert.equal(images[0]!.contain, true);
  assert.match(images[0]!.alt, /original demo illustration, not the listed item/);
  assert.doesNotMatch(images[0]!.alt, /photo/);
  const html = renderToStaticMarkup(createElement(ListingGallery, { listing, variant: "detail" }));
  assert.match(html, /Original demo illustration/);
  assert.doesNotMatch(html, /Illustrative demo photos|Another photo|Detail crop|<button/);
});
