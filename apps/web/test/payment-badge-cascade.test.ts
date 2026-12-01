import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../components/payment-status.module.css", import.meta.url), "utf8");

// Global .hd-badge (0,1,0) is emitted after CSS modules in production, so badge colours must outrank it.
for (const name of ["approvalBadge", "confirmedBadge"]) {
  test(`${name} outranks global .hd-badge regardless of chunk order`, () => {
    assert.match(css, new RegExp(`^:global\\(\\.hd-badge\\)\\.${name}\\s*\\{[^}]*background:`, "m"));
    assert.doesNotMatch(css, new RegExp(`^\\.${name}\\s*\\{`, "m"));
  });
}

test("dark approval badge keeps stronger specificity than light", () => {
  assert.match(css, /^:global\(\[data-theme="dark"\]\) :global\(\.hd-badge\)\.approvalBadge\s*\{[^}]*background:\s*#4a3d07/m);
});
