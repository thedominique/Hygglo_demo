"use client";

import React from "react";
import { useCurrency } from "./currency-provider";

/** Pass a total in canonical SEK, never an already-rounded converted daily price. */
export function Price({ amountSek, suffix, className }: { amountSek: number; suffix?: string; className?: string }) {
  const { format, currency, ratesDate } = useCurrency();
  const title = currency === "SEK" ? undefined : `Indicative conversion. ECB rates as of ${ratesDate}. Reservations are priced in SEK.`;
  return <span className={className} title={title}>{format(amountSek)}{suffix ? <span className="hd-muted">{suffix}</span> : null}</span>;
}
