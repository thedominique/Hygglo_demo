import assert from "node:assert/strict";
import test from "node:test";
import { checkoutCancelRequest } from "../components/checkout-cancel-request";
import { MarketApiError } from "../lib/market-client";

test("cancellation timeout aborts hanging fetch and preserves an uncertain outcome", async () => {
  const original = globalThis.fetch; let signal: AbortSignal | null | undefined;
  globalThis.fetch = async (_url, init) => { signal = init?.signal; return new Promise<Response>(() => {}); };
  try {
    await assert.rejects(checkoutCancelRequest("/bookings/id/cancel-payment", { method: "POST" }, 15), (error: unknown) => error instanceof MarketApiError && error.status === 0 && error.code === "cancellation_timeout");
    assert.equal(signal?.aborted, true);
  } finally { globalThis.fetch = original; }
});

test("deadline includes a stalled response body, not just headers", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ json: () => new Promise(() => {}) }) as unknown as Response;
  try { await assert.rejects(checkoutCancelRequest("/bookings/id", {}, 15), /timed out/); }
  finally { globalThis.fetch = original; }
});

test("successful and definitive failed cancellation responses retain server semantics", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ status: "cancelled" });
    assert.deepEqual(await checkoutCancelRequest("/bookings/id/cancel-payment", { method: "POST" }, 100), { status: "cancelled" });
    globalThis.fetch = async () => Response.json({ error: { code: "payment_completed", message: "Already paid" } }, { status: 409 });
    await assert.rejects(checkoutCancelRequest("/bookings/id/cancel-payment", { method: "POST" }, 100), (error: unknown) => error instanceof MarketApiError && error.status === 409 && error.code === "payment_completed");
  } finally { globalThis.fetch = original; }
});
