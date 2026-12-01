import assert from "node:assert/strict";
import test from "node:test";
import { focusAccountRequest, requestViewportTop } from "../lib/account-request-focus";

test("request placement clears measured sticky headers with upper-viewport breathing room", () => {
  for (const height of [700, 1000]) for (const header of [64, 120, 180]) {
    const top = requestViewportTop(header, height);
    assert(top >= header + 32);
    assert(top < height / 2);
  }
});

test("request reveal unfolds once, honours reduced motion and removes highlight on timeout or unmount", () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  try {
    for (const reduced of [false, true]) {
      const fold = { open: false };
      const dataset: Record<string, string> = {};
      let focused = false, cleared = false, delay = 0;
      let timeout: () => void = () => {};
      let scroll: ScrollToOptions | undefined;
      const row = { dataset, closest: () => fold, getBoundingClientRect: () => ({ top: 600 }), focus: (options: FocusOptions) => { assert.equal(options.preventScroll, true); focused = true; } };
      Object.defineProperty(globalThis, "document", { configurable: true, value: {
        getElementById: (id: string) => { assert.equal(id, "booking-test"); return row; },
        querySelector: (selector: string) => { assert.equal(selector, "[data-site-header]"); return { getBoundingClientRect: () => ({ bottom: 120 }) }; },
      } });
      Object.defineProperty(globalThis, "window", { configurable: true, value: {
        scrollY: 300, innerHeight: 1000, matchMedia: () => ({ matches: reduced }),
        scrollTo: (options: ScrollToOptions) => { scroll = options; },
        setTimeout: (callback: () => void, ms: number) => { timeout = callback; delay = ms; return 7; },
        clearTimeout: (id: number) => { assert.equal(id, 7); cleared = true; },
      } });
      const cleanup = focusAccountRequest("#booking-test");
      assert.equal(fold.open, true);
      assert.equal(focused, true);
      assert.deepEqual(scroll, { top: 660, behavior: reduced ? "instant" : "smooth" });
      assert.equal(dataset.requestHighlight, "");
      assert.equal(delay, 2000);
      timeout();
      assert.equal(dataset.requestHighlight, undefined);
      dataset.requestHighlight = "";
      cleanup();
      assert.equal(dataset.requestHighlight, undefined);
      assert.equal(cleared, true);
    }
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window");
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument); else Reflect.deleteProperty(globalThis, "document");
  }
});
