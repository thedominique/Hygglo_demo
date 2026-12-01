import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function rule(file: string, sel: string): string {
  const css = readFileSync(new URL(`../components/${file}`, import.meta.url), "utf8");
  const m = css.match(new RegExp(`^\\${sel}\\s*\\{([^}]*)\\}`, "m"));
  assert.ok(m, `${sel} rule`);
  return m[1];
}

for (const [file, sel] of [["session-nav.module.css", ".unreadDot"], ["site-header.module.css", ".menuDot"]]) {
  test(`${sel} is a plain red circle without rings`, () => {
    const r = rule(file, sel);
    assert.match(r, /width:\s*12px/);
    assert.match(r, /height:\s*12px/);
    assert.match(r, /border-radius:\s*50%/);
    assert.match(r, /background:\s*var\(--danger\)/);
    assert.match(r, /border:\s*0[;\s]/);
    assert.match(r, /box-shadow:\s*none/);
    assert.doesNotMatch(r, /outline/);
  });
}
