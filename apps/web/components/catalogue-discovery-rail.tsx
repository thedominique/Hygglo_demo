"use client";
import type { Category } from "@demo/contracts";
import { useEffect, useRef, useState, type RefObject } from "react";
import { OCCASIONS } from "../lib/catalogue-occasions";
import styles from "./catalogue-discovery-rail.module.css";

export type DiscoveryRailProps = {
  categories: Category[];
  category: string;
  occasion?: string;
  /** "" clears; selecting the active slug again passes "". */
  onCategory: (value: string) => void;
  onOccasion: (value: string) => void;
  filterCount: number;
  open: boolean;
  onToggleFilters: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
};

const RELATED: Record<string, string> = { audio: "party", home: "birthday-party", outdoors: "hiking-trip", outdoor: "hiking-trip", sports: "ski-trip", garden: "garden-barbecue" };
type Entry = ({ kind: "category" } & Category) | ({ kind: "occasion" } & (typeof OCCASIONS)[number]);

/** One flat sequence: each occasion follows its most related category; unplaced occasions are appended once. */
export function discoverySequence(categories: Category[]): Entry[] {
  const out: Entry[] = [];
  const used = new Set<string>();
  for (const item of categories) {
    out.push({ kind: "category", ...item });
    const occasion = OCCASIONS.find((o) => o.id === RELATED[item.slug]);
    if (occasion && !used.has(occasion.id)) { used.add(occasion.id); out.push({ kind: "occasion", ...occasion }); }
  }
  for (const occasion of OCCASIONS) if (!used.has(occasion.id)) out.push({ kind: "occasion", ...occasion });
  return out;
}

/** Category and occasion chips in ONE single-line row that scrolls inside itself; the Filters trigger stays first and fixed. */
export function CatalogueDiscoveryRail({ categories, category, occasion, onCategory, onOccasion, filterCount, open, onToggleFilters, triggerRef }: DiscoveryRailProps) {
  const railRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const measure = () => {
      const next = { start: rail.scrollLeft > 1, end: rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 1 };
      setEdges((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };
    measure();
    rail.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(rail);
    window.addEventListener("resize", measure);
    return () => { rail.removeEventListener("scroll", measure); observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [categories.length]);
  useEffect(() => {
    const rail = railRef.current;
    const active = rail?.querySelector<HTMLElement>('[data-value]:not([data-value=""])[aria-pressed="true"]');
    if (!rail || !active) return;
    const left = active.offsetLeft - rail.offsetLeft;
    if (left < rail.scrollLeft || left + active.offsetWidth > rail.scrollLeft + rail.clientWidth - 40) rail.scrollLeft = Math.max(0, left - 8);
  }, [category, occasion]);
  const unknown = category && !categories.some((item) => item.slug === category) ? [{ slug: category, name: category }] : [];
  const sequence = discoverySequence([...unknown, ...categories]);
  return (
    <div className={styles.group} role="group" aria-label="Categories and filters">
      <button ref={triggerRef} className={`hd-chip ${styles.trigger}`} type="button" aria-expanded={open} aria-controls="catalogue-filters" data-active-filters={filterCount} onClick={onToggleFilters}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>Filters{filterCount > 0 ? ` · ${filterCount}` : ""}</button>
      <div className={styles.wrap} data-more-start={edges.start} data-more-end={edges.end}>
        <div ref={railRef} className={styles.rail} data-discovery-rail="">
          <button type="button" className={styles.chip} data-kind="category" data-value="" aria-pressed={!category && !occasion} onClick={() => onCategory("")}>All categories</button>
          {sequence.map((entry) => entry.kind === "category" ? (
            <button key={`c-${entry.slug}`} type="button" className={styles.chip} data-kind="category" data-value={entry.slug} aria-pressed={category === entry.slug} onClick={() => onCategory(category === entry.slug ? "" : entry.slug)}>{entry.name}</button>
          ) : (
            <button key={`o-${entry.id}`} type="button" className={styles.chip} data-kind="occasion" data-value={entry.id} aria-label={`Occasion: ${entry.label}`} aria-pressed={occasion === entry.id} onClick={() => onOccasion(occasion === entry.id ? "" : entry.id)}>{entry.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}
