"use client";

import Link from "next/link";
import { useState } from "react";
import type { DemoUser, ProfileLocation } from "@demo/contracts";
import { useSession } from "./session-provider";
import { useProfileLocation } from "./profile-location";
import { useLocalDemand, type LocalDemandView } from "./local-demand-data";
import { CityPicker, DemandCard, MethodLink, profileCity, profileCityText } from "./local-demand-card";
import { suggestionCards, type DemandCity } from "../lib/local-demand";
import styles from "./local-demand.module.css";

/** Mounted after the Create listing form. Signed-in only; renders nothing while unsettled or on failure. */
export function LocalDemandSuggestions() {
  const { user, loading } = useSession();
  if (loading || !user) return null;
  return <LocalDemandForUser key={user.id} user={user} />;
}

function LocalDemandForUser({ user }: { user: DemoUser }) {
  const profile = useProfileLocation(user);
  const [chosen, setChosen] = useState<DemandCity | null>(null);
  const [picking, setPicking] = useState(false);
  const fromProfile = profileCity(profile.location);
  const city = chosen ?? fromProfile;
  const demand = useLocalDemand(user.id, city, 3, !profile.loading && city !== null);
  if (profile.loading) return null;
  return <LocalDemandPanelView location={profile.location} city={city} chosen={chosen} onCity={setChosen} picking={picking} onPick={() => setPicking(true)} demand={demand} />;
}

/** Pure view, so tests can render each state without a browser. */
export function LocalDemandPanelView({ location, city, chosen, onCity, picking = false, onPick, demand }: {
  location: ProfileLocation | null; city: DemandCity | null; chosen: DemandCity | null; onCity: (city: DemandCity | null) => void; picking?: boolean; onPick?: () => void;
  demand: Pick<LocalDemandView, "data" | "loading" | "error">;
}) {
  const profileText = profileCityText(location);
  if (demand.error) return null; // fail open: the form above keeps working, no retry loop
  const response = demand.data?.first ?? null;
  const cards = suggestionCards(response);
  const minimum = response?.methodology.minimumDistinctAccounts ?? 3;
  return <section className={styles.panel} aria-labelledby="local-demand-title" data-local-demand="panel" aria-busy={demand.loading || undefined}>
    <div className={styles.head}>
      <h2 id="local-demand-title">People in your area are looking for…</h2>
      {city ? <p>{chosen || !profileText ? `Showing ${city}, the city you picked here.` : `Showing ${profileText}`} Counts come from signed-in demo accounts in the last 30 days.</p>
        : <p>We don’t know your city yet, so we won’t guess. Choose one to see what people there could not find.</p>}
    </div>
    {!city ? <div className={styles.prompt} data-local-demand="choose-city">
      <CityPicker id="local-demand-city" value={null} onChange={onCity} allowAll={false} />
      <p>This choice stays on this page. You can save a city in <Link className={styles.link} href="/account">your account</Link>.</p>
    </div> : <>
      {(picking || chosen !== null) && <CityPicker id="local-demand-city" value={city} onChange={onCity} allowAll={false} autoFocus={picking && chosen === null} />}
      {response && (cards.length ? <ul className={styles.cards}>{cards.map((group) => <DemandCard key={group.intentId} group={group} minimum={minimum} />)}</ul>
        : <p className={styles.muted} data-local-demand="none">Nothing in {city} has reached the threshold yet: {minimum} different accounts in 30 days.</p>)}
      {cards.length > 0 && <p className={styles.muted}>Have one of these? Give your listing a clear title, like the item name above. You review everything before publishing.</p>}
    </>}
    <div className={styles.links}><MethodLink />{city && !picking && chosen === null && onPick && <button type="button" className="hd-btn hd-btn--ghost" onClick={onPick}>Change city</button>}</div>
  </section>;
}
