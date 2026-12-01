import test from "node:test";
import assert from "node:assert/strict";
import { cachedPaymentQr, clearPaymentQrSession, forgetPaymentQr, setPaymentQrUser } from "../lib/payment-qr-cache";
import type { MintedPaymentChallenge } from "../lib/payment-challenge";
const challenge = { token: "a".repeat(64), amountOre: 100, expiresAt: "2030-01-01T00:00:00.000Z", status: "waiting", scenario: null } as MintedPaymentChallenge;
test("StrictMode and reopening share a mint; explicit refresh and same-account session rotation invalidate it", async () => {
  clearPaymentQrSession(); setPaymentQrUser("renter");
  let calls = 0; const load = async () => { calls++; return challenge; };
  const first = cachedPaymentQr("renter", "booking", load);
  assert.equal(cachedPaymentQr("renter", "booking", load), first); await first; assert.equal(calls, 1);
  forgetPaymentQr("renter", "booking"); await cachedPaymentQr("renter", "booking", load); assert.equal(calls, 2);
  // SessionProvider clears at begin() even while checkout is unmounted and the next user has the same id.
  clearPaymentQrSession(); setPaymentQrUser("renter"); await cachedPaymentQr("renter", "booking", load); assert.equal(calls, 3);
  setPaymentQrUser("other"); await cachedPaymentQr("other", "booking", load); assert.equal(calls, 4);
  clearPaymentQrSession();
});
test("failed mint is not retried on rerender/reopen without an explicit user retry", async () => {
  clearPaymentQrSession(); let calls = 0;
  const load = async (): Promise<MintedPaymentChallenge> => { calls++; throw new Error("fixture unavailable"); };
  await assert.rejects(cachedPaymentQr("renter", "booking", load));
  await assert.rejects(cachedPaymentQr("renter", "booking", load)); assert.equal(calls, 1);
  clearPaymentQrSession();
});
