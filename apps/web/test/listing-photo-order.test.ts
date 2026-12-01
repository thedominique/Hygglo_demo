import assert from "node:assert/strict";
import test from "node:test";
import { makeCover, movePhoto } from "../lib/listing-photo-order";

test("makeCover moves a photo to the front and keeps all others in order", () => {
  const input = ["a", "b", "c", "d"];
  assert.deepEqual(makeCover(input, 2), ["c", "a", "b", "d"]);
  assert.deepEqual(input, ["a", "b", "c", "d"]);
});
test("movePhoto reorders without losing or duplicating photos", () => {
  assert.deepEqual(movePhoto(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
  assert.deepEqual(movePhoto(["a", "a", "b"], 2, 1), ["a", "b", "a"]);
});
test("invalid or no-op moves return an unchanged copy", () => {
  const input = ["a", "b"];
  for (const [f, t] of [[0, 0], [-1, 0], [0, 5], [1.5, 0]] as const) { const out = movePhoto(input, f, t); assert.deepEqual(out, input); assert.notEqual(out, input); }
});
