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
const { PhonePayment } = await import("../components/phone-payment");
const source = readFileSync(new URL("../components/phone-payment.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../components/phone-payment.module.css", import.meta.url), "utf8");

test("phone sheet first paint: Pay heading, demo branding, labels, no amount before load", () => {
  const html = renderToStaticMarkup(createElement(PhonePayment));
  assert.match(html, /<h1[^>]*>Pay<\/h1>/);
  assert.match(html, /aria-label="Demo payment simulator"/);
  assert.match(html, /Demo only · No money moves/);
  for (const label of ["Recipient", "Amount", "Message"]) assert.match(html, new RegExp(`<dt>${label}</dt>`));
  assert.match(html, /Dominique demo/); assert.match(html, /Demo rental payment/);
  assert.match(html, /data-amount-placeholder/, "reserved amount slot while the link is read");
  assert.doesNotMatch(html, /\d\s*kr|SEK|Unavailable/, "no amount, fake or otherwise, before the server state loads");
  assert.match(html, /data-actions-placeholder[^>]*aria-hidden="true"|aria-hidden="true"[^>]*data-actions-placeholder/, "action space reserved, not fake buttons");
  assert.doesNotMatch(html, /<button/, "no actionable button before a verified waiting state");
  assert.match(html, /src="\/integrations\/swish-primary-light\.svg"/); assert.match(html, /srcSet="\/integrations\/swish-primary-dark\.svg"/);
  assert.doesNotMatch(html, /BankID logo|bankid\.svg|Official Merchant Swish Simulator/i);
});

test("phone sheet keeps exact functional names and server-only amount", () => {
  for (const name of ["Successful payment", "Failed payment", "Check again", "Retry successful payment", "Retry failed payment",
    "<h2>Test payment verified</h2>", "<h2>Test payment unsuccessful</h2>", "\"Demo link expired\"", "\"Request closed\"", "\"Payment outcome unknown\"", "\"Verifying test payment…\""]) assert.ok(source.includes(name), name);
  const calls = source.match(/formatSek\([^)]*\)/g) ?? []; assert.ok(calls.length >= 1); assert.deepEqual([...new Set(calls)], ["formatSek(state.amountOre)"], "amount is only ever the server amount");
  assert.doesNotMatch(source, /SJ|Betala|Avbryt|Trevlig|renterName|listingTitle|phone(Number)?:/);
  assert.ok(source.includes('role="status" aria-live="polite"')); assert.ok(source.includes('role="alert"'));
});

test("phone sheet CSS: reduced motion, safe areas, no fixed-height clipping", () => {
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*animation: none/);
  assert.match(css, /env\(safe-area-inset-bottom\)/); assert.match(css, /min-height: 100dvh/);
  assert.doesNotMatch(css.replace(/(\.hero \{[^}]*?)overflow: hidden;/, "$1"), /overflow:\s*hidden|(?<!-)height:\s*100dvh|position:\s*fixed/);
});

test("phone paid header: no idle particles, tap bursts only from the pointer, bounded and clipped", () => {
  assert.doesNotMatch(source, /Sparkles|payment-status-visual/, "phone drops the looping laptop sparkles");
  assert.match(source, /<div className=\{styles\.hero\} data-phone-tap-hero \{\.\.\.taps\.handlers\}>\s*\{taps\.layer\}/);
  assert.equal((source.match(/taps\.layer/g) ?? []).length, 1, "only the paid hero, never processing/failed");
  assert.match(source, /className=\{styles\.taps\} aria-hidden="true"/);
  assert.match(source, /e\.clientX - rect\.left/); assert.match(source, /e\.clientY - rect\.top/);
  assert.match(source, /Math\.hypot\([^)]*\) > TAP_SLOP/, "drags and scrolls are not taps");
  assert.match(source, /onPointerCancel: cancel/); assert.doesNotMatch(source, /preventDefault|touch-action/, "never blocks gestures");
  assert.match(source, /slice\(-\(MAX_BURSTS - 1\)\)/); assert.match(source, /forEach\(clearTimeout\)/);
  assert.match(source, /prefers-reduced-motion: reduce\)"\)\.matches\) return/);
  assert.match(css, /\.hero \{[^}]*position: relative;[^}]*overflow: hidden;/);
  assert.match(css, /\.taps \{[^}]*pointer-events: none;/);
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*\.taps \{ display: none; \}/);
  const visual = readFileSync(new URL("../components/payment-status-visual.tsx", import.meta.url), "utf8");
  assert.match(visual, /export function Sparkles\(\)/, "laptop sparkles untouched");
});

test("phone paid receipt: boxed card with demo identity and server amount, dark-surface Swish mark, no invented date", () => {
  assert.match(source, /data-receipt-card>\s*<p className=\{styles\.receiptName\}>Dominique demo<\/p>[\s\S]*?data-amount>\{formatSek\(state\.amountOre\)\}/);
  assert.match(source, /src="\/integrations\/swish-secondary-dark\.png"/);
  assert.doesNotMatch(source, /toLocale(Date|Time)String|new Date\(/, "no fabricated timestamp");
  assert.match(css, /\.paidMain \{[^}]*--pp-bg: #0f1420;/); assert.match(css, /\.receiptCard \{[^}]*border-radius: 12px;/);
});
