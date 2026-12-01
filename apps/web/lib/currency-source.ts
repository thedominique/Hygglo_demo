import { parseCurrencyRates, type CurrencyRates } from "./currency";

// Frankfurter v1 remains available indefinitely and publishes ECB reference rates.
// https://frankfurter.dev/ (v1 documentation). No user input or coordinates go upstream.
export const CURRENCY_SOURCE_URL = "https://api.frankfurter.dev/v1/latest?base=SEK&symbols=USD,GBP,EUR,NOK";
export const CURRENCY_CACHE_SECONDS = 86_400;
export const CURRENCY_TIMEOUT_MS = 4_000;
export type CurrencyFetch = (input: string, init: RequestInit) => Promise<Response>;

export async function fetchCurrencyRates(fetcher: CurrencyFetch = fetch, now = new Date()): Promise<CurrencyRates> {
  const response = await fetcher(CURRENCY_SOURCE_URL, {
    cache: "no-store",
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(CURRENCY_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("Currency rates unavailable");
  return parseCurrencyRates(await response.json(), now);
}
