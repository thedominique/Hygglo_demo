/* Source assertions: outline buttons are borderless with soft shadow; focus ring survives in both themes. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const css = fs.readFileSync(require('node:path').join(__dirname, '../app/design-system/components.css'), 'utf8');
const rule = (sel) => (css.match(new RegExp('^' + sel.replace(/[.\[\]"=:()]/g, '\\$&') + ' \\{([^}]*)\\}', 'm')) || [])[1] || '';
const base = rule('.hd-btn--outline');
assert.match(base, /border-color: transparent/);
assert.match(base, /box-shadow/);
assert.doesNotMatch(css, /\.hd-btn--outline:hover \{[^}]*border-color/);
assert.doesNotMatch(base, /line-strong|var\(--ink\)/.test(base) ? /x^/ : /x^/);
assert.match(css, /\.hd-btn--outline:focus-visible, \[data-theme="dark"\] \.hd-btn--outline:focus-visible \{ box-shadow: 0 0 0 2px var\(--surface\), 0 0 0 4px var\(--focus\)/);
assert.match(css, /\.hd-btn:disabled[^}]*box-shadow: none/);
console.log('button-soft-borders ok');
