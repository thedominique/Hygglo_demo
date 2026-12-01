"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { CatalogueResponse, Category, Listing } from "@demo/contracts";
import { ListingGallery } from "./listing-gallery";
import { CatalogueSkeleton } from "./catalogue-skeleton";
import { CatalogueAlternatives, EmptySearchNotice, RentalRequestPrompt } from "./rental-request-recommendations";
import galleryStyles from "./listing-gallery.module.css";
import { useLocation } from "./location-provider";
import { useSession } from "./session-provider";
import { Price } from "./currency-price";
import { useCataloguePages } from "./use-catalogue-pages";
import { useRecommendationImpressions } from "./use-recommendation-impressions";
import { useCatalogueDefaults } from "./use-catalogue-defaults";
import { allowAutomaticCatalogueLoad, cataloguePageParams, nearestCatalogueCity } from "../lib/catalogue-pager";
import { CatalogueDiscoveryRail } from "./catalogue-discovery-rail";
import { dateRangeError, emptyFilters, filtersFromUrl, type CatalogueFilters, type CatalogueSort } from "../lib/catalogue-search";
import { AiSearchInline } from "./ai-search-dialog";
import { OccasionFilter } from "./occasion-filter";
import { InfoTip } from "./info-tip";
import { useLocalDemandCapture } from "./local-demand-capture";
import { reconcileIntent, searchIntentKey, searchSourceFor, type SearchIntent } from "../lib/local-demand";
import { useCatalogueAlternatives } from "./use-catalogue-alternatives";
import { alternativeCards, expandLabel, hasSearchFilters } from "../lib/catalogue-alternatives";
import styles from "./catalogue-search.module.css";

const noCities: string[] = [];
const chevron = <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
function Select({ id, label, tip, value, onChange, className, children }: { id: string; label: string; tip?: ReactNode; value: string; onChange: (value: string) => void; className?: string; children: ReactNode }) {
  return <div className={`${styles.field} ${className ?? ""}`}>{tip ? <div className={styles.labelRow}><label htmlFor={id}>{label}</label>{tip}</div> : <label htmlFor={id}>{label}</label>}<div className={styles.selectWrap}><select id={id} name={id} value={value} onChange={(event) => onChange(event.target.value)}>{children}</select>{chevron}</div></div>;
}
/** Minimal catalogue card: photo, category, title, city and price per day only. */
export function ListingCard({ listing, categories }: { listing: Listing; categories: Category[] }) {
  const category = categories.find((item) => item.slug === listing.category);
  return <article className={`hd-card ${galleryStyles.card}`} data-listing-id={listing.id}>
    <ListingGallery listing={listing} />
    <div className={`hd-card__body ${galleryStyles.body}`}>
      <p className="hd-card__cat">{category?.name ?? listing.category}</p>
      <h3 className="hd-card__title"><Link prefetch={false} className={galleryStyles.title} href={`/listings/${listing.id}`}>{listing.title}</Link></h3>
      <div className={`hd-card__foot ${galleryStyles.bottom}`}><span className="hd-card__place"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M16 8c0 5-6 9-6 9S4 13 4 8a6 6 0 1 1 12 0Z" stroke="currentColor" strokeWidth="1.5" /><circle cx="10" cy="8" r="2" stroke="currentColor" strokeWidth="1.5" /></svg>{listing.city}</span><p className={galleryStyles.price}><strong><Price amountSek={listing.dailyPriceSek} /></strong><span> / day</span></p></div>
    </div>
  </article>;
}

