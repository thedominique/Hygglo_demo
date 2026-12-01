import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { walletPayoutCreateSchema, walletResponseSchema, WALLET_PAYOUT_MAX_ORE } from "@demo/contracts";
import { postWalletEntry } from "../../src/wallet.ts";

test("wallet contract caps only withdrawals, accepts zero and safe integer ledger balances", () => {
  assert.equal(WALLET_PAYOUT_MAX_ORE, 100000);
  const base = { requestId: randomUUID(), amountOre: 100000 };
  assert.equal(walletPayoutCreateSchema.safeParse(base).success, true);
  for (const amountOre of [0, -1, 0.5, 100001, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.equal(walletPayoutCreateSchema.safeParse({ ...base, amountOre }).success, false);
  assert.equal(walletPayoutCreateSchema.safeParse({ ...base, recipient: "not allowed" }).success, false);
  for (const balanceOre of [0, 100001, Number.MAX_SAFE_INTEGER]) assert.equal(walletResponseSchema.safeParse({ balanceOre, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 }).success, true);
});
test("ledger rejects noninteger, zero, unsafe or invalid operation before any database mutation", async () => {
  const tx = { query: async () => { throw new Error("must not access DB for invalid input"); } } as unknown as pg.PoolClient;
  const base = { userId: randomUUID(), operationKey: "booking:test:reserve", kind: "booking_reserve", amountOre: 1 };
  for (const amountOre of [0, NaN, Infinity, 0.01, Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(postWalletEntry(tx, { ...base, amountOre }), /safe integer/);
  for (const operationKey of ["", "x".repeat(201)]) await assert.rejects(postWalletEntry(tx, { ...base, operationKey }), /safe integer/);
  for (const kind of ["", "x".repeat(81)]) await assert.rejects(postWalletEntry(tx, { ...base, kind }), /safe integer/);
});
