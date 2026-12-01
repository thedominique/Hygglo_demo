import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCurrency, parseCurrencyRates } from "../lib/currency";
import { CURRENCY_SOURCE_URL, fetchCurrencyRates } from "../lib/currency-source";

const now = new Date("2026-11-29T12:00:00Z");
// Deliberately synthetic rates for arithmetic tests, not fallback or production data.
const payload = { base: "SEK", date: "2026-11-27", rates: { USD: 0.1, GBP: 0.075, EUR: 0.09, NOK: 1.05 } };

test("currency source uses the fixed published SEK endpoint, timeout and no redirect", async () => {
  const result = await fetchCurrencyRates(async (url, init) => {
    assert.equal(url, CURRENCY_SOURCE_URL);
    assert.equal(new URL(url).searchParams.get("base"), "SEK");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal instanceof AbortSignal);
    return Response.json(payload);
  }, now);
  assert.equal(result.rates.SEK, 1);
  assert.equal(result.date, "2026-11-27", "weekend keeps the published business date");
});

test("conversion rounds only the final canonical SEK amount", () => {
  const rates = parseCurrencyRates(payload, now);
  assert.equal(formatCurrency(101, "USD", rates), "USD\u00a010.10");
  assert.equal(formatCurrency(3 * 101, "GBP", rates), "GBP\u00a022.73");
  assert.notEqual(formatCurrency(3 * 101, "GBP", rates), "GBP\u00a022.74");
  assert.equal(formatCurrency(101, "NOK", rates), "NOK\u00a0106.05");
  assert.equal(formatCurrency(101, "EUR", rates), "EUR\u00a09.09");
  assert.equal(formatCurrency(101, "USD", null), "SEK\u00a0101");
  assert.equal(formatCurrency(420), "SEK\u00a0420");
  assert.equal(formatCurrency(0), "SEK\u00a00");
  assert.equal(formatCurrency(1.05), "SEK\u00a01.05");
  assert.equal(formatCurrency(1.1), "SEK\u00a01.10");
  assert.equal(formatCurrency(1000), "SEK\u00a01,000");
});

test("schema rejects wrong base, invalid/missing/future/stale dates and bad rates", () => {
  for (const patch of [
    { base: "EUR" }, { date: "2026-11-30" }, { date: "2026-02-30" }, { date: "2026-11-01" },
    { date: undefined }, { rates: { ...payload.rates, USD: 0 } }, { rates: { ...payload.rates, NOK: -1 } },
    { rates: { ...payload.rates, GBP: "0.075" } }, { rates: { ...payload.rates, EUR: Infinity } },
    { rates: { USD: 0.1 } }, { rates: { ...payload.rates, SEK: 9 } },
  ]) assert.throws(() => parseCurrencyRates({ ...payload, ...patch }, now));
});

test("source never fabricates rates after HTTP, malformed payload or transport failure", async () => {
  for (const fetcher of [
    async () => new Response("down", { status: 503 }),
    async () => Response.json({ ...payload, base: "USD" }),
    async () => new Response("not JSON"),
    async () => { throw new DOMException("Timed out", "TimeoutError"); },
  ]) await assert.rejects(fetchCurrencyRates(fetcher, now));
});
