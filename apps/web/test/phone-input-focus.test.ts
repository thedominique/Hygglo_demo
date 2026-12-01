import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../components/listing-booking.module.css", import.meta.url), "utf8");
const tsx = readFileSync(new URL("../components/checkout-method.tsx", import.meta.url), "utf8");
const rule = (sel: string) => (css.match(new RegExp("^" + sel.replace(/[.\[\]"=:()]/g, "\\$&") + "[^{]*\\{([^}]*)\\}", "m")) || [])[1] ?? "";

test("phone input uses scoped quiet focus class", () => {
  assert.match(tsx, /name="demo-mobile"/);
  assert.match(tsx, /className=\{`hd-input \$\{styles\.phoneInput\}`\}[^>]*name="demo-mobile"/);
});

test("focus is a 1px accent border with a soft glow, no 4px double ring", () => {
  const focus = rule(":global(.hd-input).phoneInput:focus,");
  assert.match(focus, /border-color:\s*var\(--focus\)/);
  assert.match(focus, /box-shadow:\s*0 0 0 3px color-mix/);
  assert.doesNotMatch(focus, /4px/);
  assert.match(css, /phoneInput \{ border-width: 1px; \}/);
});

test("invalid focus keeps danger colour; disabled has no glow", () => {
  assert.match(css, /phoneInput\[aria-invalid="true"\]:focus-visible \{[^}]*var\(--danger\)/);
  assert.match(css, /phoneInput:disabled \{ box-shadow: none/);
});

test("other controls keep the shared focus rule", () => {
  assert.match(css, /:where\(\.booking, \.dialog, \.owner\) :where\(button, a, input, textarea, summary\):focus-visible \{[^}]*0 0 0 4px var\(--focus\)/);
});
