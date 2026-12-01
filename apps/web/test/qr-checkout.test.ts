import test from "node:test";
import assert from "node:assert/strict";
import { cleanDemoMobile, validDemoMobile, simulatorUrl, walletContribution } from "../lib/qr-checkout";

test("demo phone accepts Swedish digit-only forms, never exponent notation", () => {
  for (const value of ["0701234567", "46701234567"]) assert.equal(validDemoMobile(value), true);
  for (const value of ["", "07123", "07012345678", "+46701234567", "07e1234567", "070123456.7", "467012345678"]) assert.equal(validDemoMobile(value), false);
  assert.equal(cleanDemoMobile("+46 70-123 45 67"), "46701234567");
  assert.equal(cleanDemoMobile("070e1234567"), "");
  assert.equal(cleanDemoMobile("phone0701234567"), "");
});
test("wallet is explicitly selected and capped; Swish pays only the shortfall", () => {
  for (const [balance, expected] of [[0, 0], [1, 1], [10000, 10000], [27000, 27000], [50000, 27000]]) {
    const wallet = walletContribution(27000, balance, true);
    assert.equal(wallet, expected);
    assert.equal(wallet + (27000 - wallet), 27000);
    assert.equal(walletContribution(27000, balance, false), 0);
  }
  assert.equal(walletContribution(27000, -1, true), 0);
});
test("scannable URL is same-origin HTTPS with token only in fragment", () => {
  const token = "a".repeat(43);
  const url = new URL(simulatorUrl("https://demo.example", token));
  assert.equal(url.pathname, "/pay"); assert.equal(url.search, ""); assert.equal(url.hash, `#token=${token}`);
  assert.throws(() => simulatorUrl("http://remote.example", token));
  assert.doesNotThrow(() => simulatorUrl("http://127.0.0.1:4960", token));
  assert.throws(() => simulatorUrl("https://demo.example", "invalid/token"));
});
