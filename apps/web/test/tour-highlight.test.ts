import assert from "node:assert/strict";
import test from "node:test";
import { createHighlightSession, observeTourHighlight } from "../components/use-tour-highlight";

function fixture(reduce = false) {
  let now = 100_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const callbacks = new Map<string, Set<EventListener>>();
  const observers: { connected: boolean; callback: () => void }[] = [];
  let mounted = true;
  let modal = false;
  let reads = 0;
  let scrolls = 0;
  const body = { parentElement: null, position: "static" };
  const target = {
    parentElement: body, position: "static", isConnected: true,
    closest: () => null,
    getBoundingClientRect: () => { reads++; return { top: 700 - browser.scrollY, left: 40, width: 100, height: 50 }; },
  };
  const add = (type: string, listener: EventListener) => { if (!callbacks.has(type)) callbacks.set(type, new Set()); callbacks.get(type)!.add(listener); };
  const browser = {
    scrollY: 0, scrollX: 0,
    matchMedia: () => ({ matches: reduce }),
    setTimeout: (run: () => void, delay: number) => { const id = nextId++; timers.set(id, { at: now + delay, run }); return id; },
    clearTimeout: (id: number) => timers.delete(id),
    addEventListener: add,
    removeEventListener: (type: string, listener: EventListener) => callbacks.get(type)?.delete(listener),
    scrollTo: ({ top }: { top: number }) => { scrolls++; browser.scrollY = top; },
  };
  class Observer {
    entry: { connected: boolean; callback: () => void };
    constructor(callback: () => void) { this.entry = { connected: false, callback }; observers.push(this.entry); }
    observe() { this.entry.connected = true; }
    disconnect() { this.entry.connected = false; }
  }
  const values: Record<string, unknown> = {
    window: browser,
    document: { body, querySelector: (selector: string) => selector === "dialog[open]" ? (modal ? {} : null) : mounted ? target : null },
    getComputedStyle: (element: { position: string }) => ({ position: element.position }),
    MutationObserver: Observer,
    ResizeObserver: Observer,
    requestAnimationFrame: (run: () => void) => browser.setTimeout(run, 0),
    cancelAnimationFrame: browser.clearTimeout,
  };
  const descriptors = Object.fromEntries(Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  const originalNow = Date.now;
  Date.now = () => now;
  function advance(ms: number) {
    const until = now + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at;
      timers.delete(due[0]);
      due[1].run();
    }
    now = until;
  }
  return {
    target, body, browser, timers, observers, callbacks, advance,
    get reads() { return reads; }, get scrolls() { return scrolls; },
    mount(value: boolean) { mounted = value; }, modal(value: boolean) { modal = value; },
    event(type: string) { callbacks.get(type)?.forEach((callback) => callback({} as Event)); },
    mutate() { observers.filter((observer) => observer.connected).forEach((observer) => observer.callback()); },
    clean() { return timers.size === 0 && observers.every((observer) => !observer.connected) && [...callbacks.values()].every((listeners) => listeners.size === 0); },
    restore() {
      Date.now = originalNow;
      for (const name of Object.keys(values)) {
        const descriptor = descriptors[name];
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}

test("document cue scrolls once, scrolls natively, fades, removes itself and releases all work", () => {
  const f = fixture();
  try {
    const snapshots: Parameters<typeof observeTourHighlight>[2] extends (snapshot: infer T) => void ? T[] : never = [];
    observeTourHighlight(createHighlightSession("one"), ["#target"], (snapshot) => snapshots.push(snapshot));
    f.advance(0);
    assert.equal(f.scrolls, 1);
    assert.equal(snapshots.at(-1)!.highlightStyle!.position, "absolute");
    assert.equal(snapshots.at(-1)!.highlightStyle!.top, 694);
    assert.equal(snapshots.at(-1)!.highlightStyle!.transition, "opacity 400ms ease-out");
    const reads = f.reads;
    f.browser.scrollY += 300;
    f.event("scroll"); f.advance(500);
    assert.equal(f.reads, reads, "normal document scrolling requires no measurement or RAF");
    assert.equal(f.scrolls, 1);
    f.advance(2000);
    assert.equal(snapshots.at(-1)!.highlightStyle!.opacity, 0);
    f.advance(400);
    assert.equal(snapshots.at(-1)!.highlightStyle, null);
    assert.equal(snapshots.at(-1)!.targetFound, true, "expiry must not show missing-target copy");
    assert.ok(f.clean(), "all timers, observers and event listeners released");
  } finally { f.restore(); }
});

test("fixed ancestor (mobile CTA) does not scroll; tracking stops at expiry", () => {
  const f = fixture();
  try {
    f.body.position = "fixed";
    let style: { position?: string; top?: unknown } | null = null;
    observeTourHighlight(createHighlightSession("fixed"), ["#target"], (snapshot) => { style = snapshot.highlightStyle; });
    f.advance(0);
    assert.equal(f.scrolls, 0);
    assert.equal((style as { position: string } | null)?.position, "fixed");
    f.browser.scrollY = 30; f.event("scroll"); f.advance(0);
    assert.equal((style as { top: number } | null)?.top, 664);
    f.advance(2900);
    assert.ok(f.clean());
  } finally { f.restore(); }
});

test("pause/minimise cleanup and resume retain deadline and once-only scroll; new key re-arms", () => {
  const f = fixture();
  try {
    const session = createHighlightSession("one");
    let current: unknown;
    const update = (snapshot: unknown) => { current = snapshot; };
    const stop = observeTourHighlight(session, ["#target"], update);
    f.advance(0); f.advance(1000); stop();
    assert.ok(f.clean());
    f.advance(500);
    observeTourHighlight(session, ["#target"], update); f.advance(0);
    assert.equal(f.scrolls, 1);
    f.advance(1400);
    assert.equal((current as { highlightStyle: unknown }).highlightStyle, null);
    assert.ok(f.clean());
    observeTourHighlight(session, ["#target"], update); f.advance(0);
    assert.ok(f.clean(), "same expired key cannot restart work");
    const stopNew = observeTourHighlight(createHighlightSession("two"), ["#target"], update); f.advance(0);
    assert.equal(f.scrolls, 2);
    stopNew(); assert.ok(f.clean());
  } finally { f.restore(); }
});

test("late targets never snap after user interaction; missing targets settle and disconnect", () => {
  const f = fixture();
  try {
    f.mount(false);
    let settled = false;
    const stop = observeTourHighlight(createHighlightSession("late"), ["#target"], (snapshot) => { settled = snapshot.settled; });
    f.advance(0); f.event("wheel"); f.mount(true); f.mutate(); f.advance(0);
    assert.equal(f.scrolls, 0);
    stop();
    f.mount(false);
    observeTourHighlight(createHighlightSession("missing"), ["#target"], (snapshot) => { settled = snapshot.settled; });
    f.advance(2500);
    assert.equal(settled, true); assert.ok(f.clean());
  } finally { f.restore(); }
});

test("reduced motion holds then removes without fading; modal is never measured", () => {
  const f = fixture(true);
  try {
    let style: { transition?: unknown } | null = null;
    observeTourHighlight(createHighlightSession("reduce"), ["#target"], (snapshot) => { style = snapshot.highlightStyle; });
    f.advance(0);
    assert.equal((style as { transition: string } | null)?.transition, "none");
    f.advance(2500); assert.equal(style, null); assert.ok(f.clean());
    f.modal(true);
    observeTourHighlight(createHighlightSession("modal"), ["#target"], (snapshot) => { style = snapshot.highlightStyle; });
    const reads = f.reads;
    f.advance(2500); assert.equal(f.reads, reads); assert.equal(style, null); assert.ok(f.clean());
  } finally { f.restore(); }
});
