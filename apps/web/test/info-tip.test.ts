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
const { InfoTip, placeTip, TIP_MARGIN } = await import("../components/info-tip");

const vp = { width: 390, height: 844 };

test("placeTip centres below the anchor when it fits", () => {
  const p = placeTip({ top: 100, left: 150, width: 44, height: 44 }, { width: 200, height: 80 }, vp);
  assert.equal(p.side, "below"); assert.equal(p.top, 150); assert.equal(p.left, 72);
});

test("placeTip clamps horizontally into the viewport on both edges", () => {
  assert.equal(placeTip({ top: 100, left: 360, width: 44, height: 44 }, { width: 300, height: 80 }, vp).left, 390 - TIP_MARGIN - 300);
  assert.equal(placeTip({ top: 100, left: -10, width: 44, height: 44 }, { width: 300, height: 80 }, vp).left, TIP_MARGIN);
  // Wider than the viewport: pin to the left margin rather than going negative.
  assert.equal(placeTip({ top: 100, left: 100, width: 44, height: 44 }, { width: 500, height: 80 }, vp).left, TIP_MARGIN);
});

test("placeTip flips above near the bottom and stays inside when neither side fits", () => {
  const above = placeTip({ top: 780, left: 100, width: 44, height: 44 }, { width: 200, height: 120 }, vp);
  assert.equal(above.side, "above"); assert.equal(above.top, 780 - 6 - 120);
  const tall = placeTip({ top: 300, left: 100, width: 44, height: 44 }, { width: 200, height: 800 }, vp);
  assert.equal(tall.side, "below"); assert.equal(tall.top, 844 - TIP_MARGIN - 800);
});

test("markup: labelled type=button described by a role=tooltip, no title attribute", () => {
  const html = renderToStaticMarkup(createElement("div", null,
    createElement(InfoTip, { label: "About payment", children: "Your payment funds the request." }),
    createElement(InfoTip, { label: "About approval", className: "extra", children: "Owner has 24 hours." })));
  const ids = [...html.matchAll(/aria-describedby="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ids.length, 2); assert.notEqual(ids[0], ids[1]);
  for (const id of ids) assert.match(html, new RegExp(`id="${id}" role="tooltip"`));
  assert.match(html, /<button type="button"[^>]*aria-label="About payment"/);
  assert.match(html, /popover="manual"/);
  assert.match(html, /Your payment funds the request\./);
  assert.match(html, /class="wrap extra"/);
  assert.doesNotMatch(html, /\stitle=/);
});

test("css: 44px hit area, 20px icon, reduced motion, wrapping", () => {
  const css = readFileSync(new URL("../components/info-tip.module.css", import.meta.url), "utf8");
  assert.match(css, /--touch-min, 44px/); assert.match(css, /\.icon \{[^}]*width: 20px/);
  assert.match(css, /prefers-reduced-motion: reduce/); assert.match(css, /overflow-wrap: anywhere/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,6}\b/);
});
