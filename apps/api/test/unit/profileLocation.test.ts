import assert from "node:assert/strict";
import { test } from "node:test";
import { profileLocationSchema, profileLocationUpdateSchema } from "@demo/contracts";
import { resolveProfileLocation } from "../../src/profileLocation.ts";

const own = [{ city: "Stockholm", count: 2 }];
const rentals = [{ city: "Malmö", count: 30 }];
test("explicit preference beats device, all listings and completed rentals; mismatch stays quiet metadata", () => {
  const result = resolveProfileLocation("Lund", "Göteborg", own, rentals);
  assert.equal(result.city, "Lund"); assert.equal(result.source, "manual"); assert.equal(result.confidence, "explicit"); assert.equal(result.mismatch, true);
  assert.equal(profileLocationSchema.safeParse(result).success, true);
});
test("device beats listing evidence, and clearing both falls through to own listings before rentals", () => {
  assert.equal(resolveProfileLocation(null, "Uppsala", own, rentals).city, "Uppsala");
  assert.equal(resolveProfileLocation(null, null, own, rentals).city, "Stockholm");
  assert.equal(resolveProfileLocation(null, null, [], rentals).source, "rentals");
  assert.equal(resolveProfileLocation(null, null, [], []).source, "none");
});
test("agreement is stronger than one listing; disagreement is low even with a dominant city", () => {
  assert.equal(resolveProfileLocation(null, null, [{ city: "Lund", count: 1 }], []).confidence, "medium");
  const agree = resolveProfileLocation(null, null, [{ city: "Lund", count: 3 }], []);
  assert.equal(agree.confidence, "high"); assert.equal(agree.city, "Lund");
  const conflict = resolveProfileLocation(null, null, [{ city: "Lund", count: 9 }, { city: "Malmö", count: 1 }], []);
  assert.equal(conflict.city, "Lund"); assert.equal(conflict.confidence, "low"); assert.equal(conflict.evidenceCount, 10);
});
test("exact canonical grouping does not match substrings; ties are deterministic across row order", () => {
  const rows = [{ city: " stockholm ", count: 1 }, { city: "Stockholm", count: 1 }, { city: "Stockholm North", count: 1 }];
  const value = resolveProfileLocation(null, null, rows, []);
  assert.equal(value.city, "Stockholm"); assert.equal(value.evidenceCount, 3); assert.equal(value.confidence, "low");
  assert.deepEqual(resolveProfileLocation(null, null, rows, []), resolveProfileLocation(null, null, [...rows].reverse(), []));
  const tie = [{ city: "Lund", count: 1 }, { city: "Malmö", count: 1 }];
  assert.equal(resolveProfileLocation(null, null, tie, []).city, resolveProfileLocation(null, null, tie.reverse(), []).city);
});
test("contracts allow clear/partial patch, reject no-op, coordinates, addresses, arrays and controls", () => {
  for (const input of [{ manualCity: null }, { deviceCity: null }, { manualCity: "Lund" }]) assert.equal(profileLocationUpdateSchema.safeParse(input).success, true);
  for (const input of [{}, { latitude: 59, longitude: 18 }, { manualCity: "59.3,18.1" }, { manualCity: "Main Street 123" }, { manualCity: "Stockholm\n" }, { manualCity: ["Stockholm"] }, { manualCity: null, coords: {} }]) assert.equal(profileLocationUpdateSchema.safeParse(input).success, false, JSON.stringify(input));
});
