// Static check of the shared skeleton sweep (no server needed): CSS-only, one animation, reduced motion static.
const assert = require("node:assert"), fs = require("node:fs"), path = require("node:path");
const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
const rule = css.match(/\.hd-skeleton \{[^}]*\}/)[0];
assert(/linear-gradient\(100deg/.test(rule), "highlight band");
assert(/overflow: hidden/.test(rule) && /border-radius: 10px/.test(rule), "clipped rounded");
assert.strictEqual((rule.match(/animation:/g) || []).length, 1, "single animation");
assert(/@keyframes skeleton-sweep[^}]*\{[^}]*\}[^}]*\{[^}]*\}\s*\}?/.test(css), "keyframes");
assert(!/skeleton-pulse/.test(css), "pulse removed");
assert(/prefers-reduced-motion: reduce\) \{ \.hd-skeleton \{ animation: none; background-image: none/.test(css), "reduced motion static");
assert(/html\[data-theme="dark"\] \.hd-skeleton/.test(css), "dark tone");
console.log("skeleton-sweep ok");
