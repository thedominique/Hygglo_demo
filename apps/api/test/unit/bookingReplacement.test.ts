import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { bookingCreateSchema, bookingReplacementSchema } from "@demo/contracts";

test("normal booking accepts an optional positive safe reviewed total without changing old-client defaults", () => {
  const body = { requestId: randomUUID(), listingId: randomUUID(), startDate: "2026-12-01", endDate: "2026-12-02" };
  const legacy = bookingCreateSchema.parse(body);
  assert.equal(legacy.expectedTotalOre, undefined); assert.equal(legacy.useBalance, false);
  for (const expectedTotalOre of [1, 30000, Number.MAX_SAFE_INTEGER])
    assert.equal(bookingCreateSchema.parse({ ...body, expectedTotalOre }).expectedTotalOre, expectedTotalOre);
  for (const expectedTotalOre of [0, -1, 1.5, "30000", null, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN])
    assert.equal(bookingCreateSchema.safeParse({ ...body, expectedTotalOre }).success, false);
});

test("replacement is a strict nested normalized full request with a positive safe quote", () => {
  const body = { request: { requestId: randomUUID(), listingId: randomUUID(), startDate: "2026-12-01", endDate: "2026-12-02", note: "  updated  " }, expectedTotalOre: 30000 };
  assert.equal(bookingReplacementSchema.parse(body).request.note, "updated");
  for (const invalid of [{ ...body, unknown: true }, { ...body, request: { ...body.request, status: "confirmed" } }, { ...body, expectedTotalOre: 0 }, { ...body, expectedTotalOre: Number.MAX_SAFE_INTEGER + 1 }, { ...body, request: { ...body.request, useBalance: true } }, { ...body, request: { ...body.request, startDate: "2026-02-30" } }])
    assert.equal(bookingReplacementSchema.safeParse(invalid).success, false);
});
