"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  INITIAL_TOUR_STATE, TOUR_STEPS, TOUR_STORAGE_KEY, backStep, goToStep, stepBrief, nextStep, openTour, pauseTour,
  resetTour, restartTour, restoreTourState, serializeTourState, startTour, tourMenuLabel, type TourState,
} from "../lib/demo-tour";
import { useTourHighlight } from "./use-tour-highlight";
import styles from "./demo-tour.module.css";

/* Tiny shared store. Server and first client render use INITIAL_TOUR_STATE (loaded:false => render nothing),
   storage is read only after mount. Storage failures (blocked, quota) fall back to memory. */
let state: TourState = INITIAL_TOUR_STATE;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
function readStorage(): string | null { try { return window.localStorage.getItem(TOUR_STORAGE_KEY); } catch { return null; } }
function commit(next: TourState) {
  state = next;
  try {
    if (next.loaded && next.status === null && !next.inviteDismissed) window.localStorage.removeItem(TOUR_STORAGE_KEY);
    else window.localStorage.setItem(TOUR_STORAGE_KEY, serializeTourState(next));
  } catch { /* blocked storage: keep in memory only */ }
  emit();
}
function subscribe(l: () => void) {
  listeners.add(l);
  if (!state.loaded) { state = restoreTourState(readStorage()); }
  const onStorage = (e: StorageEvent) => { if (e.key === TOUR_STORAGE_KEY || e.key === null) { state = restoreTourState(readStorage()); emit(); } };
  window.addEventListener("storage", onStorage);
  queueMicrotask(emit);
  return () => { listeners.delete(l); window.removeEventListener("storage", onStorage); };
}
const useTour = () => useSyncExternalStore(subscribe, () => state, () => INITIAL_TOUR_STATE);

let focusCard = false;
/** After the guide closes, focus returns to a visible nav menu trigger, else the footer control. */
const focusLauncher = () => {
  const el = [...document.querySelectorAll<HTMLElement>("[data-tour-menu-trigger], #demo-tour-launch")].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  el?.focus({ preventScroll: true });
};
/** Reset only the tour's saved progress (its own store/key). Used by the account menus; never touches accounts, bookings or wallet. */
export function resetDemoTour() { focusCard = false; commit(resetTour()); }
const act = (fn: (s: TourState) => TourState) => { focusCard = true; commit(fn(state)); };

const visible = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

/** Nav menu item: shows or resumes the guide. `onDone` closes the menu that holds it. */
export function DemoTourMenuItem({ className, onDone }: { className?: string; onDone?: () => void }) {
  const s = useTour();
  return <button type="button" className={className} data-tour-menu-item onClick={() => { onDone?.(); act(openTour); }}>{tourMenuLabel(s.loaded ? s : INITIAL_TOUR_STATE)}</button>;
}

/** Footer controls: Start / Resume / Restart. Restart only resets tour progress. */
export function DemoTourControls() {
  const s = useTour();
  if (!s.loaded) return null;
  const label = s.status === "paused" ? "Resume test steps" : s.status === "active" ? "Test steps in progress" : s.status === "done" ? "Test steps done: restart" : "Test steps";
  return <span className={styles.controls}>
    <button type="button" id="demo-tour-launch" className="hd-btn hd-btn--outline hd-btn--sm" disabled={s.status === "active"} onClick={() => act(s.status === "done" ? restartTour : startTour)}>{label}</button>
    {(s.status === "paused" || s.status === "active") && <button type="button" className="hd-btn hd-btn--ghost hd-btn--sm" onClick={() => act(restartTour)}>Restart from step 1</button>}
    {(s.status !== null || s.inviteDismissed) && <button type="button" className="hd-btn hd-btn--ghost hd-btn--sm" onClick={() => commit(resetTour())} title="Clears only the tour's saved progress">Reset tour</button>}
  </span>;
}

