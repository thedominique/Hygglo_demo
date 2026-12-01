import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CurrencyProvider, useCurrency } from "../components/currency-provider";
import { LocationProvider, useLocation } from "../components/location-provider";
import { Price } from "../components/currency-price";

function Probe() {
  const currency = useCurrency(), location = useLocation();
  assert.equal(currency.currency, "SEK");
  assert.equal(currency.selectedCurrency, "SEK");
  assert.equal(currency.isManual, false);
  assert.equal(location.status, "idle");
  assert.equal(location.coords, null);
  assert.equal(location.error, null);
  return createElement(Price, { amountSek: 150, suffix: " / day", className: "price" });
}

test("SSR defaults to SEK with idle shared location; mounting does not request permission", () => {
  const html = renderToStaticMarkup(createElement(LocationProvider, {
    children: createElement(CurrencyProvider, { children: createElement(Probe) }),
  }));
  assert.match(html, /SEK 150<span class="hd-muted"> \/ day<\/span>/);
  assert.match(html, /class="price"/);
  assert.doesNotMatch(html, /Indicative conversion/);
});
