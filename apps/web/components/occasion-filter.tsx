"use client";
import { OCCASIONS } from "../lib/catalogue-occasions";
import styles from "./occasion-filter.module.css";

/** Single-select occasion chips. Clicking the selected chip, or "All occasions", clears the filter. */
export function OccasionFilter({ value, onChange }: { value?: string; onChange: (occasion: string) => void }) {
  return (
    <div className={styles.row} role="group" aria-label="Occasions">
      <button type="button" className={styles.chip} data-occasion="" aria-pressed={!value} onClick={() => onChange("")}><span className={styles.label}>All occasions</span></button>
      {OCCASIONS.map((occasion) => (
        <button key={occasion.id} type="button" className={styles.chip} data-occasion={occasion.id} aria-pressed={value === occasion.id} onClick={() => onChange(value === occasion.id ? "" : occasion.id)}>
          <span className={styles.label}>{occasion.label}</span>
        </button>
      ))}
    </div>
  );
}
