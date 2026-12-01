"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { availabilitySchema, bookingSchema, walletResponseSchema, type Availability, type Booking } from "@demo/contracts";
import { CheckoutMethod } from "./checkout-method";
import { useCheckoutPhoneRequired } from "./use-checkout-phone";
import { PaymentQr, setPaymentQrUser } from "./payment-qr";
import { checkoutIdentity } from "../lib/checkout-identity";
import { validDemoMobile } from "../lib/qr-checkout";
import { useSession } from "./session-provider";
import { loginHref, MarketApiError, marketRequest } from "../lib/market-client";
import { formatOre, statusLabel } from "../lib/booking-ui";
import { bookingStatusDetail, bookingStatusLabel } from "./listing-booking-flow";
import { formatDate } from "./listing-dates";
import { ApprovalPendingBadge, ConfirmedBadge, PaymentWaitingVisual } from "./payment-status-visual";
import { canReplaceRequest, parseSavedReplacement, REPLACEMENT_WARNING, replacementQuote, replacementRangeError, replacementStorageKey, type ReplacementAttempt, type RequestDraft, type SavedReplacement } from "../lib/request-replacement";
import styles from "./request-detail.module.css";

type QuoteData = { availability: Availability; walletOre: number };

export function RequestDetail({ id }: { id: string }) {
  const { user, loading } = useSession();
  useEffect(() => { setPaymentQrUser(loading ? null : user?.id ?? null); }, [loading, user?.id]);
  if (loading) return <main id="main-content" className={`wrap ${styles.main}`}><p role="status">Checking your session…</p></main>;
  if (!user) return <main id="main-content" className={`wrap ${styles.main}`}><h1>Request details</h1><Link href={loginHref(`/account/requests/${id}`)}>Log in to view your request</Link></main>;
  return <PrivateRequest key={`${user.id}:${id}`} id={id} userId={user.id} />;
}

