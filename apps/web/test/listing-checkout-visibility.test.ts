import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { showWalletUsedRow, walletVisibility } from "../components/listing-checkout-visibility";

test("zero balance hides wallet controls", () => {
  assert.deepEqual(walletVisibility(true, 0, null, false), { showCheckbox: false, showContribution: false, showRetry: false });
});
test("positive balance shows checkbox; contribution only when opted in", () => {
  assert.deepEqual(walletVisibility(true, 500, null, false), { showCheckbox: true, showContribution: false, showRetry: false });
  assert.equal(walletVisibility(true, 500, null, true).showContribution, true);
});
test("unknown balance is not zero: no checkbox, retry offered", () => {
  assert.deepEqual(walletVisibility(true, null, null, false), { showCheckbox: false, showContribution: false, showRetry: true });
});
test("saved request with wallet amount stays visible even if balance changed to 0", () => {
  const v = walletVisibility(true, 0, 300, true);
  assert.equal(v.showCheckbox, true); assert.equal(v.showContribution, true);
});
test("confirmation wallet row only when > 0", () => {
  assert.equal(showWalletUsedRow(0), false); assert.equal(showWalletUsedRow(1), true);
});
test("checkboxes do not inherit full-width text-input styling; checkout has no canonical jargon", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.ok(css.includes('input:not([type="checkbox"]):not([type="radio"]), select'));
  assert.match(css, /input\[type="checkbox"\][^{]*\{[^}]*width: 18px;[^}]*min-height: 0;/);
  const checkout = readFileSync(new URL("../components/listing-booking.tsx", import.meta.url), "utf8");
  assert.ok(!checkout.includes("Canonical rental total"));
});
