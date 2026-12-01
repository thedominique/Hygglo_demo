import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryName, dailyPriceAccessibilityLabel, formatDailyPrice, groupThousands, listingAccessibilityLabel, resultsSummary } from "../src/lib/format";

test("prices are grouped deterministically in SEK per day", () => {
  assert.equal(groupThousands(5), "5");
  assert.equal(groupThousands(1250), "1,250");
  assert.equal(groupThousands(1234567), "1,234,567");
  assert.equal(formatDailyPrice(450), "450 SEK / day");
  assert.equal(formatDailyPrice(12000), "12,000 SEK / day");
});

test("accessibility labels spell out currency and location", () => {
  assert.equal(dailyPriceAccessibilityLabel(1), "1 Swedish krona per day");
  assert.equal(dailyPriceAccessibilityLabel(1250), "1,250 Swedish kronor per day");
  const listing = { id: "3f0c6a2e-1b7d-4c55-9a8e-2d4b6f8e1a90", title: "Tent", description: "d", category: "outdoors", city: "Umeå", dailyPriceSek: 300 };
  assert.equal(
    listingAccessibilityLabel(listing, [{ slug: "outdoors", name: "Outdoors" }]),
    "Tent. Category: Outdoors. Location: Umeå. Price: 300 Swedish kronor per day. Fictional demo item",
  );
});

test("category names fall back to the slug", () => {
  assert.equal(categoryName("tools", [{ slug: "tools", name: "Tools" }]), "Tools");
  assert.equal(categoryName("unknown", []), "unknown");
});

test("results summary", () => {
  assert.equal(resultsSummary(1, false), "1 fictional item to spark an idea");
  assert.equal(resultsSummary(0, true), "0 fictional items matching your filters");
});
