"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

const HOLD_MS = 2500;
const FADE_MS = 400;

type Snapshot = { highlightStyle: CSSProperties | null; targetFound: boolean; settled: boolean };
type HighlightSession = {
  key: string;
  searchUntil: number;
  shownAt: number | null;
  targetFound: boolean;
  settled: boolean;
  scrolled: boolean;
  interacted: boolean;
};
type Options = {
  enabled: boolean;
  onPage: boolean;
  targets: readonly string[];
  /** Change only for a new step/route or an explicit request to show its target again. */
  highlightKey: string;
};
const empty: Snapshot = { highlightStyle: null, targetFound: false, settled: false };

export function createHighlightSession(key: string): HighlightSession {
  return { key, searchUntil: Date.now() + HOLD_MS, shownAt: null, targetFound: false, settled: false, scrolled: false, interacted: false };
}

/** A bounded browser lifecycle, also used by the focused lifecycle tests. */
export function observeTourHighlight(session: HighlightSession, targets: readonly string[], update: (snapshot: Snapshot) => void): () => void {
  let stopped = false;
  let raf = 0;
  let timer = 0;
  let target: Element | null = null;
  let viewportAnchored = false;
  let discovery: MutationObserver | null = null;
  let resize: ResizeObserver | null = null;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const publish = (highlightStyle: CSSProperties | null) => update({ highlightStyle, targetFound: session.targetFound, settled: session.settled });
  const stop = () => {
    stopped = true;
    if (raf) cancelAnimationFrame(raf);
    window.clearTimeout(timer);
    discovery?.disconnect();
    resize?.disconnect();
    window.removeEventListener("scroll", schedule, true);
    window.removeEventListener("resize", schedule);
    window.removeEventListener("wheel", interact, true);
    window.removeEventListener("touchstart", interact, true);
    window.removeEventListener("pointerdown", interact, true);
    window.removeEventListener("keydown", interact, true);
  };
  const finish = () => { session.settled = true; publish(null); stop(); };
  const interact = () => { session.interacted = true; };
  function schedule() { if (!stopped && !raf) raf = requestAnimationFrame(measure); }
  function measure() {
    raf = 0;
    if (stopped) return;
    // Never outline modal contents, even during the render before the tour yields.
    if (document.querySelector("dialog[open]")) { publish(null); return; }
    if (!target) {
      for (const selector of targets) {
        const candidate = document.querySelector(selector);
        if (!candidate || candidate.closest("dialog")) continue;
        const rect = candidate.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) { target = candidate; break; }
      }
      if (!target) return;
      for (let ancestor: Element | null = target; ancestor; ancestor = ancestor.parentElement) {
        const position = getComputedStyle(ancestor).position;
        if (position === "fixed" || position === "sticky") { viewportAnchored = true; break; }
      }
      session.targetFound = true;
      session.shownAt ??= Date.now();
      discovery?.disconnect();
      discovery = null;
      if (!session.scrolled) {
        session.scrolled = true;
        // Fixed/sticky bars already occupy viewport space. Their document coordinates
        // are not a scroll destination (especially the mobile booking CTA).
        if (!viewportAnchored && !session.interacted) {
          const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY - 96);
          window.scrollTo({ top, behavior: reduce ? "auto" : "smooth" });
        }
      }
      if (viewportAnchored) window.addEventListener("scroll", schedule, { passive: true, capture: true });
      if (typeof ResizeObserver !== "undefined") {
        resize = new ResizeObserver(schedule);
        resize.observe(target);
        resize.observe(document.body);
      }
    }
    if (!target.isConnected) { publish(null); return; }
    const elapsed = Date.now() - session.shownAt!;
    if (elapsed >= HOLD_MS + (reduce ? 0 : FADE_MS)) { finish(); return; }
    const rect = target.getBoundingClientRect();
    publish({
      position: viewportAnchored ? "fixed" : "absolute",
      top: rect.top + (viewportAnchored ? 0 : window.scrollY) - 6,
      left: rect.left + (viewportAnchored ? 0 : window.scrollX) - 6,
      width: rect.width + 12,
      height: rect.height + 12,
      pointerEvents: "none",
      opacity: elapsed < HOLD_MS ? 1 : 0,
      // Never ease coordinates: document overlays scroll natively; sticky/fixed
      // overlays follow the measured viewport rectangle without trailing behind.
      transition: reduce ? "none" : `opacity ${FADE_MS}ms ease-out`,
    });
    window.clearTimeout(timer);
    timer = window.setTimeout(elapsed < HOLD_MS ? measure : finish, elapsed < HOLD_MS ? HOLD_MS - elapsed : HOLD_MS + FADE_MS - elapsed);
  }

  const alreadyExpired = session.shownAt !== null && Date.now() - session.shownAt >= HOLD_MS + (reduce ? 0 : FADE_MS);
  if (alreadyExpired || (!session.targetFound && Date.now() >= session.searchUntil)) {
    finish();
    return stop;
  }
  publish(null);
  // User input while waiting for an asynchronously mounted target cancels only
  // the automatic scroll, never the target cue or the user's own interaction.
  window.addEventListener("wheel", interact, { passive: true, capture: true });
  window.addEventListener("touchstart", interact, { passive: true, capture: true });
  window.addEventListener("pointerdown", interact, { passive: true, capture: true });
  window.addEventListener("keydown", interact, true);
  window.addEventListener("resize", schedule);
  discovery = new MutationObserver(schedule);
  discovery.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
  timer = window.setTimeout(finish, session.shownAt === null ? Math.max(0, session.searchUntil - Date.now()) : Math.max(0, HOLD_MS + (reduce ? 0 : FADE_MS) - (Date.now() - session.shownAt)));
  schedule();
  return stop;
}

/** The card remains independent of the short-lived, pointer-transparent cue. */
export function useTourHighlight({ enabled, onPage, targets, highlightKey }: Options): Snapshot {
  const session = useRef<HighlightSession | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot & { key: string }>({ ...empty, key: "" });
  const selectors = JSON.stringify(targets);
  useEffect(() => {
    if (!session.current || session.current.key !== highlightKey) session.current = createHighlightSession(highlightKey);
    if (!enabled) return;
    if (!onPage) { setSnapshot({ ...empty, settled: true, key: highlightKey }); return; }
    return observeTourHighlight(session.current, JSON.parse(selectors) as string[], (next) => setSnapshot({ ...next, key: highlightKey }));
  }, [enabled, onPage, highlightKey, selectors]);
  if (!enabled || snapshot.key !== highlightKey) return empty;
  return snapshot;
}
