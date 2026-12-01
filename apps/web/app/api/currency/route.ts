import { unstable_cache } from "next/cache";
import { CURRENCY_CACHE_SECONDS, fetchCurrencyRates } from "../../../lib/currency-source";
import { parseCurrencyRates } from "../../../lib/currency";

// Cache only validated public data, never cookies, sessions, preferences or coordinates.
const getRates = unstable_cache(() => fetchCurrencyRates(), ["ecb-sek-display-rates-v1"], {
  revalidate: CURRENCY_CACHE_SECONDS,
});

export async function GET() {
  try {
    // Reject an excessively old cache entry even if background revalidation keeps failing.
    const rates = parseCurrencyRates(await getRates());
    return Response.json(rates, {
      headers: { "Cache-Control": `public, max-age=3600, s-maxage=${CURRENCY_CACHE_SECONDS}` },
    });
  } catch {
    return Response.json({ error: "Currency conversion is unavailable. Prices are shown in SEK." }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
