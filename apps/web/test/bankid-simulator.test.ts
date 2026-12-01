import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { canShowBankidSimulator } from "../lib/bankid-simulator";

registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  return nextLoad(url, context);
} });
const { BankidSimulator } = await import("../components/bankid-simulator");
const waiting = { amountOre: 27000, expiresAt: "2030-01-01T00:00:00.000Z", status: "waiting" as const, scenario: null };

test("ordinary demo screen only before any submitted scenario; no genuine identity can use it", () => {
  assert.equal(canShowBankidSimulator(waiting, null), true);
  assert.equal(canShowBankidSimulator(null, null), false);
  for (const scenario of ["success", "error"] as const) {
    assert.equal(canShowBankidSimulator(waiting, scenario), false);
    assert.equal(canShowBankidSimulator({ ...waiting, scenario }, null), false);
  }
  for (const status of ["processing", "unknown", "paid", "failed", "cancelled", "expired"] as const) assert.equal(canShowBankidSimulator({ ...waiting, status }, null), false);
  for (const status of ["required", "starting", "pending", "verified", "unknown", "failed", "cancelled", "expired"] as const) assert.equal(canShowBankidSimulator({ ...waiting, identity: { mode: "bankid-test", status, hint: null, expiresAt: null } }, null), false);
});

test("simulator permanently labels no identity verification, selected outcome, and two explicit actions", () => {
  for (const outcome of ["success", "error"] as const) {
    const html = renderToStaticMarkup(createElement(BankidSimulator, { outcome, onVerify() {}, onCancel() {} }));
    assert.match(html, /<h1[^>]*>BankID simulator<\/h1>/);
    assert.match(html, /Demo only · No identity check/);
    assert.match(html, /Simulated identity check/);
    assert.match(html, outcome === "success" ? /Successful payment/ : /Failed payment/);
    assert.match(html, />Simulate verification<\/button>/); assert.match(html, />Cancel and return<\/button>/);
    assert.doesNotMatch(html, /<input|<form|<img|bankid\/|identity verified|Test payment verified/i);
  }
});

test("simulator has no storage, provider calls or identity mutation and supports reduced motion", () => {
  const component = readFileSync(new URL("../components/bankid-simulator.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(component, /fetch\(|localStorage|sessionStorage|phoneRequest|identity\.status|https?:/);
  const css = readFileSync(new URL("../components/bankid-simulator.module.css", import.meta.url), "utf8");
  assert.match(css, /prefers-reduced-motion: reduce/); assert.match(css, /safe-area-inset-bottom/);
});

test("simulated identity failure: Fail verification opens a compact alert dialog with Try again / Cancel, separate from payment outcome", () => {
  for (const outcome of ["success", "error"] as const) {
    const html = renderToStaticMarkup(createElement(BankidSimulator, { outcome, onVerify() {}, onCancel() {} }));
    assert.match(html, />Fail verification<\/button>/);
    assert.match(html, /<dialog[^>]*role="alertdialog"[^>]*aria-labelledby="bankid-failure-title"[^>]*aria-describedby="bankid-failure-body"/);
    assert.doesNotMatch(html, /<dialog[^>]*\bopen\b/, "failure dialog starts closed");
    assert.match(html, /<h2 id="bankid-failure-title">Something went wrong<\/h2>/);
    assert.match(html, /Simulated verification failed\. Nothing was paid\./);
    assert.match(html, />Try again<\/button>/); assert.match(html, />Cancel<\/button>/);
    assert.match(html, outcome === "success" ? /Successful payment/ : /Failed payment/, "payment outcome choice is preserved and shown");
  }
  const component = readFileSync(new URL("../components/bankid-simulator.tsx", import.meta.url), "utf8");
  // Only the explicit verify handler may submit; fail and retry never call onVerify, and every exit is latched once.
  assert.equal(component.match(/onVerify\(\)/g)?.length, 1);
  assert.match(component, /function verify\(\) \{ if \(done\.current \|\| failed\) return; done\.current = true; onVerify\(\); \}/);
  assert.match(component, /function fail\(\) \{ if \(!done\.current\) setFailed\(true\); \}/);
  assert.doesNotMatch(component.slice(component.indexOf("function retry"), component.indexOf("return <main")), /onVerify|onCancel/);
  const css = readFileSync(new URL("../components/bankid-simulator.module.css", import.meta.url), "utf8");
  assert.match(css, /prefers-reduced-motion: reduce\)[^}]*\.dialog\[open\][^}]*animation: none/);
});

test("phone sheet shows a manual Check again only for recovery, never during ordinary polling", () => {
  const source = readFileSync(new URL("../components/phone-payment.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /Check status safely/);
  assert.match(source, /const needsRecovery = Boolean\(message\) \|\| status === "unknown" \|\| identity\?\.status === "unknown" \|\| identity\?\.hint === "retry_status";/);
  assert.match(source, /credential && !terminal && !busy && needsRecovery \?/);
  assert.match(source, /function checkAgain\(\) \{ if \(lock\.current \|\| checking \|\| phonePaymentTerminal\(latest\.current\)\) return; setChecking\(true\); resumeChecks\(\); \}/);
});