function PrivateRequest({ id, userId }: { id: string; userId: string }) {
  const router = useRouter();
  const [booking, setBooking] = useState<Booking | null>(null);
  const [quoteData, setQuoteData] = useState<QuoteData | null>(null);
  const [draft, setDraft] = useState<RequestDraft | null>(null);
  const [attempt, setAttempt] = useState<ReplacementAttempt | null>(null);
  const [editing, setEditing] = useState(false);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [mobile, setMobile] = useState("");
  const phoneRequired = useCheckoutPhoneRequired();
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const life = useRef<AbortController | null>(null);
  const initialized = useRef(false);
  const lock = useRef(false);
  const key = replacementStorageKey(userId, id);
  const headers = { "X-Demo-Expected-User": userId };

  function persist(nextDraft: RequestDraft, nextAttempt: ReplacementAttempt | null, replacementId: string | null = null) {
    const saved: SavedReplacement = { userId, oldId: id, draft: nextDraft, attempt: nextAttempt, replacementId };
    sessionStorage.setItem(key, JSON.stringify(saved));
  }
  async function loadBooking(signal: AbortSignal) {
    const item = bookingSchema.parse(await marketRequest(`/bookings/${id}`, { signal, headers }));
    if (item.renter.id !== userId && item.owner.id !== userId) throw new Error("This request belongs to another account.");
    return item;
  }
  async function loadQuote(listingId: string, signal: AbortSignal) {
    const [availability, wallet] = await Promise.all([
      marketRequest(`/listings/${listingId}/availability`, { signal }).then(v => availabilitySchema.parse(v)),
      marketRequest("/wallet", { signal }).then(v => walletResponseSchema.parse(v)),
    ]);
    // A current price must be supplied by the API. Never quote the historical booking price.
    if (!("dailyPriceSek" in availability) || typeof availability.dailyPriceSek !== "number") throw new Error("The current price is unavailable. Refresh the quote before reviewing.");
    return { availability, walletOre: wallet.balanceOre };
  }

  useEffect(() => {
    setPaymentQrUser(userId);
    const controller = new AbortController();
    life.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const item = await loadBooking(controller.signal);
        if (controller.signal.aborted) return;
        setBooking(item); setLoadError(null); setClock(Date.now());
        // An actual GET of the child confirms recovery completed. Keep the old
        // history route accessible rather than redirecting it forever.
        if (item.replacesBookingId && item.renter.id === userId) {
          try { sessionStorage.removeItem(replacementStorageKey(userId, item.replacesBookingId)); } catch { /* A stored completion remains safe if storage is unavailable. */ }
        }
        if (!initialized.current) {
          initialized.current = true;
          let saved: SavedReplacement | null = null;
          try { saved = parseSavedReplacement(sessionStorage.getItem(key), userId, id, item.listingId); } catch { /* Storage is optional until submission. */ }
          if (saved?.replacementId) { router.replace(`/account/requests/${saved.replacementId}`); return; }
          setDraft(saved?.draft ?? { startDate: item.startDate, endDate: item.endDate, note: item.note ?? "", useBalance: false, refundPreference: item.refundPreference ?? "original", paymentScenario: "success" });
          if (saved) { setEditing(true); setAttempt(saved.attempt); setMessage(saved.attempt ? "A replacement outcome is unresolved. Retry only the exact saved request below; do not start another payment." : "Your saved draft is restored. Review a fresh quote before replacing."); }
        }
      } catch (err) { if (!controller.signal.aborted) setLoadError(err instanceof Error ? err.message : "Could not load request."); }
      finally { if (!controller.signal.aborted) timer = setTimeout(load, 8000); }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
    // Session identity is a React key; late private results are discarded on unmount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, userId, version]);

  useEffect(() => {
    if (!draft || !initialized.current || (!editing && !attempt)) return;
    try { persist(draft, attempt); } catch { /* Submission requires durable storage and reports failure there. */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, attempt]);

  const editable = booking ? canReplaceRequest(booking, userId, clock) : false;
  const availability = quoteData?.availability;
  const currentPrice = availability && "dailyPriceSek" in availability && typeof availability.dailyPriceSek === "number" ? availability.dailyPriceSek : null;
  const quote = draft && booking && quoteData && currentPrice !== null ? replacementQuote(draft, currentPrice, quoteData.walletOre, booking) : null;
  const rangeError = draft && availability ? replacementRangeError(draft, availability) : null;
  const identityUnavailable = draft?.paymentIdentity === "bankid-test" && (draft.useBalance || availability?.bankidTestAvailable !== true);
  const quoteError = (identityUnavailable ? "BankID TEST is no longer available. Review your verification choice before replacing." : null) ?? rangeError ?? (quote && availability && quote.totalOre > availability.checkoutMaxTotalSek * 100 ? "This total exceeds the supported numeric storage range. No payment was started." : quote && availability && quote.swishAmountOre > 0 && !availability.checkoutAvailable ? "The Swish simulator is temporarily unavailable." : null);

  async function refreshQuote() {
    if (!booking || !life.current || lock.current) return;
    lock.current = true; setBusy(true); setMessage(null); setReview(false);
    const signal = life.current.signal;
    try {
      const [latest, data] = await Promise.all([loadBooking(signal), loadQuote(booking.listingId, signal)]);
      if (signal.aborted) return;
      setBooking(latest); setQuoteData(data); setClock(Date.now());
      if (!canReplaceRequest(latest, userId)) setMessage("The original request is no longer editable. Your draft is preserved below; its status is shown above.");
      else setReview(true);
    } catch (err) { if (!signal.aborted) setMessage(err instanceof Error ? err.message : "Could not refresh the quote."); }
    finally { if (!signal.aborted) { lock.current = false; setBusy(false); } }
  }

  async function submitReplacement() {
    if (!booking || !draft || !life.current || lock.current) return;
    if (!attempt && (!review || !editable || !quote || quoteError || (draft.useBalance ? quote.walletAppliedOre !== quote.totalOre : (phoneRequired && !validDemoMobile(mobile))))) return;
    const frozen: ReplacementAttempt = attempt ?? { oldId: id, payload: { expectedTotalOre: quote!.totalOre, request: {
      listingId: booking.listingId, requestId: crypto.randomUUID(), startDate: draft.startDate, endDate: draft.endDate,
      note: draft.note.trim(), ...checkoutIdentity(draft.paymentIdentity === "bankid-test", draft.useBalance, availability?.bankidTestAvailable === true), useBalance: draft.useBalance, expectedWalletAppliedOre: quote!.walletAppliedOre,
      ...(quote!.swishAmountOre > 0 ? { refundPreference: draft.refundPreference, paymentFlow: "qr" as const } : {}),
    } } };
    // Persist before dispatch: a page close, lost response or login switch must not create a fresh payment.
    try { persist(draft, frozen); } catch { setMessage("This browser could not save the retry payload. No replacement was sent. Enable session storage before continuing."); return; }
    setAttempt(frozen); lock.current = true; setBusy(true); setMessage(null);
    const signal = life.current.signal;
    try {
      const next = bookingSchema.parse(await marketRequest(`/bookings/${frozen.oldId}/replace`, { method: "POST", headers, body: JSON.stringify(frozen.payload), signal }));
      if (signal.aborted) return;
      if (next.renter.id !== userId || next.replacesBookingId !== id) throw new Error("The replacement response could not be verified. Retry the saved request to check its outcome.");
      persist(draft, frozen, next.id);
      router.replace(`/account/requests/${next.id}`);
    } catch (err) {
      if (signal.aborted) return;
      // An identity rejection only describes this replay, not whether an earlier
      // interrupted attempt committed. Keep its payload until the original renter recovers it.
      const accountRequired = err instanceof MarketApiError && ([401, 403].includes(err.status) || err.code === "account_changed");
      const definitive = err instanceof MarketApiError && err.status >= 400 && err.status < 500 && err.code !== "invalid_response" && !accountRequired;
      if (definitive) {
        setAttempt(null); setReview(false); persist(draft, null);
        setMessage(err.status === 409 ? `${err.message} Your draft is preserved. Check the original status above and review a fresh quote before trying again.` : err.message);
        try {
          const [latest, data] = await Promise.all([loadBooking(signal), loadQuote(booking.listingId, signal)]);
          if (!signal.aborted) { setBooking(latest); setQuoteData(data); setClock(Date.now()); }
        } catch { /* Keep draft and require a successful explicit review. */ }
      } else setMessage(accountRequired ? "Sign in to the original renter account to retry the exact saved replacement. Its outcome has not been discarded." : "Replacement outcome unknown. The exact payload is saved. Retry it to check the result; never start a new payment for this edit.");
    } finally { if (!signal.aborted) { lock.current = false; setBusy(false); } }
  }

  async function cancelRequest() {
    if (!editable || attempt || !draft || !life.current || lock.current) return;
    lock.current = true; setBusy(true); const signal = life.current.signal;
    try {
      const item = bookingSchema.parse(await marketRequest(`/bookings/${id}/cancel`, { method: "POST", headers, body: "{}", signal }));
      if (!signal.aborted) { setBooking(item); setCancelConfirm(false); setEditing(false); setReview(false); setMessage("Request cancelled. Its history and original refund choice are preserved."); }
    } catch (err) { if (!signal.aborted) { setMessage(`${err instanceof Error ? err.message : "Cancellation outcome unknown."} Check the server status before trying again.`); setVersion(v => v + 1); } }
    finally { if (!signal.aborted) { lock.current = false; setBusy(false); } }
  }

  function change(patch: Partial<RequestDraft>) { if (draft && !attempt) { setDraft({ ...draft, ...patch }); setReview(false); } }
  return <main id="main-content" className={`wrap ${styles.main}`}>
    <Link href="/account/requests">← My requests</Link>
    <h1>Request details</h1>
    {loadError ? <p role="alert">{loadError} <button className="hd-btn hd-btn--outline" onClick={() => setVersion(v => v + 1)}>Refresh status</button></p> : null}
    {!booking || !draft ? <p role="status">Loading request…</p> : <>
      <section className={styles.card} aria-label="Current request">
        <h2>{booking.listingTitle}</h2>
        <p>{formatDate(booking.startDate)} – {formatDate(booking.endDate)}</p>
        <p><strong>{booking.renter.id === userId ? bookingStatusLabel(booking) : statusLabel(booking)}</strong></p>
        {booking.status === "pending_approval" && booking.paymentStatus === "paid" ? <ApprovalPendingBadge /> : null}
        {booking.status === "confirmed" && booking.paymentStatus === "paid" ? <ConfirmedBadge /> : null}
        {booking.status === "pending_payment" && booking.paymentFlow === "qr" && !booking.paymentChoice && booking.paymentStatus === "pending" && booking.renter.id === userId ? <PaymentQr key={`${userId}:${booking.id}`} userId={userId} bookingId={booking.id} onUnavailable={() => setVersion(v => v + 1)} /> : booking.status === "pending_payment" ? <><PaymentWaitingVisual animate /><p role="status">The server is checking the actual test payment. This page refreshes its status automatically. No new payment will be submitted.</p><button className="hd-btn hd-btn--outline" onClick={() => setVersion(v => v + 1)}>Check payment status</button></> : null}
        <p>{booking.renter.id !== userId ? "Only owner approval confirms the dates. Manage owner decisions from your account; original request terms stay in history." : booking.status === "confirmed" && booking.paymentStatus === "paid" ? "The owner approved this paid request. The dates are confirmed." : bookingStatusDetail(booking)}</p>
        <p>Renter: {booking.renter.name} · Owner: {booking.owner.name}</p>
        {booking.note ? <p className={styles.note}>Request note: {booking.note}</p> : null}
        {booking.holdExpiresAt && booking.status === "pending_approval" ? <p>Owner decision due: {new Date(booking.holdExpiresAt).toLocaleString()}</p> : null}
        {booking.replacementBookingId ? <p>This request was replaced. <Link href={`/account/requests/${booking.replacementBookingId}`}>View replacement request</Link></p> : null}
        {booking.replacesBookingId ? <p><Link href={`/account/requests/${booking.replacesBookingId}`}>View original request</Link> · Original terms and funding remain in its history.</p> : null}
        {booking.renter.id === userId ? <details className={styles.financial}><summary>Payment and refund details · {formatOre(booking.totalOre)}</summary><dl>
          <div><dt>Request total</dt><dd>{formatOre(booking.totalOre)}</dd></div>
          <div><dt>Wallet used</dt><dd>{formatOre(booking.walletAppliedOre)}</dd></div>
          <div><dt>Swish test payment</dt><dd>{formatOre(booking.swishAmountOre)} · {booking.payment?.status ?? booking.paymentStatus}</dd></div>
          <div><dt>Original refund choice</dt><dd>{booking.financialPolicyVersion === "original-source-v1" && booking.refundPreference !== "wallet" ? "Restore wallet portion; simulated Swish refund to original source" : "Return funding to demo wallet"}</dd></div>
          <div><dt>Returned to wallet</dt><dd>{formatOre(booking.walletReturnedOre)}</dd></div>
          <div><dt>Original-source refund (simulated)</dt><dd>{formatOre(booking.originalRefundOre ?? 0)}</dd></div>
        </dl></details> : null}
        <Link href={`/listings/${booking.listingId}`}>View listing</Link>
        {editable && !attempt ? <div className={styles.actions}><button className="hd-btn hd-btn--primary" disabled={busy} onClick={() => { setEditing(true); setReview(false); }}>Edit request</button><button className="hd-btn hd-btn--outline" disabled={busy} onClick={() => setCancelConfirm(true)}>Cancel request</button></div> : null}
        {cancelConfirm && editable && !attempt ? <div className={styles.reveal}><div className={styles.revealInner} role="group" aria-label="Confirm cancellation"><p>Withdraw this request? Funding is returned using its original refund choice (simulated). History is kept.</p><button className="hd-btn hd-btn--outline" disabled={busy} onClick={() => void cancelRequest()}>Confirm cancellation</button> <button className="hd-btn hd-btn--ghost" disabled={busy} onClick={() => setCancelConfirm(false)}>Keep request</button></div></div> : null}
      </section>
      {message ? <p className={styles.notice} role="status">{message} <Link href={loginHref(`/account/requests/${id}`)}>Switch or refresh sign-in</Link></p> : null}
      {editing ? <div className={styles.reveal}><div className={styles.revealInner}><section className={styles.card} aria-label="Edit request">
        <h2>{attempt ? "Recover replacement" : "Edit request"}</h2>
        <p>{REPLACEMENT_WARNING}</p>
        <p>The listing and renter cannot change. Shared demo accounts: do not enter personal information.</p>
        <fieldset className={styles.fields} disabled={busy || Boolean(attempt)}>
          <label>Pick-up date<input type="date" value={draft.startDate} min={availability?.today} max={availability?.maxDate} onChange={e => change({ startDate: e.target.value })} /></label>
          <label>Return date<input type="date" value={draft.endDate} min={draft.startDate} max={availability?.maxDate} onChange={e => change({ endDate: e.target.value })} /></label>
          <label className={styles.wide}>Request note (optional)<textarea maxLength={1000} value={draft.note} onChange={e => change({ note: e.target.value })} /></label>
          {quote ? <div className={styles.wide}><CheckoutMethod selected={draft.useBalance ? "wallet" : "swish"} onSelect={value => change({ useBalance: value === "wallet", ...(value === "wallet" ? { paymentIdentity: undefined } : {}) })} bankidTestAvailable={availability?.bankidTestAvailable === true} bankidTestSelected={draft.paymentIdentity === "bankid-test"} onBankidTest={selected => change({ paymentIdentity: selected ? "bankid-test" : undefined })} balanceOre={quote.projectedWalletOre} totalOre={quote.totalOre} mobile={mobile} onMobile={setMobile} showPhone={phoneRequired} disabled={busy || Boolean(attempt)} /></div> : <p>Review a fresh quote to choose how to pay.</p>}
          <label className={styles.wide}>New request refund choice<select value={draft.refundPreference} onChange={e => change({ refundPreference: e.target.value as RequestDraft["refundPreference"] })}><option value="original">Restore wallet; refund Swish to original source (simulated)</option><option value="wallet">Return all funding to demo wallet</option></select></label>
        </fieldset>
        {!editable && !attempt ? <p role="alert">This original request can no longer be edited. Your draft is preserved; no replacement will be submitted.</p> : null}
        {attempt ? <div className={styles.review}><h3>Saved replacement · exact retry only</h3><p>{attempt.payload.request.startDate} – {attempt.payload.request.endDate}</p><p>Confirmed revised total: {formatOre(attempt.payload.expectedTotalOre)} · Wallet: {formatOre(attempt.payload.request.expectedWalletAppliedOre ?? 0)}</p><p>{attempt.payload.request.paymentIdentity === "bankid-test" ? "BankID TEST verification required before the simulator choice." : "Legacy simulator flow; no BankID verification."}</p><p>No fields or payment identifiers can change while its outcome is unresolved.</p><button className="hd-btn hd-btn--primary" disabled={busy} onClick={() => void submitReplacement()}>{busy ? "Checking saved replacement…" : "Retry saved replacement"}</button></div> : <>
          <button className="hd-btn hd-btn--outline" disabled={busy || !editable} onClick={() => void refreshQuote()}>{busy ? "Refreshing quote…" : "Review new quote"}</button>
          {quoteError ? <p role="alert">{quoteError}</p> : null}
          {review && quote && !quoteError ? <div className={styles.reveal}><div className={styles.revealInner}><div className={styles.review} aria-label="Review replacement"><h3>Review replacement</h3><p>{draft.startDate} – {draft.endDate} · {quote.days} {quote.days === 1 ? "day" : "days"}</p><p>Current price: {formatOre(currentPrice! * 100)} / day</p><p><strong>Revised total: {formatOre(quote.totalOre)}</strong></p><p>Current wallet: {formatOre(quoteData!.walletOre)} · Projected after original return: {formatOre(quote.projectedWalletOre)}. Original-source Swish refunds are not wallet funds.</p><p>New wallet contribution: {formatOre(quote.walletAppliedOre)} · New Swish test payment: {formatOre(quote.swishAmountOre)}</p><p>{quote.swishAmountOre > 0 ? `New refund choice: ${draft.refundPreference === "wallet" ? "all funding to wallet" : "wallet restored; Swish refunded to original source"}. Choose the test outcome on the phone after scanning the QR code.` : "Wallet-funded: no Swish test payment or original-source refund needed."}</p><p>{draft.paymentIdentity === "bankid-test" ? "BankID TEST verification required before the simulator choice. Use only an issued test identity and a configured test app." : "Legacy simulator flow; no BankID verification."}</p><p className={styles.note}>Note: {draft.note || "None"}</p><p>{REPLACEMENT_WARNING}</p><button className="hd-btn hd-btn--primary" disabled={busy || !editable || (draft.useBalance ? quote.walletAppliedOre !== quote.totalOre : (phoneRequired && !validDemoMobile(mobile)))} onClick={() => void submitReplacement()}>Replace request · confirm {formatOre(quote.totalOre)}</button></div></div></div> : null}
        </>}
      </section></div></div> : null}
    </>}
    <p className={styles.demo}>Demo only. No real money moves. Only owner approval reserves dates.</p>
  </main>;
}
