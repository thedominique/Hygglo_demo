import Link from "next/link";
import type { DemandGroup, ProfileLocation } from "@demo/contracts";
import { DEMAND_CITIES, isDemandCity, sourceSummary, sourceTypes, thresholdProgress, type DemandCity } from "../lib/local-demand";
import styles from "./local-demand.module.css";

const locationSources: Record<ProfileLocation["source"], string> = {
  manual: "the city you chose in your account",
  device: "the city saved from your device location",
  listings: "where your listings are",
  rentals: "where you have rented",
  none: "",
};
/** Where the city came from, in words. Null when the profile has no honest city. */
export function profileCityText(location: ProfileLocation | null): string | null {
  if (!location?.city || location.source === "none" || location.confidence === "none") return null;
  return `${location.city}, from ${locationSources[location.source]}${location.confidence === "low" ? " (low confidence)" : ""}.`;
}
export function profileCity(location: ProfileLocation | null): DemandCity | null {
  return profileCityText(location) && isDemandCity(location?.city) ? location!.city : null;
}

export function CityPicker({ id, value, onChange, allowAll, autoFocus = false }: { id: string; value: DemandCity | null; onChange: (city: DemandCity | null) => void; allowAll: boolean; autoFocus?: boolean }) {
  return <div className={styles.cityRow}>
    <label htmlFor={id}>City</label>
    <select id={id} className="hd-select" autoFocus={autoFocus} value={value ?? ""} onChange={(event) => onChange(isDemandCity(event.target.value) ? event.target.value : null)}>
      <option value="">{allowAll ? "All cities" : "Choose a city"}</option>
      {[...DEMAND_CITIES, ...(value && !(DEMAND_CITIES as readonly string[]).includes(value) ? [value] : [])].map((city) => <option key={city} value={city}>{city}</option>)}
    </select>
  </div>;
}

/** One aggregated intent. Shows only server counts and the rule-based label, never anyone's search text. */
export function DemandCard({ group, minimum, headingLevel = 3, showThreshold = false }: { group: DemandGroup; minimum: number; headingLevel?: 2 | 3; showThreshold?: boolean }) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const types = sourceTypes(group);
  return <li className={styles.card} data-demand-intent={group.intentId} data-promotable={group.promotable}>
    <Heading>{group.label}</Heading>
    <ul className={styles.tags} aria-label="Signal sources">
      <li className={styles.tag}>{group.city}</li>
      {types.map((type) => <li key={type} className={`${styles.tag} ${styles.tagMuted}`}>{type}</li>)}
      {showThreshold && <li className={`${styles.tag} ${group.promotable ? "" : styles.tagMuted}`}>{group.promotable ? "Shown on Create listing" : "Below threshold"}</li>}
    </ul>
    <p><span className={styles.count}>{thresholdProgress(group, minimum)}</span></p>
    <p>{sourceSummary(group)}</p>
    {group.explanation && <p>{group.explanation}</p>}
  </li>;
}

export function MethodLink() {
  return <Link className={styles.link} href="/demand#how-it-works">How demand is counted</Link>;
}
