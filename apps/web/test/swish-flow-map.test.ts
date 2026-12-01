import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SWISH_FLOW_STATUS, SWISH_FLOW_STEPS, swishFlowCounts } from "../components/swish-flow-map-data";

registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  return nextLoad(url, context);
} });
const { SwishFlowMap } = await import("../components/swish-flow-map");

const ids = (html: string) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);

test("all 16 guide steps, numbered in order, with the verified status mapping", () => {
  assert.deepEqual(SWISH_FLOW_STEPS.map((s) => s.n), Array.from({ length: 16 }, (_, i) => i + 1));
  const by = Object.fromEntries(SWISH_FLOW_STEPS.map((s) => [s.n, s.status]));
  assert.deepEqual(by, {
    1: "implemented", 2: "different", 3: "implemented", 4: "notBuilt", 5: "different", 6: "different", 7: "different", 8: "simulated",
    9: "notBuilt", 10: "notBuilt", 11: "notBuilt", 12: "simulated", 13: "simulated", 14: "notBuilt", 15: "implemented", 16: "implemented",
  });
  assert.deepEqual(swishFlowCounts(), { implemented: 4, simulated: 3, different: 4, notBuilt: 5 });
  for (const n of [9, 10, 11, 14]) assert.equal(by[n], "notBuilt", `step ${n} must never be marked implemented`);
});

test("status is written as text and both variants can share one page without duplicate ids", () => {
  const overview = renderToStaticMarkup(createElement(SwishFlowMap, { variant: "overview", idPrefix: "a" }));
  const detail = renderToStaticMarkup(createElement(SwishFlowMap, { variant: "detail", idPrefix: "b" }));
  const all = ids(overview + detail);
  assert.equal(new Set(all).size, all.length);
  for (const s of Object.values(SWISH_FLOW_STATUS)) { assert.ok(detail.includes(s.label)); assert.ok(overview.includes(s.label)); }
  assert.equal((detail.match(/data-step="/g) ?? []).length, 16);
  assert.equal((overview.match(/data-step="/g) ?? []).length, 0);
  assert.match(detail, /Consumer → Merchant UI/);
  for (const html of [overview, detail]) {
    assert.match(html, /not an official Swish QR code/);
    assert.match(html, /no Swish payment request token/);
    assert.match(html, /href="https:\/\/developer\.swish\.nu\/documentation\/guides\/qr-codes-for-your-terminal"/);
    assert.match(html, /implies no affiliation/);
    assert.doesNotMatch(html, /<img|ctfassets/);
  }
  assert.match(detail, /not Swish signing and does not\s+implement steps 9 to 14/);
});

test("About mounts each variant once and keeps the roadmap gates", () => {
  const about = readFileSync(new URL("../app/about/page.tsx", import.meta.url), "utf8");
  assert.equal((about.match(/<SwishFlowMap variant="overview"/g) ?? []).length, 1);
  assert.equal((about.match(/<SwishFlowMap variant="detail"/g) ?? []).length, 1);
  const swish = about.slice(about.indexOf('<section id="integration-swish"'), about.indexOf('<section id="integration-openai"'));
  const gates = [...swish.matchAll(/<li><strong>(\d)\. /g)].map((m) => Number(m[1]));
  assert.deepEqual(gates, [1, 2, 3, 4, 5, 6, 7]);
  assert.match(swish, /handled by Swish/);
  assert.match(about, /Mixed payment example:[\s\S]*150 SEK[\s\S]*100 SEK[\s\S]*50 SEK/);
  assert.match(about, /QR charges only the remaining Swish amount/);
  assert.match(about, /large blue check and no green Swish receipt/);
});
