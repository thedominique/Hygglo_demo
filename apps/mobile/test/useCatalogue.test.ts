import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_FILTERS, type CatalogueFilters } from "../src/lib/catalogueSearch";
import { DemandSignalCapture, createSignalLedger, demandCandidate, reconcileIntent, type SearchIntent } from "../src/lib/signals";
import { committedIntent, identityKey, readSnapshot, requestKeyFor, resetCatalogueStore, writeSnapshot } from "../src/useCatalogue";

const f = (patch: Partial<CatalogueFilters> = {}): CatalogueFilters => ({ ...EMPTY_FILTERS, ...patch });
const userA = "3f0c6a2e-1b7d-4c55-9a8e-00000000000a";
const userB = "3f0c6a2e-1b7d-4c55-9a8e-00000000000b";

test("saved catalogue state is per account, so a switch never shows another account's page", () => {
  resetCatalogueStore();
  const a = identityKey(userA);
  writeSnapshot(a, { filters: f({ q: "tent" }), scrollY: 640, pageKey: requestKeyFor(a, f({ q: "tent" })) });
  assert.equal(readSnapshot(a).scrollY, 640);
  assert.equal(readSnapshot(identityKey(userB)).scrollY, 0);
  assert.deepEqual(readSnapshot(identityKey(null)).filters, EMPTY_FILTERS);
  assert.notEqual(requestKeyFor(a, f({ q: "tent" })), requestKeyFor(identityKey(userB), f({ q: "tent" })));
  assert.notEqual(requestKeyFor(a, f({ q: "tent" })), requestKeyFor(a, f({ q: "tent", sort: "price-asc" })));
});

type Observation = Parameters<typeof demandCandidate>[0];
const settled = (filters: CatalogueFilters, intent: SearchIntent | null, total = 0): Observation => ({
  userId: userA, filters, queryKey: JSON.stringify(filters), pageKey: JSON.stringify(filters), total, loading: false, error: false, enabled: true, intent,
});

test("only a committed search is a demand candidate; typing and chips are not", () => {
  const start = { filters: f(), intent: null };
  assert.equal(demandCandidate(settled(f({ q: "kayak" }), null)), null, "unsubmitted or chip-only searches carry no intent");
  const intent = committedIntent(start, "traditional", f({ q: "kayak", city: "Umeå" }));
  const candidate = demandCandidate(settled(f({ q: "kayak", city: "Umeå" }), intent));
  assert.ok(candidate);
  assert.equal(candidate.request.source, "traditional");
  // A later chip change reconciles the intent away instead of reporting a new search.
  const after = reconcileIntent(intent, f({ q: "kayak", city: "Malmö" }));
  assert.equal(demandCandidate(settled(f({ q: "kayak", city: "Malmö" }), after)), null);
  const ai = committedIntent({ filters: f({ q: "kayak" }), intent }, "ai-search", f({ q: "tent", category: "outdoor" }));
  assert.equal(ai.seq, intent.seq + 1);
  assert.equal(demandCandidate(settled(f({ q: "tent", category: "outdoor" }), ai))?.request.source, "ai-search");
});

test("a committed search sends one signal after it settles, never again on remount", async () => {
  const sent: unknown[] = [];
  const ledger = createSignalLedger();
  const timers: (() => void)[] = [];
  const fakeTimers = { set: (fn: () => void) => { timers.push(fn); return timers.length; }, clear: () => undefined };
  const filters = f({ q: "kayak" });
  const candidate = demandCandidate(settled(filters, committedIntent({ filters: f(), intent: null }, "traditional", filters)))!;
  for (let mount = 0; mount < 2; mount += 1) {
    const capture = new DemandSignalCapture(async (request) => { sent.push(request); }, 10, fakeTimers as never, ledger);
    capture.setIdentity(userA);
    capture.observe(candidate);
    while (timers.length) timers.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    capture.dispose();
  }
  assert.equal(sent.length, 1);
});
