"use client";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { mintedPaymentChallengeSchema, type MintedPaymentChallenge } from "../lib/payment-challenge";
import { MarketApiError, marketRequest } from "../lib/market-client";
import { cachedPaymentQr, forgetPaymentQr } from "../lib/payment-qr-cache";
import { renderPaymentQrPng } from "../lib/payment-qr-style";
import { simulatorUrl } from "../lib/qr-checkout";
import { formatSek } from "./listing-booking-flow";
import styles from "./listing-booking.module.css";

export { setPaymentQrUser } from "../lib/payment-qr-cache";
function mint(userId: string, bookingId: string) {
  return cachedPaymentQr(userId, bookingId, () => marketRequest(`/bookings/${bookingId}/payment-challenge`, { method: "POST", headers: { "X-Demo-Expected-User": userId }, body: "{}" }).then(value => mintedPaymentChallengeSchema.parse(value)));
}
export function PaymentQr({ bookingId, userId, onUnavailable }: { bookingId: string; userId: string; onUnavailable?: () => void }) {
  const refreshStatus = useRef(onUnavailable); refreshStatus.current = onUnavailable;
  const [unavailable, setUnavailable] = useState(false);
  const [challenge, setChallenge] = useState<MintedPaymentChallenge | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    let live = true;
    setChallenge(null); setImage(null); setUrl(null); setError(null); setUnavailable(false);
    void mint(userId, bookingId).then(async value => {
      const link = simulatorUrl(window.location.origin, value.token);
      const data = await renderPaymentQrPng(QRCode, link);
      if (live) { setChallenge(value); setUrl(link); setImage(data); setClock(Date.now()); }
    }).catch(error => {
      if (!live) return;
      if (error instanceof MarketApiError && error.status === 409) {
        setUnavailable(true); setError("This QR link is no longer available. Checking the saved request: payment may already be processing or the request may have closed. No new payment will be created."); refreshStatus.current?.();
      } else setError("Couldn’t open the simulator link. Retry safely; this does not create a new booking or payment.");
    });
    const timer = setInterval(() => { if (live) setClock(Date.now()); }, 1000);
    return () => { live = false; clearInterval(timer); };
  }, [bookingId, userId, version]);
  const expired = challenge && (Date.parse(challenge.expiresAt) <= clock || challenge.status === "expired");
  const bankid = challenge?.identity?.mode === "bankid-test";
  const retry = () => { forgetPaymentQr(userId, bookingId); setVersion(v => v + 1); };
  return <section className={styles.qrPanel} aria-label="Scan with your phone camera">
    <h3 className={styles.heading}>Scan with your phone camera</h3>
    <p className={styles.qrHint}><svg className={styles.cameraIcon} data-camera-icon viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="24" y="6" width="26" height="46" rx="5" /><path d="M33 11h8" /><circle cx="37" cy="46" r="1.6" fill="currentColor" stroke="none" /><path d="M30 18v-3h3M44 18v-3h-3M30 36v3h3M44 36v3h-3" strokeWidth="2" /><path d="M33 22h3v3h-3zM38 22h3v3h-3zM33 28h3v3h-3zM39 29h2" strokeWidth="1.6" /><path d="M24 34c-6-2-11 0-13 6-2 6-3 12-3 18M24 48c-4 0-6 2-9 6" /><path d="M50 24c4 1 5 4 4 8 0 3-2 5-5 6" /></svg>{bankid ? <span>BankID test verification required.</span> : null}</p>
    {error ? <><p role="alert">{error}</p><button type="button" className="hd-btn hd-btn--outline" onClick={unavailable ? () => refreshStatus.current?.() : retry}>{unavailable ? "Check saved request status" : "Retry simulator link"}</button></> : !challenge ? <p role="status">Preparing your secure demo link…</p> : expired ? <><p role="status">This link expired. Refresh it if payment is still waiting.</p><button type="button" className="hd-btn hd-btn--outline" onClick={retry}>Refresh QR code</button></> : <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {image ? <img data-payment-qr="true" src={image} width={280} height={280} className={styles.scannableQr} alt="Scan with your phone camera to open the demo payment simulator" /> : null}
      <p className={styles.qrTotal} data-payment-total><strong>Total {formatSek(challenge.amountOre)}</strong></p>
      <p className={styles.muted}>Demo · no real money</p>
      {url ? <a className="hd-btn hd-btn--outline" href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Open simulator on this device</a> : null}
      <button type="button" className="hd-btn hd-btn--ghost" onClick={retry}>Refresh QR code</button>
      <p className={styles.muted}>Expires {new Date(challenge.expiresAt).toLocaleTimeString()}.</p>
    </>}
  </section>;
}
