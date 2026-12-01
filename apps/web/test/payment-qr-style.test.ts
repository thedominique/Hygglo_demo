import test from "node:test";
import assert from "node:assert/strict";
import { LOGO_SHARE, QUIET_MODULES, inFinder, logoGeometry, paymentQrLayout, paintPaymentQr, SWISH_MARK } from "../lib/payment-qr-style";
test("layout keeps a >=4 module quiet zone inside the white card, on integer cells", () => {
  for (const n of [21, 29, 37, 45, 57]) for (const px of [280, 640]) {
    const l = paymentQrLayout(n, px);
    assert.ok(Number.isInteger(l.cell)); assert.equal(l.card, (n + 2 * QUIET_MODULES) * l.cell);
    assert.ok(l.origin - l.panel >= 4 * l.cell); assert.equal(l.size - (l.origin + n * l.cell), l.origin);
    assert.ok(l.size <= px); assert.equal(l.cardRadius, 0);
  }
});
test("finder regions are the three 7x7 corners only", () => {
  const n = 29; let c = 0; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (inFinder(x, y, n)) c++;
  assert.equal(c, 147); assert.equal(inFinder(n - 1, n - 1, n), false);
});

test("QR screen is minimal: camera icon, total under QR, no Swish logo on pay button", async () => {
  const { readFileSync } = await import("node:fs");
  const qr = readFileSync(new URL("../components/payment-qr.tsx", import.meta.url), "utf8");
  assert.match(qr, /Scan with your phone camera/);
  assert.match(qr, /data-camera-icon/);
  assert.ok(qr.indexOf("data-payment-qr") < qr.indexOf("data-payment-total"), "total below QR");
  assert.equal((qr.match(/Demo · no real money/g) ?? []).length, 1);
  assert.doesNotMatch(qr, /ProviderLogo|Not the Swish app/);
  const dialog = readFileSync(new URL("../components/checkout-dialog.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(dialog, /ProviderLogo/);
});

test("plain black square modules on white; Swish mark in a white circle at 25% of the QR width", () => {
  const n = 29, l = paymentQrLayout(n, 640), g = logoGeometry(l); const calls: string[] = [];
  const ctx: any = { fillStyle: "", fillRect(x: number, y: number, w: number, h: number) { calls.push(`${this.fillStyle}:${w}x${h}`); }, beginPath() {}, arc(_x: number, _y: number, r: number) { calls.push(`arc:${r}`); }, fill() { calls.push(`fill:${this.fillStyle}`); }, drawImage(_i: unknown, x: number, y: number, w: number, h: number) { calls.push(`img:${x},${y},${w},${h}`); } };
  paintPaymentQr(ctx, (x, y) => x === y, l, {} as CanvasImageSource);
  assert.equal(calls[0], `#ffffff:${l.size}x${l.size}`);
  assert.equal(calls.filter(c => c === `#000000:${l.cell}x${l.cell}`).length, n);
  assert.ok(!calls.some(c => /#[0-9a-f]{6}:/.test(c) && !c.startsWith("#ffffff") && !c.startsWith("#000000")), "only black and white");
  assert.equal(g.d, LOGO_SHARE * n * l.cell); assert.equal(LOGO_SHARE, 0.25);
  assert.ok(calls.includes(`arc:${g.r}`) && calls.includes("fill:#ffffff"));
  // mark keeps the official aspect and its corners stay inside the white circle
  assert.ok(Math.abs(g.markW / g.markH - SWISH_MARK.width / SWISH_MARK.height) < 1e-9);
  assert.ok(Math.hypot(g.markW / 2, g.markH / 2) < g.r);
  assert.ok(calls.some(c => c.startsWith("img:")));
});
