"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { keepInputVisible } from "./keep-input-visible";
import { ProviderLogo } from "./provider-logo";
import { cleanDemoMobile, validDemoMobile } from "../lib/qr-checkout";
import { BANKID_TEST_LABEL, BANKID_TEST_DETAIL } from "../lib/checkout-identity";
import { formatSek } from "./listing-booking-flow";
import styles from "./listing-booking.module.css";

export function CheckoutReveal({ open, children, name }: { open: boolean; children: ReactNode; name: string }) {
  return <div className={styles.checkoutReveal} data-checkout-reveal={name} data-open={open} aria-hidden={!open} inert={!open}>
    <div className={styles.checkoutRevealInner}>{children}</div>
  </div>;
}

export function CheckoutMethod({ selected, onSelect, balanceOre, totalOre, mobile, onMobile, disabled = false, bankidTestAvailable = false, bankidTestSelected = false, onBankidTest, showPhone = false }: {
  selected: "swish" | "wallet" | null; onSelect: (method: "swish" | "wallet") => void;
  balanceOre: number | null; totalOre: number; mobile: string; onMobile: (value: string) => void; disabled?: boolean;
  bankidTestAvailable?: boolean; bankidTestSelected?: boolean; onBankidTest?: (selected: boolean) => void;
  /** Phone-only client-side dummy number field; never persisted or sent. */
  showPhone?: boolean;
}) {
  const insufficient = balanceOre !== null && balanceOre < totalOre;
  const needsSwish = selected === "swish" || (selected === "wallet" && insufficient);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => { stop.current?.(); stop.current = null; }, []);
  return <div className={styles.methodSection}>
    <div role="group" aria-label="Payment method" className={styles.methodChoices}>
      <button type="button" className="hd-btn hd-btn--outline" data-payment-method="swish" aria-pressed={selected === "swish"} disabled={disabled} onClick={() => onSelect("swish")}><ProviderLogo provider="swish" />Swish</button>
      {(balanceOre ?? 0) > 0 ? <button type="button" className="hd-btn hd-btn--outline" data-payment-method="wallet" aria-pressed={selected === "wallet"} aria-describedby={insufficient ? "wallet-insufficient" : undefined} disabled={disabled} onClick={() => onSelect("wallet")}>Wallet</button> : null}
    </div>
    {(balanceOre ?? 0) > 0 ? <p className={styles.muted} id="wallet-insufficient">{formatSek(balanceOre!)} available{insufficient ? `. Choose Wallet to use ${formatSek(balanceOre!)} and pay the remaining ${formatSek(totalOre - balanceOre!)} with Swish.` : ". Your wallet can cover the full amount."}</p> : null}
    <CheckoutReveal open={needsSwish} name="phone">{showPhone ? <label className="hd-field"><span className="hd-field__label">Demo mobile number</span>
      <input className={`hd-input ${styles.phoneInput}`} name="demo-mobile" aria-label="Demo mobile number" type="tel" inputMode="numeric" enterKeyHint="done" autoComplete="off" onFocus={e => { stop.current?.(); stop.current = keepInputVisible(e.currentTarget); }} onBlur={() => { stop.current?.(); stop.current = null; }} pattern="(?:07[0-9]{8}|467[0-9]{8})" maxLength={16} value={mobile} disabled={disabled || !needsSwish || !showPhone} onChange={e => onMobile(cleanDemoMobile(e.target.value))} aria-invalid={mobile.length > 0 && !validDemoMobile(mobile) ? true : undefined} placeholder="0701234567" />
    </label> : null}
      {selected === "swish" && (bankidTestAvailable || bankidTestSelected) && onBankidTest ? <div>
        <label><input type="checkbox" name="bankid-test" checked={bankidTestSelected} disabled={disabled || selected !== "swish"} onChange={event => onBankidTest(event.target.checked)} /> {BANKID_TEST_LABEL}</label>
        <p className={styles.muted}>{BANKID_TEST_DETAIL}</p>
        {bankidTestSelected && !bankidTestAvailable ? <p role="alert">BankID TEST is no longer available. Uncheck verification to explicitly choose the legacy simulator flow, or return later.</p> : null}
      </div> : null}
    </CheckoutReveal>
  </div>;
}
