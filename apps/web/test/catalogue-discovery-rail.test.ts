import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  return nextLoad(url, context);
} });
const rail = await import("../components/catalogue-discovery-rail");
const { CatalogueDiscoveryRail } = rail;
const { OCCASIONS } = await import("../lib/catalogue-occasions");
const categories = [{ slug: "audio", name: "Audio" }, { slug: "tools", name: "Tools" }];
const html = (category = "", occasion = "") => renderToStaticMarkup(createElement(CatalogueDiscoveryRail, { categories, category, occasion, onCategory() {}, onOccasion() {}, filterCount: 2, open: false, onToggleFilters() {}, triggerRef: { current: null } }));
const css = readFileSync(new URL("../components/catalogue-discovery-rail.module.css", import.meta.url), "utf8");

test("one group, trigger first, categories then occasions in a single rail", () => {
  const h = html();
  assert.equal(h.match(/aria-label="Categories and filters"/g)?.length, 1);
  assert.equal(h.match(/data-discovery-rail/g)?.length, 1);
  assert.ok(h.indexOf('aria-controls="catalogue-filters"') < h.indexOf("All categories"));
  assert.ok(!h.includes("divider"));
  assert.equal(h.match(/data-kind="category"/g)?.length, 3);
  assert.equal(h.match(/data-kind="occasion"/g)?.length, OCCASIONS.length);
});
test("occasions are interleaved after related categories, rest appended once", () => {
  const { discoverySequence } = rail;
  const seq = discoverySequence([{ slug: "tools", name: "Tools" }, { slug: "audio", name: "Audio" }, { slug: "sports", name: "Sports" }]).map((e) => e.kind === "category" ? e.slug : e.id);
  assert.deepEqual(seq.slice(0, 5), ["tools", "audio", "party", "sports", "ski-trip"]);
  assert.equal(seq.length, 3 + OCCASIONS.length);
  assert.equal(new Set(seq).size, seq.length);
});
test("trigger shows count and expanded state", () => {
  const h = html(); assert.match(h, /aria-expanded="false"[^>]*data-active-filters="2"[^>]*>.*Filters · 2/);
});
test("pressed state is exclusive and labelled", () => {
  assert.equal(html().match(/aria-pressed="true"/g)?.length, 1);
  const c = html("tools"); assert.match(c, /data-value="tools"[^>]*aria-pressed="true"/); assert.match(c, /data-value=""[^>]*aria-pressed="false"/);
  const o = html("", OCCASIONS[0].id); assert.match(o, new RegExp(`aria-label="Occasion: ${OCCASIONS[0].label}" aria-pressed="true"`));
  assert.match(html("ghost"), /data-value="ghost"[^>]*aria-pressed="true"/);
});
test("css keeps one row, 44px targets, scroll inside, reduced motion", () => {
  assert.match(css, /\.group \{[^}]*flex-wrap: nowrap/);
  assert.match(css, /\.rail \{[^}]*flex-wrap: nowrap[^}]*overflow-x: auto/);
  assert.match(css, /\.chip \{[^}]*min-height: var\(--touch-min\)[^}]*white-space: nowrap/);
  assert.match(css, /\.wrap \{[^}]*min-width: 0/);
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*transition: none/);
  assert.ok(!/flex-wrap: wrap/.test(css));
});
