import { MarketApiError, marketRequest } from "../lib/market-client";

/** Bound each cancellation leg, including a stalled response body. Aborting only
 * stops waiting locally: it never proves that the server cancelled a payment. */
export async function checkoutCancelRequest(path: string, options: RequestInit, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      marketRequest(path, { ...options, signal: controller.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new MarketApiError(0, "cancellation_timeout", "Cancellation check timed out. The payment result is still unconfirmed."));
          controller.abort();
        }, timeoutMs);
      }),
    ]);
  } finally { clearTimeout(timer); }
}
