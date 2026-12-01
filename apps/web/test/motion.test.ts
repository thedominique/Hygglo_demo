import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

test("entrance motion is one opacity+small-rise keyframe, no blur or scale", () => {
  const tile = css.match(/@keyframes tile-in \{[^\n]*\}/)?.[0] ?? "";
  assert.match(tile, /opacity/);
  assert.match(tile, /translateY\(([4-6])px\)/);
  assert.doesNotMatch(tile, /blur|scale|filter/);
  assert.doesNotMatch(css, /\.detail-facts div \{ animation/, "nested facts do not animate separately");
});

test("reduced motion removes animations and transitions outright", () => {
  const block = css.slice(css.lastIndexOf("prefers-reduced-motion"));
  assert.match(block, /animation: none !important/);
  assert.match(block, /transition: none !important/);
});

test("shared skeleton sweeps a light band without layout changes and stops for reduced motion", () => {
  const rule = css.match(/\.hd-skeleton \{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /linear-gradient\(100deg, transparent 35%, var\(--sk-hi\) 50%, transparent 65%\)/);
  assert.match(rule, /animation: skeleton-sweep 1\.6s ease-in-out infinite/);
  const frames = css.match(/@keyframes skeleton-sweep \{[^\n]*\}/)?.[0] ?? "";
  assert.match(frames, /from \{ background-position: 100% 0; \} to \{ background-position: 0 0; \}/);
  assert.doesNotMatch(frames, /opacity|height|width|margin|padding|transform/);
  assert.doesNotMatch(css, /skeleton-pulse/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.hd-skeleton \{ animation: none; background-image: none; \} \}/);
});
