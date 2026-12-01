import assert from "node:assert/strict";
import test from "node:test";
import { canCancel, canDecide, isPending, paymentLabel, statusLabel, formatOre, walletSignature } from "../lib/booking-ui";

const base = { status: "pending_approval", paymentStatus: "paid", renter: { id: "r", name: "R" }, owner: { id: "o", name: "O" }, ownerCredited: false, walletAppliedOre: 0, swishAmountOre: 100, walletReturnedOre: 0 } as never;
test("only owner decides, only renter cancels pending", () => {
  assert.equal(canDecide(base, "o"), true); assert.equal(canDecide(base, "r"), false);
  assert.equal(canCancel(base, "r"), true); assert.equal(canCancel(base, "o"), false);
  const c = { ...(base as object), status: "confirmed" } as never;
  assert.equal(canDecide(c, "o"), false); assert.equal(canCancel(c, "r"), false);
});
test("labels", () => {
  assert.equal(statusLabel({ status: "pending_approval" }), "Pending approval");
  assert.equal(paymentLabel({ ...(base as object), status: "declined", walletReturnedOre: 5 } as never), "Returned to demo wallet");
  assert.equal(isPending({ status: "confirmed" }), false);
  assert.equal(formatOre(12345), "SEK\u00a0123.45");
  assert.equal(formatOre(10000), "SEK\u00a0100");
  assert.equal(formatOre(1010), "SEK\u00a010.10");
});
test("payment labels reflect wallet/Swish split and returns", () => {
  const v = (o: object) => ({ ...(base as object), ...o }) as never;
  assert.equal(paymentLabel(v({ paymentStatus: "paid", walletAppliedOre: 100, swishAmountOre: 0 })), "Paid with demo wallet");
  assert.equal(paymentLabel(v({ paymentStatus: "paid", walletAppliedOre: 0, swishAmountOre: 100 })), "Paid with Swish test");
  assert.equal(paymentLabel(v({ paymentStatus: "paid", walletAppliedOre: 40, swishAmountOre: 60 })), "Paid with demo wallet and Swish test");
  assert.equal(paymentLabel(v({ paymentStatus: "credited", walletAppliedOre: 0, swishAmountOre: 0 })), "Returned to demo wallet");
  assert.equal(paymentLabel(v({ status: "expired", walletReturnedOre: 5 })), "Returned to demo wallet");
  assert.equal(paymentLabel(v({ status: "cancelled", walletReturnedOre: 0 })), "Not charged");
});
test("walletSignature changes on wallet-relevant change", () => {
  const b = { ...(base as object), id: "1" } as never;
  assert.equal(walletSignature([b]), walletSignature([b]));
  assert.notEqual(walletSignature([b]), walletSignature([{ ...(b as object), ownerCredited: true } as never]));
  assert.notEqual(walletSignature([]), walletSignature([b]));
});

import { canComplete, pendingEarningsOre, refundLines, ownerNote } from "../lib/booking-ui";
const np = { ...(base as object), financialPolicyVersion: "original-source-v1", status: "confirmed", ownerEarningsStatus: "pending", pricing: { ownerNetOre: 8000 } } as never;
const nv = (o: object) => ({ ...(np as object), ...o }) as never;
test("canComplete gates on policy, owner, status, payment and earnings", () => {
  assert.equal(canComplete(np, "o"), true);
  assert.equal(canComplete(np, "r"), false);
  assert.equal(canComplete(nv({ financialPolicyVersion: "legacy-v1" }), "o"), false);
  assert.equal(canComplete(nv({ financialPolicyVersion: undefined }), "o"), false);
  assert.equal(canComplete(nv({ status: "pending_approval" }), "o"), false);
  assert.equal(canComplete(nv({ paymentStatus: "credited" }), "o"), false);
  assert.equal(canComplete(nv({ ownerCredited: true }), "o"), false);
  assert.equal(canComplete(nv({ ownerEarningsStatus: "available" }), "o"), false);
});
test("refund labels separate simulated original refund from wallet restore", () => {
  const d = (o: object) => nv({ status: "declined", paymentStatus: "refunded", ...o });
  assert.deepEqual(refundLines(d({ originalRefundOre: 600, walletReturnedOre: 400 })), [
    "Original payment refund SIMULATED SEK\u00a06 (fictional Swish test, no real money moves)", "Restored to demo wallet SEK\u00a04"]);
  assert.equal(paymentLabel(d({ originalRefundOre: 600, walletReturnedOre: 400 })), "Original-source refund (simulated) and wallet restored");
  assert.equal(paymentLabel(d({ originalRefundOre: 600, walletReturnedOre: 0 })), "Original-source refund (simulated)");
  assert.equal(paymentLabel(d({ originalRefundOre: 0, walletReturnedOre: 400 })), "Restored to demo wallet");
  assert.deepEqual(refundLines(nv({ status: "declined", financialPolicyVersion: "legacy-v1", walletReturnedOre: 5 })), []);
});
test("pending earnings sum excludes other users, legacy and non-pending, uses persisted net", () => {
  const list = [np, nv({ pricing: { ownerNetOre: 1234 } }), nv({ owner: { id: "x", name: "X" } }), nv({ financialPolicyVersion: "legacy-v1" }),
    nv({ status: "payment_failed", paymentStatus: "failed" }), nv({ ownerEarningsStatus: "available", ownerCredited: true }), nv({ pricing: undefined })];
  assert.equal(pendingEarningsOre(list, "o"), 9234);
});
test("owner note for new policy does not promise instant credit", () => {
  assert.doesNotMatch(ownerNote(nv({ status: "pending_approval" }), "o")!, /credit your demo wallet/);
  assert.match(ownerNote(np, "o")!, /pending/);
});
test("overlap copy: owner warned, declined text neutral", async () => {
  const { declinedNote, RENTER_PENDING_TIP } = await import("../lib/booking-ui");
  assert.match(ownerNote(nv({ status: "pending_approval" }), "o")!, /declines and refunds other funded requests/);
  assert.match(RENTER_PENDING_TIP, /Only owner approval reserves/);
  const d = declinedNote(nv({ status: "declined", originalRefundOre: 500 }), true);
  assert.match(d, /or another request/); assert.match(d, /reason is not recorded/); assert.match(d, /SIMULATED/);
});
