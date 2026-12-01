import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const story = read("../app/about/performance-story.tsx");
const page = read("../app/about/page.tsx");
const perf = page.slice(page.indexOf('<section id="performance"'), page.indexOf("</section>", page.indexOf('<section id="performance"')));

test("Performance section keeps its place and renders the story with depth collapsed", () => {
  assert.match(perf, /<Head id="h-perf" icon="perf">Performance<\/Head>/);
  assert.match(perf, /<PerformanceStory \/>/);
  assert.match(perf, /not measured yet/);
  for (const t of ["Decision", "Why", "Trade-off", "Checked by"]) assert.ok(story.includes(`<dt>${t}</dt>`), t);
  assert.equal((story.match(/<details[^>]*\sopen/g) ?? []).length, 0);
});

test("numbers in the story match the code", () => {
  assert.match(read("../../../packages/contracts/src/index.ts"), /limit: pageNumber\(1, 24, 12\)/);
  assert.match(read("../lib/catalogue-pager.ts"), /CATALOGUE_PAGE_SIZE = 12/);
  assert.match(read("../components/catalogue-search.tsx"), /rootMargin: "600px 0px"/);
  assert.equal((read("../lib/api.ts").match(/revalidate: 60/g) ?? []).length, 3);
  assert.match(read("../../api/src/db/pool.ts"), /POOL_MAX = 5;/);
  assert.match(read("../../api/src/collaborativeRecommendations.ts"), /listings: 500, rentals: 20_000/);
  const browse = read("../../api/src/catalogueBrowse.ts");
  assert.match(browse, /active >= 8 \|\| acquiring >= 8/);
  assert.match(browse, /, 300\);/);
  assert.match(browse, /statement_timeout='2s'/);
  assert.match(browse, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/);
  assert.match(read("../../api/src/listingAiBudget.ts"), /inFlight >= 2/);
  for (const s of ["12 cards first, 24 at most", "600px before the end", "5 of the database plan", "at most 8 requests", "300 ms", "2 seconds", "500 listings or 20,000", "at most 2 provider calls", "60 seconds"]) assert.ok(story.includes(s), s);
});

test("no unsupported speed claims; parallel SQL is not claimed", () => {
  assert.doesNotMatch(story, /\b\d+(\.\d+)? ?ms (faster|quicker)|\d+% (faster|quicker)|p95 (of|is|was) \d/i);
  assert.match(story, /run one after another/);
  assert.match(story, /not a benchmark/);
});
