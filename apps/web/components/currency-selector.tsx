"use client";

import React, { useId } from "react";
import { CURRENCIES, CURRENCY_NAMES, isCurrency } from "../lib/currency";
import { useCurrency } from "./currency-provider";
import { useLocation } from "./location-provider";
import styles from "./currency-selector.module.css";

export function CurrencySelector({ className }: { className?: string }) {
  const id = useId();
  const { currency, selectedCurrency, status, ratesDate, isManual, setCurrency, useAutomaticCurrency, retryRates } = useCurrency();
  const location = useLocation();
  return <details className={[styles.root, className].filter(Boolean).join(" ")}>
    <summary className={styles.summary} aria-label={`Display currency: ${currency}. Change currency`}>
      <span aria-hidden="true">¤</span> {currency}
      {status === "unavailable" && <span className={styles.summaryNote}> · rates unavailable</span>}
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
    </summary>
    <div className={styles.panel}>
      <label htmlFor={id}>Display currency</label>
      <select id={id} className={styles.select} value={selectedCurrency} onChange={(event) => {
        if (isCurrency(event.target.value)) setCurrency(event.target.value);
      }} aria-describedby={`${id}-notice`}>
        {CURRENCIES.map((code) => <option key={code} value={code}>{code} — {CURRENCY_NAMES[code]}</option>)}
      </select>
      <button type="button" className={styles.autoButton} onClick={() => void useAutomaticCurrency()} disabled={location.status === "loading"}>
        {location.status === "loading" ? "Finding your location…" : "Auto / Use location"}
      </button>
      <p className={styles.explanation}>
        {isManual ? "Manual choice — location will not change it." : location.coords
          ? `Approximate nearby-region suggestion: ${selectedCurrency}. You can always choose another currency.`
          : "SEK is the default. Use location to suggest a nearby supported currency."}
      </p>
      <p className={styles.explanation}>Location is used only in this tab, never saved or sent to a server.</p>
      {location.error && <p className={styles.notice} role="status">{location.error}</p>}
      <div id={`${id}-notice`} className={styles.notice} role="status" aria-live="polite">
        {status === "unavailable" ? <>
          <p>Currency conversion is unavailable. Prices are shown in SEK.</p>
          <button type="button" className={styles.retry} onClick={retryRates}>Retry exchange rates</button>
        </> : status === "loading" ? <p>Loading exchange rates. Prices are shown in {currency}.</p>
          : <p>ECB reference rates as of <time dateTime={ratesDate!}>{ratesDate}</time>. Conversions are indicative.</p>}
        <p>Reservations are priced in SEK. Demo bookings are unpaid; no real payment is taken.</p>
      </div>
    </div>
  </details>;
}
