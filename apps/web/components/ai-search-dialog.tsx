"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import type { Category } from "@demo/contracts";
import { askAssistant, fetchAiConfig, filterChips, hasAnyFilter, MAX_MESSAGE, sanitizeAssistFilters, type AssistFilters, type AssistMissing } from "../lib/ai-search";
import { InfoTip } from "./info-tip";
import styles from "./ai-search-dialog.module.css";

const sparkleIcon = <svg viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M13 2C14.8 9.5 17.5 12.2 25 14c-7.5 1.8-10.2 4.5-12 12C11.2 18.5 8.5 15.8 1 14 8.5 12.2 11.2 9.5 13 2Z" /><path fill="currentColor" d="M24 18c1 4.4 2.6 6 7 7-4.4 1-6 2.6-7 7-1-4.4-2.6-6-7-7 4.4-1 6-2.6 7-7Z" /></svg>;
const searchSparkleIcon = <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19.9 15.6A8 8 0 1 1 13.4 9.1" /><path d="m17.7 22.7 7.3 7.3" /><path fill="currentColor" strokeWidth="1.5" d="M24 1.5Q24.8 7.2 30.5 8Q24.8 8.8 24 14.5Q23.2 8.8 17.5 8Q23.2 7.2 24 1.5Z" /></svg>;
const sendIcon = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6" /></svg>;

type Turn = { id: number; role: "user" | "assistant"; text: string; mode?: "ai" | "rules"; notice?: string; issues?: string[] };
const greeting = "Describe what you need.";
const greetingHelp = "Give item, place and dates, in English or Swedish. Matching is rule-based, not AI; chat is not saved.";
export const placeholderExamples = ["I need a bike next week", "I’m going fishing with friends and need fishing equipment", "I’m renovating my bathroom and need a drill tomorrow"];

/** Types example prompts as a placeholder only; stops while focused or non-empty, static when motion is reduced. */
export function useTypedPlaceholder(active: boolean): string {
  const [text, setText] = useState(placeholderExamples[0]);
  useEffect(() => {
    if (!active || typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setText(placeholderExamples[0]); return; }
    let example = 0, length = 0, timer: ReturnType<typeof setTimeout>;
    const step = () => {
      const full = placeholderExamples[example];
      if (length < full.length) { length += 1; setText(full.slice(0, length)); timer = setTimeout(step, 45); }
      else timer = setTimeout(() => { example = (example + 1) % placeholderExamples.length; length = 0; step(); }, 1800);
    };
    step();
    return () => clearTimeout(timer);
  }, [active]);
  return text;
}
const missingHelp: Record<AssistMissing, string> = { item: "What item", location: "Where", dates: "Which dates" };

