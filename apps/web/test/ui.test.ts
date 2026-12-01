import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Providers } from "../components/providers";
import config from "../tamagui.config";
// Next bundles CSS modules; native SSR tests only need stable identity class names.
registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  return nextLoad(url, context);
} });
const { default: Loading } = await import("../app/loading");
const { AvailabilitySkeleton } = await import("../components/availability-skeleton");
import { ActionButton, CardContent, CatalogueCard, CatalogueText, ClearFiltersLink } from "../components/ui";

function render(children: ReturnType<typeof createElement>) {
  return renderToStaticMarkup(createElement(Providers, { children }));
}

test("clear filters resets unsent edits even on a hash-only navigation", () => {
  const link = ClearFiltersLink();
  let resets = 0;
  link.props.onClick({ currentTarget: { closest: (selector: string) => {
    assert.equal(selector, "form");
    return { reset: () => { resets++; } };
  } } });
  assert.equal(resets, 1);
  assert.equal(link.props.href, "/#catalogue", "native no-JS link fallback remains available");
});

test("Tamagui renders semantic cards and text on the server with styles", () => {
  const html = render(createElement(CatalogueCard, { children: createElement(CardContent, {
    children: createElement(CatalogueText, { className: "card-description", children: "Fictional demo content" }),
  }) }));
  assert.match(html, /<article[^>]*class="[^"]*listing-card/);
  assert.match(html, /<p[^>]*class="[^"]*card-description/);
  assert.match(html, /Fictional demo content/);
  assert.match(html, /<style[^>]*tamagui/);
});

test("Tamagui emits only the light theme with a bounded SSR CSS payload", () => {
  assert.deepEqual(Object.keys(config.themes), ["light"]);
  const html = render(createElement(ActionButton, { type: "submit", children: "Search" }));
  const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join("");
  assert.ok(css.length > 0);
  assert.ok(Buffer.byteLength(css) < 50_000, `SSR CSS grew to ${Buffer.byteLength(css)} bytes`);
});

test("loading boundary announces progress and hides decorative skeletons", () => {
  const html = renderToStaticMarkup(createElement(Loading));
  assert.match(html, /role="status"/);
  assert.match(html, /Loading the catalogue/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /aria-hidden="true" data-catalogue-skeleton="true"/);
  assert.match(html, /<h1[^>]*>Catalogue<\/h1>/, "known title stays visible");
  assert.equal([...html.matchAll(/class="hd-card card"/g)].length, 6);
  assert.equal([...html.matchAll(/role="status"/g)].length, 1);
});

test("availability placeholder has one busy status, decorative calendar and no fabricated quote", () => {
  const html = renderToStaticMarkup(createElement(AvailabilitySkeleton));
  assert.equal([...html.matchAll(/role="status"/g)].length, 1);
  assert.equal([...html.matchAll(/aria-busy="true"/g)].length, 1);
  assert.match(html, /Loading availability/);
  assert.doesNotMatch(html, /<button|SEK|Total|Choose payment/);
});

test("Tamagui action remains a native submit button for the GET search form", () => {
  const html = render(createElement(ActionButton, { type: "submit", children: "Search" }));
  assert.match(html, /<button[^>]*type="submit"/);
  assert.match(html, /class="[^"]*search-button/);
  assert.match(html, />Search</);
});
