import assert from "node:assert/strict";
import { test } from "node:test";
import type pg from "pg";
import { editedDescriptionProvenance, listingSuggestionHash, publishedDescriptionProvenance } from "../../src/listingProvenance.ts";

const draft = { description: "A chainsaw for cutting wood.", category: "tools", dailyPriceSek: 150 };
const categories = [{ slug: "tools", name: "Tools" }];
test("description provenance requires server receipt, exact inputs and same user; normalized edits retain AI lineage", async () => {
  const receipt = "00000000-0000-4000-8000-000000000001";
  let lookups = 0;
  const client = { query: async (sql: string, values: unknown[]) => {
    lookups++;
    assert.match(sql, /suggestion_receipt=\$1::uuid AND user_id=\$2 AND input_hash=\$3/);
    assert.match(sql, /reserved_at>now\(\)-interval '24 hours'/);
    return { rows: values[0] === receipt && values[1] === "owner" && values[2] === "hash" ? [{ suggestion: draft }] : [] };
  } } as unknown as pg.PoolClient;
  assert.deepEqual(await publishedDescriptionProvenance(client, "owner", undefined, "hash", draft.description), { origin: "manual", edited: false });
  assert.equal(lookups, 0);
  assert.deepEqual(await publishedDescriptionProvenance(client, "owner", receipt, "hash", `  ${draft.description}\n`), { origin: "ai", edited: false });
  assert.deepEqual(await publishedDescriptionProvenance(client, "owner", receipt, "hash", "A different description."), { origin: "ai_edited", edited: true });
  for (const [who, token, hash] of [["other", receipt, "hash"], ["owner", "forged", "hash"], ["owner", receipt, "changed-photo-title"]]) {
    assert.deepEqual(await publishedDescriptionProvenance(client, who!, token, hash!, draft.description), { origin: "unknown", edited: false });
  }
});
test("real edits are cumulative, AI lineage survives edits and mock source stays separate", () => {
  const initial = { description: "Original", listing_source: "user" as const, description_origin: "ai" as const, description_edited: false };
  assert.deepEqual(editedDescriptionProvenance(initial, " Original\n"), { origin: "ai", edited: false });
  assert.deepEqual(editedDescriptionProvenance(initial, "New text"), { origin: "ai_edited", edited: true });
  assert.deepEqual(editedDescriptionProvenance({ ...initial, description_origin: "ai_edited", description_edited: true }, "Original"), { origin: "ai_edited", edited: true });
  assert.deepEqual(editedDescriptionProvenance({ ...initial, description_origin: "unknown" }, "New"), { origin: "unknown", edited: true });
  assert.deepEqual(editedDescriptionProvenance({ ...initial, listing_source: "mock", description_origin: "unknown" }, "New"), { origin: "manual", edited: true });
  assert.deepEqual(editedDescriptionProvenance({ ...initial, listing_source: "mock", description_origin: "ai_edited", description_edited: true }, "New"), { origin: "ai_edited", edited: true });
  assert.deepEqual(editedDescriptionProvenance({ ...initial, description_origin: "manual" }, "New"), { origin: "manual", edited: true });
});
test("suggestion binding includes primary photo, title, category configuration and prompt version", () => {
  const original = listingSuggestionHash("Chainsaw", Buffer.from("photo"), categories);
  assert.match(original, /^[a-f0-9]{64}$/);
  assert.equal(original, listingSuggestionHash("Chainsaw", Buffer.from("photo"), categories));
  assert.notEqual(original, listingSuggestionHash("Other", Buffer.from("photo"), categories));
  assert.notEqual(original, listingSuggestionHash("Chainsaw", Buffer.from("other"), categories));
  assert.notEqual(original, listingSuggestionHash("Chainsaw", Buffer.from("photo"), [{ slug: "tools", name: "Other" }]));
});
