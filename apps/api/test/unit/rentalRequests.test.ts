import test from "node:test";
import assert from "node:assert/strict";
import { rentalRequestDays, RentalRequestError } from "../../src/rentalRequests.ts";
import { rentalRegisterSchema, rentalRequestCreateSchema } from "@demo/contracts";
const now = new Date("2026-11-27T23:59:59Z");
test("request dates validate real calendar dates, inclusive 30 days and one-year bounds", () => {
  assert.equal(rentalRequestDays("2026-11-27", "2026-11-27", now), 1);
  assert.equal(rentalRequestDays("2026-11-27", "2026-12-26", now), 30);
  assert.equal(rentalRequestDays("2027-11-27", "2027-11-27", now), 1);
  for (const [start, end] of [["2026-11-26", "2026-11-27"], ["2026-12-01", "2026-11-30"], ["2026-11-27", "2026-12-27"], ["2027-11-28", "2027-11-28"], ["2027-02-30", "2027-03-01"], ["2026-1-1", "2026-01-01"], ["bad", "bad"]]) {
    assert.throws(() => rentalRequestDays(start!, end!, now), (error: unknown) => error instanceof RentalRequestError && error.code === "invalid_dates");
  }
});
test("request and registration contracts reject spoofed identity, unknown fields and bad lengths", () => {
  const request = { title: "Looking for a bike", description: "A fictional city bicycle.", city: "Stockholm", startDate: "2027-01-01", endDate: "2027-01-02", requestId: "11111111-1111-4111-8111-111111111111" };
  assert.equal(rentalRequestCreateSchema.safeParse(request).success, true);
  assert.equal(rentalRequestCreateSchema.safeParse({ ...request, ownerId: "spoofed" }).success, false);
  assert.equal(rentalRequestCreateSchema.safeParse({ ...request, title: "   " }).success, false);
  const account = { name: "Fictional User", email: "DEMO@demo.example", password: "fictional-pass" };
  assert.equal(rentalRegisterSchema.parse(account).email, "demo@demo.example");
  assert.equal(rentalRegisterSchema.safeParse({ ...account, verified: true }).success, false);
  assert.equal(rentalRegisterSchema.safeParse({ ...account, password: "short" }).success, false);
});
