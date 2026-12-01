import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../app/about/about.module.css", import.meta.url), "utf8");
const page = readFileSync(new URL("../app/about/page.tsx", import.meta.url), "utf8");
const rule = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, selector);
  return css.slice(start, css.indexOf("}", start));
};

test("integration boxes keep visible space between adjacent groups", () => {
  const integrations = page.slice(page.indexOf('<section id="integrations"'), page.indexOf("</section>", page.indexOf('<section id="integrations"')));
  assert.match(integrations, /<\/nav>\s*<div className=\{styles\.tableWrap\}[\s\S]*?<\/div>\s*<p className=\{styles\.caveat\}>/);
  assert.match(rule(".providerNav"), /margin: 12px 0 16px;/, "provider cards are separated from the status table");
  assert.match(rule(".providerNav a"), /flex: 1;/, "provider cards share one height per row");
  assert.match(rule(".page .tableWrap + .caveat, .page .sources + .caveat"), /margin-top: 16px;/, "caveats do not touch the table or source list");
});
