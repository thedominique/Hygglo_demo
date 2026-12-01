import { test } from "node:test";
import assert from "node:assert/strict";
import { bookingCreateSchema, bookingPaymentChallengeSchema, bookingPaymentChallengeInspectSchema, bookingPaymentChallengeResolveSchema } from "@demo/contracts";
import { challengeStatus } from "../../src/bookingPaymentChallenges.ts";

const create = { listingId: "11111111-1111-4111-8111-111111111111", requestId: "22222222-2222-4222-8222-222222222222", startDate: "2026-12-01", endDate: "2026-12-01" };
test("QR contract is opt-in, refuses creation outcome and never accepts phone/PII fields", () => {
  assert.equal(bookingCreateSchema.parse(create).paymentFlow, undefined);
  assert.equal(bookingCreateSchema.parse({ ...create, paymentFlow: "qr" }).paymentFlow, "qr");
  assert.equal(bookingCreateSchema.safeParse({ ...create, paymentFlow: "qr", paymentScenario: "success" }).success, false);
  assert.equal(bookingCreateSchema.safeParse({ ...create, phone: "0701234567" }).success, false);
  assert.equal(bookingCreateSchema.safeParse({ ...create, paymentFlow: "direct" }).success, false);
});
test("anonymous challenge bodies are strict and require high entropy fixed-form tokens and explicit resolve choice", () => {
  const token = "a".repeat(64);
  assert.equal(bookingPaymentChallengeInspectSchema.safeParse({ token }).success, true);
  assert.equal(bookingPaymentChallengeResolveSchema.safeParse({ token, scenario: "error" }).success, true);
  for (const body of [{ token }, { token, scenario: "paid" }, { token: "short", scenario: "success" }, { token, scenario: "success", phone: "0701234567" }])
    assert.equal(bookingPaymentChallengeResolveSchema.safeParse(body).success, false);
  const value = { amountOre: 15000, expiresAt: "2026-12-01T00:00:00.000Z", status: "waiting", scenario: null };
  assert.equal(bookingPaymentChallengeSchema.safeParse(value).success, true);
  assert.equal(bookingPaymentChallengeSchema.safeParse({ ...value, bookingId: create.listingId }).success, false);
});
test("challenge status never equates explicit success selection with paid or owner approval", () => {
  const status = (state: string, payment: string, choice: "success" | "error" | null = null) => challengeStatus({ status: state, payment_status: payment, payment_choice: choice });
  assert.equal(status("pending_payment", "pending"), "waiting");
  assert.equal(status("pending_payment", "pending", "success"), "processing");
  assert.equal(status("pending_payment", "unknown", "success"), "unknown");
  assert.equal(status("pending_approval", "paid", "success"), "paid");
  assert.equal(status("payment_failed", "failed", "error"), "failed");
  assert.equal(status("expired", "not_paid"), "expired");
  assert.equal(status("cancelled", "refunded", "success"), "cancelled");
});