/** Mount once in the root layout. */
export function DemoTour() {
  const s = useTour();
  const pathname = usePathname() ?? "/";
  const step = TOUR_STEPS[s.step] ?? TOUR_STEPS[0]!;
  const active = s.loaded && s.status === "active";
  const onPage = step.match(pathname);
  const [modalOpen, setModalOpen] = useState(false);
  const [lift, setLift] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  const listBtn = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const [rearm, setRearm] = useState(0);
  const { highlightStyle, targetFound, settled } = useTourHighlight({ enabled: active && !modalOpen, onPage, targets: step.targets, highlightKey: `${step.id}|${pathname}|${rearm}` });

  // Track native modals (tour yields to them) and the fixed mobile booking bar (tour sits above it).
  useEffect(() => {
    if (!s.loaded) return;
    let raf = 0;
    const sync = () => {
      raf = 0;
      setModalOpen(!!document.querySelector("dialog[open]"));
      const bar = document.querySelector('[class*="mobileBar"]');
      setLift(bar && visible(bar) && getComputedStyle(bar).position === "fixed" ? Math.round(bar.getBoundingClientRect().height) : 0);
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(sync); };
    schedule();
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    window.addEventListener("resize", schedule);
    return () => { mo.disconnect(); window.removeEventListener("resize", schedule); if (raf) cancelAnimationFrame(raf); };
  }, [s.loaded, pathname]);

  useEffect(() => { if (focusCard && active && !modalOpen) { focusCard = false; headingRef.current?.focus({ preventScroll: true }); } });

  const listOpenRef = useRef(false);
  listOpenRef.current = listOpen;
  useEffect(() => { if (!active) setListOpen(false); }, [active]);
  const minimise = () => { commit(pauseTour(state)); requestAnimationFrame(() => requestAnimationFrame(focusLauncher)); };

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      const a = document.activeElement;
      if (a && a !== document.body && !cardRef.current?.contains(a)) return;
      e.preventDefault();
      if (listOpenRef.current) { setListOpen(false); requestAnimationFrame(() => listBtn.current?.focus({ preventScroll: true })); return; }
      minimise();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active]);

  if (!s.loaded) return null;

  // Hidden unless the guide is active: no invitation and no floating launcher. A paused guide resumes from the nav menu.
  if (!active) return null;
  if (modalOpen) return null;

  const found = onPage && targetFound;
  const missing = !found && (!onPage || settled);
  const last = s.step === TOUR_STEPS.length - 1;
  return <>
    {highlightStyle && <div className={styles.ring} data-demo-tour-ring data-demo-tour-highlight aria-hidden="true" style={highlightStyle} />}
    <section ref={cardRef} className={styles.card} style={{ ["--tour-lift" as string]: `${lift}px` }} role="region" aria-labelledby="demo-tour-title" aria-describedby="demo-tour-body">
      <div className={styles.head}>
        <p className={styles.progress}>Step {s.step + 1} of {TOUR_STEPS.length} · demo only, no real money</p>
        <button type="button" className={`hd-btn hd-btn--outline hd-btn--sm ${styles.min}`} onClick={minimise} aria-label="Minimise test steps" title="Minimise (Esc)">Minimise</button>
      </div>
      <h2 id="demo-tour-title" ref={headingRef} tabIndex={-1} className={styles.title}>{step.title}</h2>
      <p id="demo-tour-body" className={styles.body}>{step.body}</p>
      {listOpen && <ol className={styles.list} aria-label="All test steps">
        {TOUR_STEPS.map((t, i) => <li key={t.id} className={styles.item} aria-current={i === s.step ? "step" : undefined}>
          <button type="button" className={styles.pick} onClick={() => { act((x) => goToStep(x, i)); setListOpen(false); }}>
            <span className={styles.itemTitle}>{i + 1}. {t.title}{i === s.step && <em className={styles.here}> (current)</em>}</span>
            <span className={styles.itemBrief}>{stepBrief(t)}</span>
          </button>
          {!t.match(pathname) && <Link className="hd-btn hd-btn--secondary hd-btn--sm" href={t.href} onClick={() => { act((x) => goToStep(x, i)); setListOpen(false); }} aria-label={`Go to page for ${t.title}`}>Go to page</Link>}
        </li>)}
      </ol>}
      {missing && <p className={styles.fallback} role="status">{step.fallback}</p>}
      <div className={styles.actions}>
        {s.step > 0 && <button type="button" className="hd-btn hd-btn--outline hd-btn--sm" onClick={() => act(backStep)}>Back</button>}
        {!onPage && <Link className="hd-btn hd-btn--secondary hd-btn--sm" href={step.href} onClick={() => setRearm((n) => n + 1)}>Go to page</Link>}
        <button type="button" className="hd-btn hd-btn--primary hd-btn--sm" onClick={() => { act(nextStep); if (last) { focusCard = false; requestAnimationFrame(() => requestAnimationFrame(focusLauncher)); } }}>{last ? "Finish" : "Next"}</button>
        <button ref={listBtn} type="button" className="hd-btn hd-btn--ghost hd-btn--sm" aria-expanded={listOpen} onClick={() => setListOpen((v) => !v)}>All steps</button>
        <button type="button" className="hd-btn hd-btn--ghost hd-btn--sm" onClick={() => { commit(pauseTour(state)); requestAnimationFrame(() => focusLauncher()); }}>Skip</button>
      </div>
    </section>
  </>;
}
