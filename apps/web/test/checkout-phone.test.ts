import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isPhoneDevice, readPhoneSignals } from "../components/use-checkout-phone";
import { visibleDelta } from "../components/keep-input-visible";

registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  return nextLoad(url, context);
} });
const { CheckoutMethod } = await import("../components/checkout-method");
const noop = () => undefined;
const render = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(CheckoutMethod, { selected: "swish", onSelect: noop, balanceOre: null, totalOre: 30000, mobile: "", onMobile: noop, ...props }));

test("phone detection: coarse, no hover, phone-size in either orientation", () => {
  assert.equal(isPhoneDevice({ coarse: true, noHover: true, shortSide: 390 }), true);
  assert.equal(isPhoneDevice({ coarse: true, noHover: true, shortSide: 390 }), isPhoneDevice({ coarse: true, noHover: true, shortSide: Math.min(844, 390) }));
  assert.equal(isPhoneDevice({ coarse: false, noHover: false, shortSide: 390 }), false, "narrow desktop with mouse");
  assert.equal(isPhoneDevice({ coarse: true, noHover: true, shortSide: 820 }), false, "tablet");
  assert.equal(isPhoneDevice({ coarse: true, noHover: false, shortSide: 390 }), false);
  assert.equal(isPhoneDevice({ coarse: true, noHover: true, shortSide: 0 }), false);
});
test("readPhoneSignals uses screen short side, not window width", () => {
  const w = { matchMedia: (q: string) => ({ matches: true, q }), screen: { width: 844, height: 390 } } as unknown as Window;
  assert.deepEqual(readPhoneSignals(w), { coarse: true, noHover: true, shortSide: 390 });
});
test("phone field is absent by default and for desktop; never blocks", () => {
  assert.doesNotMatch(render({}), /demo-mobile/);
  assert.doesNotMatch(render({ showPhone: false }), /Demo mobile number/);
});
test("phone shows numeric tel field for Swish and wallet remainder only", () => {
  const html = render({ showPhone: true });
  assert.match(html, /type="tel"/); assert.match(html, /inputMode="numeric"|inputmode="numeric"/i);
  assert.match(render({ showPhone: true, selected: "wallet", balanceOre: 10000 }), /name="demo-mobile"[^>]*/);
  assert.match(render({ showPhone: true, selected: "wallet", balanceOre: 10000 }), /data-open="true"/);
  assert.match(render({ showPhone: true, selected: "wallet", balanceOre: 90000 }), /data-open="false"/);
  assert.match(render({ showPhone: true, selected: "wallet", balanceOre: 90000 }), /<input[^>]*name="demo-mobile"[^>]*disabled=""|<input[^>]*disabled=""[^>]*name="demo-mobile"/);
});
test("BankID option stays when the phone field is hidden", () => {
  assert.match(render({ showPhone: false, bankidTestAvailable: true, onBankidTest: noop }), /name="bankid-test"/);
});
test("visibleDelta scrolls only when clipped, with margin", () => {
  assert.equal(visibleDelta({ top: 100, bottom: 150 }, { top: 0, bottom: 400 }, 16), 0);
  assert.equal(visibleDelta({ top: 300, bottom: 360 }, { top: 0, bottom: 300 }, 16), 76);
  assert.equal(visibleDelta({ top: -20, bottom: 30 }, { top: 0, bottom: 300 }, 16), -36);
});
