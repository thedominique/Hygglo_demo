"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type MouseEvent } from "react";

/**
 * "Back to the catalogue" returns to the SAME history entry when the listing
 * was opened from a catalogue card, so browser-native restoration brings back
 * filters, loaded cards and scroll. Otherwise it is an ordinary link.
 *
 * Only the catalogue path and its public query (already in the URL) are kept,
 * in memory and in this tab's history entry state; nothing is written to storage.
 */
const MARK = "__catalogueReturn"; // catalogue path+query this listing was reached from
const BACK = "__catalogueBack"; // true when the previous history entry IS that catalogue view
const OFFSET = "__catalogueScrollY";
let pending: { from: string; to: string; back: boolean } | null = null;

export function catalogueReturnHref(from: string | null | undefined): string {
  return from && from.startsWith("/") && !from.startsWith("//") ? `${from.split("#")[0]}#catalogue` : "/#catalogue";
}

function plainClick(event: MouseEvent | globalThis.MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.defaultPrevented;
}

/** Mounted once in the root layout: remembers which catalogue view opened a listing. */
export function CatalogueReturnTracker() {
  useEffect(() => {
    const onClick = (event: globalThis.MouseEvent) => {
      if (!plainClick(event)) return;
      const link = (event.target as Element | null)?.closest?.("a[href^='/listings/']");
      if (!link || link.getAttribute("target")) return;
      const to = new URL(link.getAttribute("href")!, window.location.href).pathname;
      const here = window.location.pathname;
      if (here.startsWith("/listings/")) {
        // Listing → related listing keeps the catalogue context for the link's href only.
        const context = window.history.state?.[MARK];
        pending = typeof context === "string" ? { from: context, to, back: false } : null;
        return;
      }
      if (here !== "/" || !link.closest("#catalogue")) return;
      pending = { from: here + window.location.search, to, back: true };
      // The route's loading state shrinks the page before the new entry is pushed, so the
      // browser would save a clamped offset for this entry. Keep the real one with it.
      window.history.replaceState({ ...window.history.state, [OFFSET]: window.scrollY }, "");
    };
    // On return, apply that offset once, instantly (html is smooth-scrolling), as soon as the
    // restored cards make it reachable; give up after a second or on any user scroll intent.
    let release: (() => void) | null = null;
    const onPopState = (event: PopStateEvent) => {
      release?.();
      const target = typeof event.state?.[OFFSET] === "number" ? event.state[OFFSET] as number : null;
      const html = document.documentElement;
      const previous = html.style.scrollBehavior;
      html.style.scrollBehavior = "auto";
      let frame = 0;
      const step = () => {
        if (target === null) { frame = requestAnimationFrame(() => release?.()); return; }
        if (html.scrollHeight - window.innerHeight >= target) { window.scrollTo({ top: target, behavior: "instant" }); release?.(); return; }
        frame = requestAnimationFrame(step);
      };
      const timer = window.setTimeout(() => release?.(), 1000);
      const intents = ["wheel", "touchstart", "keydown", "pointerdown"];
      release = () => {
        window.clearTimeout(timer); cancelAnimationFrame(frame);
        for (const type of intents) window.removeEventListener(type, release!, true);
        html.style.scrollBehavior = previous;
        release = null;
      };
      for (const type of intents) window.addEventListener(type, release, true);
      frame = requestAnimationFrame(step);
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState, true);
      release?.();
    };
  }, []);
  return null;
}

export function BackToCatalogue({ className }: { className?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [from, setFrom] = useState<string | null>(null);
  useEffect(() => {
    const state = window.history.state as Record<string, unknown> | null;
    let mark = typeof state?.[MARK] === "string" ? state[MARK] as string : null;
    if (!mark && pending && pending.to === pathname) {
      mark = pending.from;
      // No URL argument: Next keeps its own entry state and the route is untouched.
      window.history.replaceState({ ...state, [MARK]: mark, [BACK]: pending.back }, "");
    }
    pending = null;
    setFrom(mark);
  }, [pathname]);
  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (!from || !plainClick(event)) return;
    const state = window.history.state as Record<string, unknown> | null;
    if (state?.[MARK] !== from || state?.[BACK] !== true) return;
    event.preventDefault();
    router.back();
  }
  return <Link prefetch={true} className={className} href={catalogueReturnHref(from)} onClick={onClick}>← Back to the catalogue</Link>;
}
