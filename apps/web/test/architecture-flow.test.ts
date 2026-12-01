import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  return nextLoad(url, context);
} });
const { ArchitectureFlow, ARCH_MAIN, ARCH_BRANCHES, ARCH_LANES } = await import("../components/architecture-flow");
const html = renderToStaticMarkup(createElement(ArchitectureFlow, { idPrefix: "t" }));
const about = readFileSync(new URL("../app/about/page.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../components/architecture-flow.module.css", import.meta.url), "utf8");

test("ten numbered payment steps in order plus optional A and B paths", () => {
  assert.deepEqual(ARCH_MAIN.map((s) => s.n), Array.from({ length: 10 }, (_, i) => String(i + 1)));
  assert.deepEqual(ARCH_BRANCHES.map((s) => s.n), ["A", "B"]);
  for (const s of [...ARCH_MAIN, ...ARCH_BRANCHES]) assert.ok(s.from >= 0 && s.to < ARCH_LANES.length && s.from !== s.to);
  assert.ok(html.indexOf('data-step="1"') < html.indexOf('data-step="10"'));
});

test("code facts: callback is a hint, backend retrieves, QR opens our site, simulator only", () => {
  const by = Object.fromEntries(ARCH_MAIN.map((s) => [s.n, s]));
  assert.match(by["7"].label, /hint only/); assert.equal(by["7"].from, 4); assert.equal(by["7"].to, 2);
  assert.match(by["8"].detail, /mutual TLS/); assert.match(by["8"].label, /Retrieve/);
  assert.match(by["4"].detail, /not to the Swish app/);
  assert.match(by["5"].detail, /UI simulator with no API call/); assert.match(by["5"].detail, /optional, off by default/);
  assert.equal(by["5"].label, "Choose outcome; simulate verification"); assert.match(by["5"].target, /via Next\.js/);
  assert.match(by["1"].label, /pending booking/); assert.match(by["2"].label, /Mint/);
  assert.match(by["3"].detail, /not one-use/); assert.doesNotMatch(by["3"].detail, /one-time/);
  assert.match(by["9"].detail, /funds and sends the pending request/); assert.match(by["9"].detail, /Owner approval is a separate/); assert.doesNotMatch(by["9"].detail, /confirms the booking/);
  assert.doesNotMatch(by["10"].detail, /\b4 seconds/);
  assert.equal(ARCH_LANES[4].name, "External services"); assert.match(ARCH_LANES[4].sub, /Swish Merchant Simulator \(test\)/); assert.match(ARCH_LANES[4].sub, /OpenAI \(real/);
  assert.match(html, /no real money, no real signature/);
  assert.equal(ARCH_BRANCHES[0].optional, true); assert.match(ARCH_BRANCHES[0].detail, /title and cover photo/);
  assert.match(ARCH_BRANCHES[1].label, /directly/);
});

test("accessible: figure named, steps are an ordered list with text, details collapsed, no raw image", () => {
  assert.match(html, /<figure[^>]*aria-labelledby="t-title"[^>]*aria-describedby="t-desc"/);
  assert.match(html, /<ol[^>]*aria-label="Payment sequence, steps 1 to 10"/);
  assert.match(html, /Phone \/pay → Next\.js/); assert.match(html, /Step 6: /);
  assert.match(html, /<details[^>]*><summary>Step details<\/summary>/); assert.doesNotMatch(html, /<details[^>]*open/);
  assert.doesNotMatch(html, /ctfassets/);
  assert.match(html, /tabindex="0"/);
});

test("about page uses it inside #architecture and keeps shared notes", () => {
  assert.match(about, /id="architecture"[\s\S]*<ArchitectureFlow[\s\S]*Shared contracts:[\s\S]*Private data is never cached/);
  assert.doesNotMatch(about, /const layers = /);
  for (const id of ["overview", "walkthrough", "features", "money", "recommendations", "ai", "architecture", "performance", "security", "test-suite"]) assert.match(about, new RegExp(`"${id}"`));
});

test("css: mobile stacks, controlled viewport scroll, dark logos, reduced motion", () => {
  assert.match(css, /\.viewport \{ overflow-x: auto/);
  assert.match(css, /max-width: 759px/);
  assert.match(css, /data-theme="dark"/);
  assert.match(css, /prefers-reduced-motion/);
});
