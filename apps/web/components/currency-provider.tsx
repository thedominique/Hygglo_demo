"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { CURRENCY_PREFERENCE_KEY, formatCurrency, isCurrency, parseCurrencyRates, type Currency, type CurrencyRates } from "../lib/currency";
import { suggestCurrency } from "../lib/currency-regions";
import { useLocation } from "./location-provider";

export type CurrencyStatus = "loading" | "ready" | "unavailable";
type CurrencyContextValue = {
  /** Effective display currency. Always SEK if there is no validated exchange-rate data. */
  currency: Currency;
  selectedCurrency: Currency;
  format: (amountSek: number) => string;
  ratesDate: string | null;
  status: CurrencyStatus;
  isManual: boolean;
  setCurrency: (currency: Currency) => void;
  useAutomaticCurrency: () => Promise<void>;
  retryRates: () => void;
};
const CurrencyContext = createContext<CurrencyContextValue | null>(null);

const sekOnly: CurrencyContextValue = {
  currency: "SEK", selectedCurrency: "SEK", format: (amount) => formatCurrency(amount, "SEK", null),
  ratesDate: null, status: "ready", isManual: false,
  setCurrency: () => {}, useAutomaticCurrency: async () => {}, retryRates: () => {},
};

/** Currency selection is removed from this demo: no stored override, FX request or location-based conversion. */
export function CurrencyProvider({ children, enabled = false }: { children: ReactNode; enabled?: boolean }) {
  return enabled ? <SelectableCurrencyProvider>{children}</SelectableCurrencyProvider>
    : <CurrencyContext.Provider value={sekOnly}>{children}</CurrencyContext.Provider>;
}

function SelectableCurrencyProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [manual, setManual] = useState<Currency | null>(null);
  const [rates, setRates] = useState<CurrencyRates | null>(null);
  const [status, setStatus] = useState<CurrencyStatus>("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // The initial server/client render stays SEK; locale is never treated as location.
    try {
      const saved = localStorage.getItem(CURRENCY_PREFERENCE_KEY);
      if (isCurrency(saved)) setManual(saved);
    } catch { /* Storage may be disabled; the in-memory choice still works. */ }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    void fetch("/api/currency", {
      headers: { Accept: "application/json" },
      credentials: "omit",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6_000)]),
    }).then(async (response) => {
      if (!response.ok) throw new Error("Currency rates unavailable");
      const result = parseCurrencyRates(await response.json());
      if (!controller.signal.aborted) { setRates(result); setStatus("ready"); }
    }).catch(() => {
      if (!controller.signal.aborted) { setRates(null); setStatus("unavailable"); }
    });
    return () => controller.abort();
  }, [attempt]);

  const automatic = useMemo(() => location.coords ? suggestCurrency(location.coords) : "SEK", [location.coords]);
  const selectedCurrency = manual ?? automatic;
  const currency = rates ? selectedCurrency : "SEK";
  const setCurrency = useCallback((next: Currency) => {
    if (!isCurrency(next)) return;
    setManual(next);
    try { localStorage.setItem(CURRENCY_PREFERENCE_KEY, next); } catch { /* Optional storage. */ }
  }, []);
  const useAutomaticCurrency = useCallback(async () => {
    setManual(null);
    try { localStorage.removeItem(CURRENCY_PREFERENCE_KEY); } catch { /* Optional storage. */ }
    await location.requestLocation();
  }, [location.requestLocation]);
  const format = useCallback((amountSek: number) => formatCurrency(amountSek, currency, rates), [currency, rates]);
  const retryRates = useCallback(() => setAttempt((value) => value + 1), []);
  return <CurrencyContext.Provider value={{ currency, selectedCurrency, format, ratesDate: rates?.date ?? null,
    status, isManual: manual !== null, setCurrency, useAutomaticCurrency, retryRates }}>{children}</CurrencyContext.Provider>;
}

export function useCurrency(): CurrencyContextValue {
  const context = useContext(CurrencyContext);
  if (!context) throw new Error("useCurrency must be inside CurrencyProvider");
  return context;
}
