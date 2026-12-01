"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { Listing } from "@demo/contracts";
import { listingImages } from "../lib/listing-images";
import { Price } from "./currency-price";
import styles from "./rental-request.module.css";

const arrow = (direction: "left" | "right") => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{direction === "left" ? <path d="M19 12H5M11 6l-6 6 6 6" /> : <path d="M5 12h14M13 6l6 6-6 6" />}</svg>;

/** A quiet information line for an empty search, not a card. */
export function EmptySearchNotice({ message, onShowAll }: { message: string; onShowAll: (event: MouseEvent<HTMLAnchorElement>) => void }) {
  return <div className={styles.emptyNotice}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5M8.5 11h5" /></svg>
    <div>
      <h3>No items found this time.</h3>
      <p>{message} <a className={styles.emptyLink} href="/#catalogue" onClick={onShowAll}>See all demo items →</a></p>
    </div>
  </div>;
}

/** A minimal card: photo, category, title, city and price per day only. */
type Slide = { item: Listing; category: string };

/** Horizontal suggestion carousel: swipe or scroll on touch, arrow buttons with a fine pointer, keyboard scrolling on the focused track. */
function SuggestionCarousel({ id, title, intro, label, slides, footer }: { id: string; title: string; intro: string; label: string; slides: Slide[]; footer?: ReactNode }) {
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  const measure = useCallback(() => {
    const node = track.current;
    if (!node) return;
    setEdges({ start: node.scrollLeft <= 1, end: node.scrollLeft + node.clientWidth >= node.scrollWidth - 1 });
  }, []);
  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure, slides.length]);
  if (!slides.length) return null;
  const move = (direction: number) => {
    const node = track.current;
    if (!node) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollBy({ left: direction * Math.max(240, node.clientWidth * 0.8), behavior: reduce ? "auto" : "smooth" });
  };
  const scrollable = !(edges.start && edges.end);
  return <section className={styles.related} aria-labelledby={id} data-suggestions={id}>
    <div className={styles.relatedHead}>
      <div><h2 id={id}>{title}</h2><p>{intro}</p></div>
      {scrollable && <div className={styles.relatedNav}>
        <button type="button" className="hd-btn hd-btn--outline hd-btn--icon hd-btn--sm" aria-label="Previous suggestions" disabled={edges.start} onClick={() => move(-1)}>{arrow("left")}</button>
        <button type="button" className="hd-btn hd-btn--outline hd-btn--icon hd-btn--sm" aria-label="Next suggestions" disabled={edges.end} onClick={() => move(1)}>{arrow("right")}</button>
      </div>}
    </div>
    <div ref={track} className={styles.track} onScroll={measure} role="list" aria-label={label} tabIndex={scrollable ? 0 : undefined}>
      {slides.map(({ item, category }) => {
        const image = listingImages(item).images[0];
        return <article key={item.id} role="listitem" className={styles.slide} data-listing-id={item.id}>
          <Link prefetch={false} href={`/listings/${item.id}`} className={styles.slideMedia} tabIndex={-1} aria-hidden="true">{image && <img src={image.src} alt="" loading="lazy" decoding="async" draggable={false} />}</Link>
          <div className={styles.slideBody}>
            <p className={styles.slideCategory}>{category}</p>
            <h3><Link prefetch={false} href={`/listings/${item.id}`}>{item.title}</Link></h3>
            <p className={styles.slideMeta}>{item.city} · <Price amountSek={item.dailyPriceSek} suffix=" / day" /></p>
          </div>
        </article>;
      })}
    </div>
    {footer}
  </section>;
}

export type ExpandAction = { key: string; label: string; onExpand: () => void };
/** Alternatives below the main search results; nothing changes until an Expand action is clicked. */
export function CatalogueAlternatives({ slides, actions, status, onRetry }: { slides: Slide[]; actions: ExpandAction[]; status: "idle" | "loading" | "ready" | "error"; onRetry: () => void }) {
  if (status === "loading") return <p className={styles.altStatus} role="status" data-alternatives="loading">Looking for related options…</p>;
  if (status === "error") return <div className={styles.altStatus} role="alert" data-alternatives="error"><p>Related options couldn’t load. Your search results above are unaffected.</p><button type="button" className="hd-btn hd-btn--outline hd-btn--sm" onClick={onRetry}>Try again</button></div>;
  if (status !== "ready" || !slides.length) return null;
  return <SuggestionCarousel id="catalogue-alternatives" title="Outside your search" intro="From a broader search, outside your exact filters." label="Related items outside your search" slides={slides}
    footer={actions.length > 0 && <div className={styles.expand} role="group" aria-labelledby="expand-search-title"><p id="expand-search-title">Expand your search</p>{actions.map((action) => <button key={action.key} type="button" className="hd-btn hd-btn--outline hd-btn--sm" onClick={action.onExpand}>{action.label}</button>)}</div>} />;
}

export type RequestSearchSource = "traditional" | "ai-search";
/** Wanted-request entry point. searchSource is the interface of the search on screen, carried to the POST as client-reported metadata. */
export function RentalRequestPrompt(props: { query?: string; city?: string; category?: string; startDate?: string; endDate?: string; searchSource?: RequestSearchSource }) {
  const query = props.query?.trim();
  const carried = (["city", "category", "startDate", "endDate", "searchSource"] as const).filter((key) => props[key]);
  return <aside className={styles.ask} aria-labelledby="still-looking">
    <div className={styles.askText}>
      <h2 id="still-looking">Can’t find what you need?</h2>
      <p>Post a wanted request. It shows other members what people need, so someone who has the item can list it. There is no guarantee anyone will. Posting needs a fictional demo account.</p>
      <Link href="/requests" className={styles.askLink}>Browse what people are looking for</Link>
    </div>
    <form className={styles.askForm} action="/requests/new" method="get">
      <label className="hd-field"><span className="hd-field__label">What do you need?</span><input key={query ?? ""} className="hd-input" name="title" maxLength={160} placeholder="Looking for a cargo bike" defaultValue={query ? `Looking for ${query}`.slice(0, 160) : ""} /></label>
      {carried.map((key) => <input key={key} type="hidden" name={key} value={props[key]} />)}
      <button type="submit" className="hd-btn hd-btn--primary">Post request {arrow("right")}</button>
    </form>
  </aside>;
}
