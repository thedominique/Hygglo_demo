"use client";

import Link from "next/link";
import { useState } from "react";
import type { DemandResponse, DemoUser, ListingProvenanceSummary } from "@demo/contracts";
import { useSession } from "./session-provider";
import { useProfileLocation } from "./profile-location";
import { useLocalDemand, useProvenanceSummary, type LocalDemandView, type ProvenanceView } from "./local-demand-data";
import { CityPicker, DemandCard, profileCity, profileCityText } from "./local-demand-card";
import { loginHref } from "../lib/market-client";
import type { DemandCity } from "../lib/local-demand";
import styles from "./local-demand.module.css";

const outcomeLabels: Record<DemandResponse["diagnostics"]["searches"][number]["outcome"], string> = {
  missing: "No matching item (missing inventory)",
  date_unavailable: "Items exist, but not free on the chosen dates",
  filter_mismatch: "Items exist, but other filters excluded them",
  matches: "Found matching items",
  unclassified: "Could not be grouped by the rules",
};
const sourceLabels = { traditional: "Search bar", "ai-search": "AI search" } as const;

export function LocalDemandBoard() {
  const { user, loading, error } = useSession();
  return <main className={`wrap ${styles.board}`}>
    <header className={styles.head}>
      <h1>Demo dashboard</h1>
      <p>What people look for, how searches turn out and where listings come from. Only aggregate counts: no one’s search text or identity is shown.</p>
      <p>Every signed-in demo account sees the same numbers. This is a shared demo view, not an access-controlled admin.</p>
    </header>
    {loading ? <p role="status">Checking your session…</p>
      : error ? <p role="alert">We couldn’t check your sign-in. Refresh to try again.</p>
      : !user ? <div className={styles.prompt}><p>Demand counts are visible to signed-in demo accounts only.</p><Link className="hd-btn hd-btn--primary" href={loginHref("/demand")}>Sign in with a demo account</Link></div>
      : <DemandForUser key={user.id} user={user} />}
    <Methodology />
  </main>;
}

function DemandForUser({ user }: { user: DemoUser }) {
  const profile = useProfileLocation(user);
  const [chosen, setChosen] = useState<{ city: DemandCity | null } | null>(null);
  const fromProfile = profileCity(profile.location);
  const city = chosen ? chosen.city : fromProfile;
  const demand = useLocalDemand(user.id, city, 24, !profile.loading);
  const provenance = useProvenanceSummary(user.id);
  if (profile.loading) return <p role="status">Loading your city…</p>;
  const profileText = profileCityText(profile.location);
  return <>
    <DemandBoardView city={city} profileText={chosen ? null : profileText} noProfileCity={!fromProfile} onCity={(next) => setChosen({ city: next })} demand={demand} />
    <ProvenanceSection view={provenance} />
  </>;
}

