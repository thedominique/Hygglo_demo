export const CURRENCIES = ["SEK", "USD", "GBP", "EUR", "NOK"] as const;
export type Currency = (typeof CURRENCIES)[number];
export const CURRENCY_NAMES: Record<Currency, string> = {
  SEK: "Swedish kronor", USD: "US dollars", GBP: "British pounds", EUR: "Euros", NOK: "Norwegian kroner",
};
export type CurrencyRates = { base: "SEK"; date: string; rates: Record<Currency, number> };
export const CURRENCY_PREFERENCE_KEY = "dominique-display-currency";

export function isCurrency(value: unknown): value is Currency {
  return typeof value === "string" && CURRENCIES.includes(value as Currency);
}

/** Validate both upstream and browser payloads; a published date is not a fetch timestamp. */
export function parseCurrencyRates(value: unknown, now = new Date()): CurrencyRates {
  if (!value || typeof value !== "object") throw new Error("Currency rates unavailable");
  const data = value as Record<string, unknown>;
  if (data.base !== "SEK" || typeof data.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.date)) {
    throw new Error("Currency rates unavailable");
  }
  const date = new Date(`${data.date}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== data.date || data.date > now.toISOString().slice(0, 10)) {
    throw new Error("Currency rates unavailable");
  }
  // ECB rates may legitimately be from the last business day, including holiday closures.
  if (now.getTime() - date.getTime() > 10 * 86_400_000) throw new Error("Currency rates are too old");
  if (!data.rates || typeof data.rates !== "object") throw new Error("Currency rates unavailable");
  const raw = data.rates as Record<string, unknown>;
  const rates: Record<Currency, number> = { SEK: 1, USD: 0, GBP: 0, EUR: 0, NOK: 0 };
  for (const code of CURRENCIES) {
    if (code === "SEK") continue;
    const rate = raw[code];
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) throw new Error("Currency rates unavailable");
    rates[code] = rate;
  }
  if (raw.SEK !== undefined && raw.SEK !== 1) throw new Error("Currency rates unavailable");
  return { base: "SEK", date: data.date, rates };
}

/** Convert the canonical SEK amount once, then let Intl round for the display currency. */
export function formatCurrency(amountSek: number, currency: Currency = "SEK", rates?: CurrencyRates | null): string {
  if (!Number.isFinite(amountSek)) throw new Error("Invalid SEK amount");
  const effective = currency === "SEK" || !rates ? "SEK" : currency;
  const amount = amountSek * (effective === "SEK" ? 1 : rates!.rates[effective]);
  const displayAmount = Number(amount.toPrecision(15));
  return new Intl.NumberFormat("en-GB", {
    style: "currency", currency: effective, currencyDisplay: "code",
    minimumFractionDigits: Number.isInteger(Math.round(displayAmount * 100) / 100) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(displayAmount);
}