export function CatalogueSearch({ initialPage, categories, initialFilters, invalidFilters, categoriesUnavailable, today, sessionHint = false, explicitCity = false, explicitDates = false }: {
  explicitCity?: boolean; explicitDates?: boolean; sessionHint?: boolean; initialPage: CatalogueResponse | null; categories: Category[]; initialFilters: CatalogueFilters; invalidFilters: boolean; categoriesUnavailable: boolean; listingsUnavailable: boolean; today: string;
}) {
  const { user, loading: sessionLoading, error: sessionError, refresh: retrySession } = useSession();
  const settled = useRef(false);
  if (!sessionLoading) settled.current = true;
  const sessionPending = Boolean(sessionError) || (sessionLoading && (sessionHint || settled.current || Boolean(user)));
  const defaults = useCatalogueDefaults({ initialFilters, initialCities: initialPage?.cities ?? noCities, explicitCity, explicitDates, today, identity: user?.id ?? "anonymous", ready: !sessionLoading && !sessionError && !invalidFilters });
  const filters = defaults.filters;
  const [open, setOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [datesOpen, setDatesOpen] = useState(false);
  const compactRef = useRef<HTMLButtonElement>(null);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const [invalid, setInvalid] = useState(invalidFilters);
  const location = useLocation();
  const [sortOnLocation, setSortOnLocation] = useState(false);
  const position = location.coords ?? undefined;
  const locating = location.status === "loading";
  const locationStatus = locating ? "Waiting for your browser’s location permission…" : location.error ? `${location.error} You can also filter by city.` : position ? "Location ready. Nearest sorting uses approximate distances." : "";
  const dateError = dateRangeError(filters.startDate, filters.endDate, today);
  const nearCity = nearestCatalogueCity(position);
  const query = cataloguePageParams(filters, 0, nearCity).toString();
  const initialQuery = cataloguePageParams(initialFilters).toString();
  const enabled = defaults.resolved && !sessionLoading && !sessionError && !invalid && !dateError;
  const pages = useCataloguePages(query, user?.id ?? "anonymous", enabled, initialPage, initialQuery, !sessionHint);
  // Only explicit searches (Enter, the Search button, a successful AI apply) may become demand signals.
  const [searchIntent, setSearchIntent] = useState<SearchIntent | null>(null);
  const intentSeq = useRef(0);
  const commitSearch = (source: SearchIntent["source"], next: CatalogueFilters) => { intentSeq.current += 1; setSearchIntent({ intentKey: searchIntentKey(next), fromKey: searchIntentKey(filters), source, seq: intentSeq.current }); };
  useEffect(() => { setSearchIntent((current) => reconcileIntent(current, filters)); }, [filters]);
  useLocalDemandCapture({ userId: user?.id ?? null, filters, queryKey: query, pageKey: pages.page && !sessionPending ? query : null, total: pages.page?.total ?? null, loading: pages.loading, error: Boolean(pages.error), enabled, intent: searchIntent });
  const results = sessionPending || !defaults.resolved ? [] : pages.page?.items ?? [];
  const total = pages.page?.total ?? 0;
  const cities = pages.page?.cities ?? initialPage?.cities ?? [];
  const personalised = Boolean(pages.page && pages.page.ranking.source !== "none");
  const sentinel = useRef<HTMLDivElement>(null);
  const filterCount = [filters.category, filters.occasion, filters.city, filters.startDate || filters.endDate, filters.sort !== "recommended"].filter(Boolean).length;
  const regionRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const activeFilters = Boolean(filters.q || filters.category || filters.occasion || filters.city || filters.startDate || filters.sort !== "recommended");

  useEffect(() => {
    const restore = () => {
      const parsed = filtersFromUrl(new URLSearchParams(window.location.search), today);
      defaults.restore(parsed ?? emptyFilters);
      setInvalid(!parsed);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [today, defaults.restore]);

  useEffect(() => {
    if (!(open || searchOpen || datesOpen) || !focusTarget) return;
    document.getElementById(focusTarget)?.focus();
    setFocusTarget(null);
  }, [open, searchOpen, datesOpen, focusTarget]);

  // An observer entry can load at most one page. Staying visible never drains the catalogue.
  useEffect(() => {
    const node = sentinel.current;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (!node || !enabled || !allowAutomaticCatalogueLoad(connection) || typeof IntersectionObserver === "undefined") return;
    let inside = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      if (entry.isIntersecting && !inside) void pages.pager.load();
      inside = entry.isIntersecting;
    }, { rootMargin: "600px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, pages.pager]);

  const update = useCallback((next: CatalogueFilters, manualCity = false) => {
    setInvalid(false);
    defaults.update(next, !dateRangeError(next.startDate, next.endDate, today), manualCity || next.city !== filtersRef.current.city);
  }, [today, defaults.update]);
  useEffect(() => {
    if (!sortOnLocation) return;
    if (location.status === "error") setSortOnLocation(false);
    if (location.status === "ready" && location.coords) {
      setSortOnLocation(false);
      update({ ...filtersRef.current, sort: "nearest" });
    }
  }, [location.status, location.coords, sortOnLocation, update]);
  // Bounded alternatives below the main results; see lib/catalogue-alternatives.ts for what each query may change.
  const searching = hasSearchFilters(filters);
  const identity = user?.id ?? "anonymous";
  const alternatives = useCatalogueAlternatives({ filters, primaryPage: sessionPending || !defaults.resolved ? null : pages.page, identity, enabled: enabled && !sessionPending && searching, nearCity });
  const categoryName = (slug: string) => categories.find((item) => item.slug === slug)?.name ?? slug;
  const primaryIds = new Set(results.map((item) => item.id));
  const cards = alternativeCards(alternatives.plans, alternatives.lists, primaryIds);
  const alternativeSlides = cards.map((card) => ({ item: card.listing, category: categoryName(card.listing.category) }));
  const expandActions = alternatives.plans.filter((plan) => cards.some((card) => card.kind === plan.kind)).map((plan) => ({
    key: plan.kind, label: expandLabel(plan, categoryName),
    // Explicit click only: applies exactly the filters this row was built from, so the controls above reflect it.
    onExpand: () => { update(plan.filters, plan.kind === "other-cities"); document.getElementById("catalogue")?.scrollIntoView?.({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" }); },
  }));
  const requestSource = searchSourceFor(searchIntent, filters);
  function submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); commitSearch("traditional", filters); update(filters); }
  function clear(event: React.MouseEvent<HTMLAnchorElement>) { event.preventDefault(); update({ ...emptyFilters }); }
  function locate() {
    setSortOnLocation(true);
    void location.requestLocation();
  }

  function openFilters() {
    returnFocus.current = triggerRef.current;
    setSearchOpen(false); setDatesOpen(false); setOpen(true);
  }
  function openSearch() {
    returnFocus.current = compactRef.current;
    setOpen(false); setDatesOpen(false); setSearchOpen(true); setFocusTarget("sheet-q");
  }
  function closeExtraPanel() {
    setSearchOpen(false); setDatesOpen(false);
    (returnFocus.current?.isConnected ? returnFocus.current : compactRef.current)?.focus();
    returnFocus.current = null;
  }
  function toggleDates() {
    if (datesOpen) { closeExtraPanel(); return; }
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : compactRef.current;
    setOpen(false); setSearchOpen(false); setDatesOpen(true); setFocusTarget("startDate");
  }
  function closeFilters() {
    const inside = regionRef.current?.contains(document.activeElement);
    setOpen(false);
    if (inside || document.activeElement === document.body) (returnFocus.current?.isConnected ? returnFocus.current : triggerRef.current)?.focus();
    returnFocus.current = null;
  }
  const ranking = pages.page?.ranking;
  // Private, best-effort outcome demo: only signed-in Recommended cards actually on screen.
  const resultsGrid = useRef<HTMLDivElement>(null);
  useRecommendationImpressions(resultsGrid, sessionPending ? null : user?.id, filters.sort, pages.page?.ranking.source, `${query}|${results.length}`);
  const recommendedWhy = ranking?.source === "hybrid" ? "Your rentals, similar renters, popularity." : ranking?.source === "history" ? "Your rentals and popularity." : ranking?.source === "collaborative" ? "Similar renters and popularity." : "Rental history; new items start neutral.";
  const sortHelp = `Recommended: ${recommendedWhy} Other sorts show all matches.`;
  const sortOptions = <><option value="recommended">Recommended for you</option><option value="price-asc">Price: low to high</option><option value="price-desc">Price: high to low</option><option value="availability">Next available day</option><option value="nearest">Nearest to me</option><option value="created-desc">Newest first</option><option value="created-asc">Oldest first</option></>;
  const whenText = filters.startDate ? (filters.endDate && filters.endDate !== filters.startDate ? `${filters.startDate} – ${filters.endDate}` : filters.startDate) : "Any dates";
  const cityOptions = <><option value="">All cities</option>{filters.city && !cities.includes(filters.city) && <option value={filters.city}>{filters.city}</option>}{cities.map((city) => <option key={city} value={city}>{city}</option>)}</>;

  return <>
    <form className={styles.panel} action="/" method="get" role="search" aria-label="Search the demo catalogue" onSubmit={submit}>
      <div className={`hd-search ${styles.bar}`}>
        <label className={`hd-search__field ${styles.query}`} htmlFor="q"><span className="hd-search__label">What</span><span className="hd-search__value"><input id="q" name="q" type="search" placeholder="What do you want to rent?" maxLength={100} value={filters.q} onChange={(event) => update({ ...filters, q: event.target.value })} /></span></label>
        <Select className={`hd-search__field ${styles.cityField}`} id="city" label="Near" value={filters.city} onChange={(city) => update({ ...filters, city }, true)}>{cityOptions}</Select>
        <button type="button" className={`hd-search__field ${styles.when}`} aria-expanded={datesOpen} aria-controls="catalogue-dates" aria-label={`When: ${whenText}`} onClick={toggleDates}><span className="hd-search__label">When</span><span className="hd-search__value"><span>{whenText}</span>{chevron}</span></button>
        <button className={`hd-btn hd-btn--primary ${styles.go}`} type="submit">Search</button>
      </div>
      <div className={`hd-search hd-search--compact ${styles.compact}`}>
        <button ref={compactRef} className={`hd-search__field ${styles.compactTrigger}`} type="button" aria-expanded={searchOpen} aria-controls="catalogue-compact-search" aria-label="Open search" onClick={openSearch}><span className="hd-search__value">{filters.q || "What do you want to rent?"}</span><span className="hd-search__label">{filters.city || "All cities"} · {whenText}</span></button>
        <button className={`hd-btn hd-btn--primary hd-btn--icon ${styles.go}`} type="button" aria-label="Search" aria-expanded={searchOpen} aria-controls="catalogue-compact-search" onClick={openSearch}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></button>
      </div>
      {searchOpen && <section id="catalogue-compact-search" className={`${styles.extraPanel} ${styles.compactSearch}`} aria-labelledby="compact-search-title" onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); closeExtraPanel(); } }}>
        <div className={styles.accordionHead}><h2 id="compact-search-title" className="h2">Search</h2><button type="button" className="hd-btn hd-btn--outline hd-btn--icon" aria-label="Close search" onClick={closeExtraPanel}>×</button></div>
        <div className={styles.dialogGrid}><div className={styles.field}><label htmlFor="sheet-q">What</label><input id="sheet-q" type="search" placeholder="What do you want to rent?" maxLength={100} value={filters.q} onChange={(event) => update({ ...filters, q: event.target.value })} /></div><Select id="sheet-city" label="Near" value={filters.city} onChange={(city) => update({ ...filters, city }, true)}>{cityOptions}</Select></div>
        <div className={styles.dialogFoot}><button type="button" className="hd-btn hd-btn--ghost" aria-expanded={datesOpen} aria-controls="catalogue-dates" onClick={toggleDates}>When: {whenText}</button><button type="button" className="hd-btn hd-btn--primary" onClick={closeExtraPanel}>Done</button></div>
      </section>}
      {datesOpen && <section id="catalogue-dates" className={styles.extraPanel} aria-labelledby="catalogue-dates-title" onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); closeExtraPanel(); } }}>
        <div className={styles.accordionHead}><h2 id="catalogue-dates-title" className="h2">Rental dates</h2><button type="button" className="hd-btn hd-btn--outline hd-btn--icon" aria-label="Close dates" onClick={closeExtraPanel}>×</button></div>
        <div className={styles.dateGrid}><div className={styles.field}><label htmlFor="startDate">Available from <span>(optional)</span></label><input id="startDate" name="startDate" type="date" min={today} value={filters.startDate} aria-invalid={dateError ? true : undefined} aria-describedby="date-help" onChange={(event) => update({ ...filters, startDate: event.target.value })} /></div><div className={styles.field}><label htmlFor="endDate">Until <span>(inclusive)</span></label><input id="endDate" name="endDate" type="date" min={filters.startDate || today} value={filters.endDate} aria-invalid={dateError ? true : undefined} aria-describedby="date-help" onChange={(event) => update({ ...filters, endDate: event.target.value })} /></div></div>
        <div className={styles.dialogFoot}><p id="date-help" className={styles.help} role={dateError ? "alert" : undefined}>{dateError || "Optional, up to 30 days. Choose or clear dates; availability may change before booking."}</p><button type="button" className="hd-btn hd-btn--ghost" onClick={() => update({ ...filters, startDate: "", endDate: "" })}>Any dates</button><button type="button" className="hd-btn hd-btn--primary" onClick={closeExtraPanel} disabled={Boolean(dateError)}>Done</button></div>
      </section>}
      <AiSearchInline filters={{ q: filters.q, category: filters.category, city: filters.city, startDate: filters.startDate, endDate: filters.endDate }} categories={categories} cities={cities} today={today} onApply={(next) => { commitSearch("ai-search", { ...filters, ...next, occasion: "" }); update({ ...filters, ...next, occasion: "" }); document.getElementById("catalogue")?.scrollIntoView?.({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" }); }} />
      <CatalogueDiscoveryRail categories={categories} category={filters.category} occasion={filters.occasion} onCategory={(category) => update({ ...filters, category, occasion: "" })} onOccasion={(occasion) => update({ ...filters, occasion, category: "" })} filterCount={filterCount} open={open} onToggleFilters={() => { if (open) closeFilters(); else openFilters(); }} triggerRef={triggerRef} />
      <section id="catalogue-filters" ref={regionRef} className={styles.accordion} data-open={open} aria-labelledby="filters-title" inert={!open} onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); closeFilters(); } }}>
        <div className={styles.accordionClip}>
          <div className={styles.accordionBody}>
            <div className={styles.accordionHead}><h2 id="filters-title" className={`h2 ${styles.accordionTitle}`}>Filters{filterCount > 0 && <span className="hd-badge">{filterCount}</span>}</h2><button type="button" className="hd-btn hd-btn--outline hd-btn--icon" aria-label="Close filters" onClick={closeFilters}>×</button></div>
            <fieldset className={styles.categories}><legend>Category</legend><div className={styles.categoryOptions}>
              {[{ slug: "", name: "All categories" }, ...(filters.category && !categories.some((item) => item.slug === filters.category) ? [{ slug: filters.category, name: filters.category }] : []), ...categories].map((item) => <label key={item.slug || "all"} className={styles.categoryOption}><input type="radio" name="sheet-category" value={item.slug} checked={filters.category === item.slug} onChange={() => update({ ...filters, category: item.slug, occasion: "" })} /><span>{item.name}</span></label>)}
            </div></fieldset>
            <fieldset className={styles.categories}><legend>Occasion</legend><OccasionFilter value={filters.occasion} onChange={(occasion) => update({ ...filters, occasion, category: "" })} /></fieldset>
            <div className={styles.help}><button className="hd-btn hd-btn--outline" type="button" disabled={locating} onClick={locate}>{locating ? "Finding location…" : "Use my location"}</button><InfoTip label="About location">Exact location stays here; only the nearest supported city is used.</InfoTip>{locationStatus && <p role="status">{locationStatus}</p>}</div>
            <div className={styles.dialogFoot}><button type="button" className="hd-btn hd-btn--ghost" onClick={() => update({ ...emptyFilters })} disabled={!activeFilters}>Clear all</button><button type="button" className="hd-btn hd-btn--primary" onClick={closeFilters} disabled={Boolean(dateError)}>{pages.loading ? "Finding results…" : `Show ${total} ${total === 1 ? "result" : "results"}`}</button></div>
          </div>
        </div>
      </section>
      {(activeFilters || dateError) && <div className={styles.tools}>{activeFilters && <a className="hd-btn hd-btn--ghost" href="/#catalogue" onClick={clear}>Clear filters</a>}{dateError && <p className={styles.inlineError} role="alert">{dateError}</p>}</div>}
    </form>
    {categoriesUnavailable && <p className="filter-notice" role="status">Category filters are temporarily unavailable. You can still search by name or city.</p>}
    {invalid ? <div className="state-panel" role="alert"><p className="state-kicker">Check your filters</p><h3>Those filters could not be read.</h3><p>Check your search and filters. Choose today or future dates, up to 30 days.</p><a className="text-link" href="/#catalogue" onClick={clear}>Clear filters →</a></div>
      : <>
        {sessionPending ? sessionLoading ? <div aria-busy="true" data-session-pending="true"><p className={styles.pageStatus} role="status">Checking your session… Your own listings stay out of the catalogue.</p><CatalogueSkeleton summary /></div> : <div className="state-panel" role="alert" data-session-pending="error"><h3>We couldn’t check your sign-in.</h3><button type="button" className="hd-btn hd-btn--outline" onClick={() => { void retrySession(); }}>Try again</button></div> : !defaults.resolved ? <div aria-busy="true" data-defaults-pending="true"><p className="sr-only" role="status">Preparing your search…</p><CatalogueSkeleton summary /></div> : <>
          <span className={styles.stateProbe} aria-hidden="true" data-personalized={personalised && filters.sort === "recommended"} data-ranking={ranking?.source ?? "none"} />
          <div className="results-summary"><p role="status">{pages.page ? <><strong>{total}</strong> {total === 1 ? "item" : "items"}{activeFilters ? " matching your filters" : ""} · {results.length} shown</> : "Finding items…"}</p><Select id="catalogue-sort" label="Sort by" tip={<InfoTip label="About sorting">{sortHelp}</InfoTip>} value={filters.sort} onChange={(sort) => update({ ...filters, sort: sort as CatalogueSort })} className={styles.resultSort}>{sortOptions}</Select></div>
          <p className="demo-catalogue-notice" role="note">Demo catalogue — fictional items and illustrative photos. No real money moves.</p>
          {dateError ? <div className="state-panel" role="status"><p>Choose a valid date range to see matching items.</p></div> : <>
            {(filters.sort === "availability" || filters.startDate) && pages.page && <div className={styles.availabilityStatus} role="note"><p>Availability checked for these results. A free day is not a confirmed reservation.</p></div>}
            {results.length > 0 && searching && <h2 className={styles.resultsTitle} id="catalogue-results-title">Search results</h2>}
            {results.length > 0 && <div ref={resultsGrid} className="hd-grid" aria-busy={pages.loading} aria-labelledby={searching ? "catalogue-results-title" : undefined}>{results.map((listing) => <ListingCard key={listing.id} listing={listing} categories={categories} />)}</div>}
            {pages.loading && !pages.page && <div aria-busy="true"><CatalogueSkeleton /></div>}
            {pages.loading && <p className={styles.pageStatus} role="status">{results.length ? "Loading more items…" : "Finding matching items…"}</p>}
            {pages.error && <div className="state-panel" role="alert"><p>{pages.error}</p><button type="button" className="hd-btn hd-btn--outline" onClick={() => { void pages.loadMore(); }}>Try again</button></div>}
            {!pages.loading && !pages.error && pages.page?.total === 0 && <EmptySearchNotice message="Try another search, city or date range." onShowAll={clear} />}
          </>}
          <div ref={sentinel} className={styles.pageMore} data-catalogue-sentinel="true">{!dateError && (pages.page?.nextOffset != null) && <button type="button" className="hd-btn hd-btn--outline" disabled={pages.loading || !enabled} onClick={() => { void pages.loadMore(); }}>{pages.loading ? "Loading…" : "Load more items"}</button>}</div>
          {!dateError && searching && pages.page && !pages.error && <div className={styles.emptySupport} data-search-support="true">
            <CatalogueAlternatives slides={alternativeSlides} actions={expandActions} status={alternatives.status} onRetry={alternatives.retry} />
            {(pages.page.total === 0 || alternativeSlides.length > 0) && <RentalRequestPrompt query={filters.q} city={filters.city} category={filters.category} startDate={filters.startDate} endDate={filters.endDate} searchSource={requestSource} />}
          </div>}
        </>}
      </>}
  </>;
}