export function AiSearchInline({ filters, categories, cities, today, onApply }: {
  filters: AssistFilters; categories: Category[]; cities: string[]; today: string; onApply: (filters: AssistFilters) => void;
}) {
  const [open, setOpen] = useState(false);
  const [docked, setDocked] = useState(false);
  const [aboveHeader, setAboveHeader] = useState(false);
  const [navSlot, setNavSlot] = useState<HTMLElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [reservedHeight, setReservedHeight] = useState(0);
  const pathname = usePathname();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const navTriggerRef = useRef<HTMLButtonElement>(null);
  const revealRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const idRef = useRef(0);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [current, setCurrent] = useState<AssistFilters>(filters);
  const [missing, setMissing] = useState<AssistMissing[]>([]);
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null);
  const [touched, setTouched] = useState(false);
  const titleId = useId();
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      const max = Math.min(150, Math.round(window.innerHeight * 0.4));
      const next = Math.min(el.scrollHeight, max);
      el.style.height = `${next}px`;
      el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
    };
    fit();
    window.addEventListener("resize", fit);
    // Wrap changes when the panel docks or undocks without a window resize; react to width only, so height changes never loop.
    let width = el.clientWidth;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { if (el.clientWidth !== width) { width = el.clientWidth; fit(); } });
    observer?.observe(el);
    return () => { window.removeEventListener("resize", fit); observer?.disconnect(); };
  }, [draft, open]);
  const placeholder = useTypedPlaceholder(open && !touched && !draft);
  const categoryName = (slug: string) => categories.find((item) => item.slug === slug)?.name ?? slug;

  // Observe the original button against the header's lower edge, not just the viewport.
  // An offscreen button below the fold must never enable the navigation shortcut.
  useEffect(() => {
    setAboveHeader(false);
    setNavSlot(null);
    if (pathname !== "/") return;
    const header = document.querySelector<HTMLElement>("[data-site-header]");
    const trigger = triggerRef.current;
    const slot = document.querySelector<HTMLElement>("[data-ai-nav-slot]");
    if (!header || !trigger || !slot) return;
    setNavSlot(slot);
    let observer: IntersectionObserver | undefined;
    const measure = () => {
      const bottom = header.getBoundingClientRect().bottom;
      setHeaderHeight(bottom);
      observer?.disconnect();
      observer = new IntersectionObserver(([entry]) => {
        setAboveHeader(entry.boundingClientRect.bottom <= bottom);
      }, { rootMargin: `-${bottom}px 0px 0px 0px`, threshold: [0, 1] });
      observer.observe(trigger);
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(header);
    return () => { observer?.disconnect(); resize.disconnect(); };
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    // Wait for the reveal to become visible before moving keyboard focus into it.
    const focusFrame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    const controller = new AbortController();
    fetchAiConfig(controller.signal).then(setAiAvailable, () => { if (!controller.signal.aborted) setAiAvailable(null); });
    return () => { cancelAnimationFrame(focusFrame); controller.abort(); };
  }, [open]);

  useEffect(() => () => controllerRef.current?.abort(), []);
  useEffect(() => { const log = logRef.current; if (log) log.scrollTop = log.scrollHeight; }, [turns, busy]);

  function cancel() { controllerRef.current?.abort(); controllerRef.current = null; setBusy(false); }
  function close() { cancel(); setOpen(false); (aboveHeader ? navTriggerRef : triggerRef).current?.focus({ preventScroll: true }); }
  function toggle() {
    if (open && !docked) close();
    else { setDocked(false); if (!turns.length && !draft) setCurrent(filters); setOpen(true); }
  }
  function openFromNav() {
    if (open && docked) { close(); return; }
    if (!docked) setReservedHeight(revealRef.current?.getBoundingClientRect().height ?? 0);
    if (!turns.length && !draft) setCurrent(filters);
    setDocked(true);
    setOpen(true);
    // Only a deliberate activation moves focus; observing a scroll never does.
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }
  function clearChat() { cancel(); setTurns([]); setMissing([]); setIssues([]); setError(""); setDraft(""); setCurrent(filters); inputRef.current?.focus(); }

  async function send() {
    const message = draft.trim();
    if (!message || busy) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true); setError(""); setDraft("");
    setTurns((all) => [...all, { id: ++idRef.current, role: "user", text: message }]);
    try {
      const response = await askAssistant(message, current, controller.signal);
      if (controller.signal.aborted) return;
      const clean = sanitizeAssistFilters(response.filters, { categories: categories.map((item) => item.slug), cities, today });
      setCurrent(clean.filters); setIssues(clean.issues);
      setMissing(response.missing);
      setTurns((all) => [...all, { id: ++idRef.current, role: "assistant", text: response.message, mode: response.mode, notice: response.notice, issues: clean.issues }]);
    } catch (caught) {
      if (controller.signal.aborted) return;
      const status = (caught as { status?: number }).status;
      setError(status === 429 ? "Too many requests just now. Wait a moment and try again." : status === 0 ? "The assistant did not answer in time. Try again, or use the regular search." : "The assistant is unavailable right now. You can still use the regular search.");
      setDraft(message);
    } finally {
      if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); }
      // A cancelled request must not steal focus back from the collapsed trigger.
      if (!controller.signal.aborted) inputRef.current?.focus({ preventScroll: true });
    }
  }

  const chips = filterChips(current, categoryName);
  const canApply = hasAnyFilter(current) && !busy && issues.length === 0;

  return <section className={styles.entry} data-open={open} data-docked={docked} style={{ "--ai-header-bottom": `${headerHeight}px`, "--ai-reserved-height": `${reservedHeight}px` } as CSSProperties} onKeyDown={(event) => { if (open && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }}>
    <button ref={triggerRef} data-ai-original-trigger type="button" className={`hd-btn hd-btn--outline hd-btn--icon ${styles.trigger}`} aria-label="AI search" title="AI search" aria-expanded={open} aria-controls={titleId} onClick={toggle}>{searchSparkleIcon}</button>
    {navSlot && createPortal(<button ref={navTriggerRef} data-ai-nav-trigger data-visible={aboveHeader} type="button" className={`hd-btn hd-btn--outline hd-btn--icon ${styles.navTrigger}`} inert={!aboveHeader} aria-hidden={!aboveHeader} tabIndex={aboveHeader ? 0 : -1} aria-label="AI search" title="AI search" aria-expanded={open} aria-controls={titleId} onClick={openFromNav}>{searchSparkleIcon}</button>, navSlot)}
    <div ref={revealRef} className={styles.reveal} inert={!open} aria-hidden={!open}>
      <div className={styles.clip}>
        <section id={titleId} className={styles.body} aria-label="AI search conversation" data-ai-search-panel={open ? "open" : "closed"}>
          <div className={styles.composerRow}>
            <div className={styles.composer} data-busy={busy}>
              <span className={styles.icon}>{sparkleIcon}</span>
              <label htmlFor={`${titleId}-msg`} className={styles.srOnly}>Your message</label>
              <textarea ref={inputRef} id={`${titleId}-msg`} rows={1} maxLength={MAX_MESSAGE} value={draft} placeholder={placeholder} onPointerDown={() => setTouched(true)} onBlur={() => setTouched(false)} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key.length === 1 || event.key === "Backspace") setTouched(true); if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
              {busy ? <button type="button" className="hd-btn hd-btn--secondary hd-btn--icon" aria-label="Cancel" title="Cancel request" onClick={cancel}><span aria-hidden="true">■</span></button> : <button type="button" className="hd-btn hd-btn--primary hd-btn--icon" aria-label="Send" title="Send message" disabled={!draft.trim()} onClick={() => void send()}>{sendIcon}</button>}
            </div>
            <button type="button" className={`hd-btn hd-btn--ghost hd-btn--icon ${styles.close}`} aria-label="Close AI search" onClick={close}>×</button>
          </div>
          <p className={styles.greeting}><span>{greeting}</span><InfoTip label="What to include">{greetingHelp}</InfoTip></p>
          <div ref={logRef} className={styles.log} role="log" aria-live="polite" aria-label="Conversation" tabIndex={0}>

            {turns.map((turn) => <div key={turn.id} className={`${styles.turn} ${turn.role === "user" ? styles.user : styles.assistant}`}>
              <p>{turn.text}</p>
              {turn.role === "assistant" && turn.mode === "ai" && turn.notice && <p className={styles.meta}>{turn.notice}</p>}
              {turn.issues?.map((note) => <p key={note} className={styles.meta}>{note}</p>)}
            </div>)}
            {busy && <p className={`${styles.turn} ${styles.assistant} ${styles.pending}`} role="status"><span className={styles.icon}>{sparkleIcon}</span>Reading your message…</p>}
          </div>
          {error && <p className={styles.error} role="alert">{error}</p>}
          {issues.length > 0 && <div className={styles.error} role="alert"><p>Part of that was unusable, so nothing was applied. Please rephrase:</p><ul>{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul></div>}
          {chips.length > 0 && <div className={styles.summary}>
            <p className={styles.label}>Search I will apply</p>
            <ul className={styles.chips}>{chips.map((chip) => <li key={chip.key} className="hd-chip">{chip.label}</li>)}</ul>
            {missing.length > 0 && <p className={styles.meta}>Still open: {missing.map((item) => missingHelp[item].toLowerCase()).join(", ")}. Add it to narrow the search, or show items now.</p>}
            {!current.startDate && <p className={styles.meta}>No dates set, so availability is not checked.</p>}
            <button type="button" className={`hd-btn hd-btn--outline ${styles.apply}`} disabled={!canApply} onClick={() => { close(); onApply(current); }}>Show matching items</button>
          </div>}
          <div className={styles.foot}>
            {(turns.length > 0 || draft || error) && <button type="button" className="hd-btn hd-btn--ghost" onClick={clearChat}>Clear conversation</button>}
          </div>
        </section>
      </div>
    </div>
  </section>;
}
