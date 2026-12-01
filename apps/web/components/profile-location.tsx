"use client";

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { profileCitySchema, type DemoUser } from "@demo/contracts";
import { ProfileLocationLoader, profileLocationExplanation, requestProfileDeviceCity } from "../lib/profile-location";
import styles from "./profile-location.module.css";

/** Reads coarse resolved city only; this hook never invokes browser geolocation. */
export function useProfileLocation(user: DemoUser | null) {
  const loader = useMemo(() => new ProfileLocationLoader(user?.id ?? null), [user?.id]);
  const state = useSyncExternalStore(loader.subscribe, loader.snapshot, loader.snapshot);
  useEffect(() => { void loader.refresh(); return loader.cancel; }, [loader]);
  return { ...state, refresh: loader.refresh, update: loader.update };
}

export function AccountLocationSettings({ user }: { user: DemoUser }) {
  // A keyed child clears form/busy state immediately on an account switch.
  return <LocationSettings key={user.id} user={user} />;
}
function LocationSettings({ user }: { user: DemoUser }) {
  const { location, loading, error, refresh, update } = useProfileLocation(user);
  const fieldId = useId();
  const [city, setCity] = useState("");
  const [locating, setLocating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const alive = useRef(true);
  const busy = loading || locating;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setCity(location?.manualCity ?? ""); }, [location?.manualCity]);
  const save = async () => {
    setSaved(false); setLocalError(null);
    if (await update({ manualCity: city ? profileCitySchema.parse(city) : null })) setSaved(true);
  };
  const locate = async () => {
    if (busy) return;
    setLocating(true); setLocalError(null); setSaved(false);
    try {
      const deviceCity = await requestProfileDeviceCity(navigator.geolocation);
      if (alive.current && await update({ deviceCity })) setSaved(true);
    } catch (failure) { if (alive.current) setLocalError(failure instanceof Error && failure.name !== "ZodError" ? failure.message : "Could not use your location."); }
    finally { if (alive.current) setLocating(false); }
  };
  return <section className={styles.settings} aria-labelledby={`${fieldId}-heading`} data-tour="profile-location">
    <div className={styles.heading}><h2 id={`${fieldId}-heading`}>Your city</h2><span className={styles.hint} tabIndex={0} aria-label="How your city is chosen" aria-describedby={`${fieldId}-priority`}>ⓘ<span className={styles.tooltip} id={`${fieldId}-priority`} role="tooltip">Chosen profile city → saved device city → your active listings → completed rentals. Suggestions never replace a chosen city.</span></span></div>
    <p className={styles.explanation}>Helps show relevant nearby demand. Your chosen city always takes priority.</p>
    <p className={styles.resolved} aria-live="polite">{location ? location.city ? <>Using <strong>{location.city}</strong> <span>· {location.source === "manual" ? "profile city" : location.source === "device" ? "saved device city" : `${location.source} suggestion`} · {location.confidence} confidence</span></> : "No city selected or inferred." : loading ? "Loading your city…" : "City unavailable."}</p>
    {location && <p className={styles.explanation}>{profileLocationExplanation(location)}</p>}
    {location?.mismatch && <p className={styles.nudge}>Your saved device city is {location.deviceCity}. Your profile city remains {location.manualCity}; update it only if you want to.</p>}
    <form className={styles.form} onSubmit={event => { event.preventDefault(); void save(); }}>
      <label htmlFor={fieldId}>Profile city</label>
      <div className={styles.controls}><select id={fieldId} value={city} disabled={busy} onChange={event => { setCity(event.target.value); setSaved(false); }}><option value="">No profile city</option>{(location?.cities ?? []).map(value => <option key={value} value={value}>{value}</option>)}</select><button className="hd-btn hd-btn--sm" type="submit" disabled={busy || !location || city === (location.manualCity ?? "")}>Save city</button>{location?.manualCity && <button className="hd-btn hd-btn--ghost hd-btn--sm" type="button" disabled={busy} onClick={() => { setSaved(false); void update({ manualCity: null }).then(ok => { if (ok) setSaved(true); }); }}>Clear profile city</button>}</div>
    </form>
    <div className={styles.controls}><button className="hd-btn hd-btn--ghost hd-btn--sm" type="button" disabled={busy || !location} onClick={() => { void locate(); }}>{locating ? "Finding your city…" : "Use my location"}</button>{location?.deviceCity && <button className="hd-btn hd-btn--ghost hd-btn--sm" type="button" disabled={busy} onClick={() => { setSaved(false); void update({ deviceCity: null }).then(ok => { if (ok) setSaved(true); }); }}>Clear saved device city</button>}</div>
    <p className={styles.privacy}>Optional. Only asks for browser permission when you click. Coordinates stay in this browser; only an approximate city (nearest of six supported city centres) is saved. Saved device city stays until you refresh or clear it.</p>
    {(localError || error) && <p className={styles.error} role="alert">{localError || error} <button type="button" disabled={busy} onClick={() => { setLocalError(null); void refresh(); }}>Retry city</button></p>}
    {saved && !error && <p className={styles.explanation} role="status">City preference saved.</p>}
  </section>;
}
