import assert from "node:assert/strict";
import { test } from "node:test";
import { DEMO_ACCOUNTS, errorMessage, formatDateRange, formatSek, uuidParam } from "../components/account-format";
import { safeReturnTo } from "../lib/market-client";

test("safeReturnTo accepts only local paths", () => {
  assert.equal(safeReturnTo("/messages?conversation=1"), "/messages?conversation=1");
  for (const bad of ["//evil.example", "https://evil.example", "/\\evil", "javascript:1", undefined, ""]) assert.equal(safeReturnTo(bad), "/account");
});
test("uuidParam validates", () => {
  assert.equal(uuidParam("nope"), null);
  assert.equal(uuidParam(["3f2b8c1e-5d6a-4b7c-8d9e-0a1b2c3d4e5f"]), "3f2b8c1e-5d6a-4b7c-8d9e-0a1b2c3d4e5f");
});
test("formatting and errors", () => {
  assert.equal(formatDateRange("2026-12-01", "2026-12-01"), "2026-12-01");
  assert.equal(formatDateRange("2026-12-01", "2026-12-03"), "2026-12-01 to 2026-12-03");
  assert.match(errorMessage({ status: 401 }), /Sign in again/);
  assert.equal(DEMO_ACCOUNTS.length, 5);
  assert.equal(formatSek(150), "SEK\u00a0150");
  assert.equal(formatSek(1.05), "SEK\u00a01.05");
});
