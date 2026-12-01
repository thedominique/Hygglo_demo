import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogueQuerySchema, catalogueResponseSchema } from "@demo/contracts";

const id = "1450b79c-66a4-42a7-9a7c-e31abc4be123";
const item = { id, title: "Drill", description: "Cordless drill", category: "tools", city: "Stockholm", dailyPriceSek: 100 };
const page = { items: [item], total: 30, nextOffset: 1, cities: ["Stockholm"], nextAvailable: { [id]: "2030-02-01" }, ranking: { source: "none", completedRentals: 0 } };

test("catalogue query defaults to a bounded recommended page", () => {
  const query = catalogueQuerySchema.parse({});
  assert.equal(query.sort, "recommended"); assert.equal(query.limit, 12); assert.equal(query.offset, 0);
  assert.equal(catalogueQuerySchema.parse({ limit: "24", offset: "100", nearCity: "Malmö" }).offset, 100);
});

test("catalogue query rejects ambiguous, unbounded and identity-bearing input", () => {
  for (const query of [{ limit: "25" }, { limit: "0" }, { limit: ["12"] }, { offset: "-1" }, { offset: "1.5" }, { offset: "" }, { userId: id }, { latitude: 59 }, { nearCity: "unknown" }, { sort: "unknown" }, { q: ["drill", "tent"] }, { q: "a".repeat(101) }]) {
    assert.equal(catalogueQuerySchema.safeParse(query).success, false, JSON.stringify(query));
  }
});

test("catalogue date filtering requires a complete valid range of up to thirty days", () => {
  for (const [startDate, endDate, valid] of [["2030-01-01", "2030-01-01", true], ["2030-01-01", "2030-01-30", true], ["2030-01-01", "2030-01-31", false], ["2030-02-30", "2030-03-01", false], ["2030-02-01", "", false], ["", "2030-02-01", false], ["2030-02-02", "2030-02-01", false]] as const) {
    assert.equal(catalogueQuerySchema.safeParse({ startDate, endDate }).success, valid);
  }
});

test("catalogue pages contain only unique bounded public listings and matching metadata", () => {
  assert.deepEqual(catalogueResponseSchema.parse(page), page);
  for (const value of [{ ...page, items: [item, item] }, { ...page, items: Array.from({ length: 25 }, () => item) }, { ...page, total: 0 }, { ...page, nextOffset: 30 }, { ...page, nextOffset: 0 }, { ...page, items: [] }, { ...page, nextAvailable: { "2450b79c-66a4-42a7-9a7c-e31abc4be123": "2030-02-01" } }, { ...page, ranking: { source: "none", completedRentals: 0, neighborId: id } }]) {
    assert.equal(catalogueResponseSchema.safeParse(value).success, false);
  }
  assert.equal(catalogueResponseSchema.safeParse({ ...page, items: [], total: 0, nextOffset: null, nextAvailable: {} }).success, true);
});