/** Pure view for tests: every number shown is a server aggregate. */
export function DemandBoardView({ city, profileText, noProfileCity, onCity, demand }: {
  city: DemandCity | null; profileText: string | null; noProfileCity: boolean; onCity: (city: DemandCity | null) => void;
  demand: Pick<LocalDemandView, "data" | "loading" | "error" | "loadMore" | "retry">;
}) {
  const response = demand.data?.first ?? null;
  const minimum = response?.methodology.minimumDistinctAccounts ?? 3;
  const items = demand.data?.items ?? [];
  const searches = response?.diagnostics.searches ?? [];
  return <>
    <section className={styles.section} aria-labelledby="demand-groups-title" data-local-demand="board">
      <h2 id="demand-groups-title">{city ? `Demand in ${city}` : "Demand in all cities"}</h2>
      <CityPicker id="demand-city" value={city} onChange={onCity} allowAll />
      <p className={styles.muted}>{profileText ? `Your city: ${profileText} ` : noProfileCity && !city ? "We don’t know your city, so we show all cities. Choose one to narrow it down. " : ""}Below-threshold groups are listed here for transparency but are never suggested on Create listing.</p>
      {demand.error ? <div role="alert" className={styles.prompt}><p>Demand counts are unavailable right now. Searching, booking and listing still work.</p><button type="button" className="hd-btn hd-btn--outline" onClick={demand.retry}>Try again</button></div>
        : !response ? <p role="status">Loading demand…</p>
        : items.length === 0 ? <p className={styles.muted} data-local-demand="empty">No demand signals {city ? `in ${city} ` : ""}in the last 30 days.</p>
        : <>
          <p className={styles.muted} role="status">{response.total} {response.total === 1 ? "group" : "groups"} · {items.length} shown</p>
          <ul className={styles.cards}>{items.map((group) => <DemandCard key={`${group.intentId}-${group.city}`} group={group} minimum={minimum} showThreshold />)}</ul>
          {demand.data?.nextOffset !== null && <button type="button" className={`hd-btn hd-btn--outline ${styles.more}`} disabled={demand.loading} onClick={demand.loadMore}>{demand.loading ? "Loading…" : "Show more groups"}</button>}
        </>}
    </section>
    {response && <section className={styles.section} aria-labelledby="demand-searches-title" data-local-demand="searches">
      <h2 id="demand-searches-title">How settled searches turned out</h2>
      <p className={styles.muted}>Searches signed-in accounts ran on purpose, after their results loaded, for {response.city ?? "all cities"}, last {response.methodology.windowDays} days. Each account counts once per search intent, city and day.</p>
      {searches.length === 0 ? <p className={styles.muted}>No settled searches recorded yet.</p> : <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Search outcomes table"><table className={styles.table}>
        <thead><tr><th scope="col">Search type</th><th scope="col">Outcome</th><th scope="col">Count</th></tr></thead>
        <tbody>{searches.map((row) => <tr key={`${row.source}-${row.outcome}`}><td>{sourceLabels[row.source]}</td><td>{outcomeLabels[row.outcome]}</td><td>{row.count}</td></tr>)}</tbody>
      </table></div>}
      {response.methodology.description && <p className={styles.muted}>{response.methodology.description}</p>}
    </section>}
  </>;
}

const provenanceRows: { heading: string; rows: [keyof ListingProvenanceSummary, string][] }[] = [
  { heading: "Who created the listing", rows: [["mock", "Seeded demo listings"], ["user", "Created by demo accounts"]] },
  { heading: "How the description was written", rows: [["manual", "Written by hand"], ["ai", "AI suggestion, used as is"], ["ai_edited", "AI suggestion, then edited"], ["unknown", "Not recorded (older listings)"]] },
];
/** Active catalogue listings by origin. Counts only: no listing, owner or photo is identified. */
export function ProvenanceSection({ view }: { view: ProvenanceView }) {
  return <section className={styles.section} aria-labelledby="demand-provenance-title" data-local-demand="provenance">
    <h2 id="demand-provenance-title">Where listings come from</h2>
    <p className={styles.muted}>Active listings in the catalogue right now. AI suggestions only count as AI when the listing was published from a verified suggestion.</p>
    {view.error ? <p className={styles.muted} role="status">Listing origins are unavailable right now.</p>
      : !view.summary ? <p role="status">Loading listing origins…</p>
      : <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Listing origins table"><table className={styles.table}>
        {provenanceRows.map((group) => <tbody key={group.heading}>
          <tr><th scope="rowgroup" colSpan={2}>{group.heading}</th></tr>
          {group.rows.map(([key, label]) => <tr key={key}><td>{label}</td><td>{view.summary![key]}</td></tr>)}
        </tbody>)}
      </table></div>}
  </section>;
}

export function Methodology() {
  return <section id="how-it-works" className={styles.section} aria-labelledby="demand-method-title">
    <h2 id="demand-method-title">How this works</h2>
    <ol className={styles.rules}>
      <li>A signal is either a search a signed-in account ran on purpose (Enter, the Search button or applying an AI search) that found nothing, or a wanted post. Typing, pauses, opening a search link, loading, errors and empty searches never count.</li>
      <li>Fixed rules (rules-v1, no AI) group similar searches by normalised words, category and city into one item. Raw search text is never shown to anyone.</li>
      <li>Missing inventory means no listing matched at all. If items matched but were booked on the chosen dates, that is date unavailability and is counted separately, not as missing inventory.</li>
      <li>An item is suggested on Create listing only when at least 3 different accounts asked for it in the last 30 days. Each account counts once per item, city and day.</li>
      <li>Searches from the search bar and from AI search are both labelled with where they came from. AI search only fills in filters; demand grouping does not use AI.</li>
      <li>Demo accounts are shared by testers, so a count is accounts, not people. Nothing is generated, published or charged automatically.</li>
    </ol>
    <p className={styles.muted}>Demo diagnostics for signed-in accounts, not a hardened production analytics system.</p>
  </section>;
}
