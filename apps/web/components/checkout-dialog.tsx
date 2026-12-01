"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Booking } from "@demo/contracts";
import { bookingStatusDetail, checkoutPricing, declineRule, ownerFeeLabel, REFUND_DEFAULT_TEXT, REFUND_KEEP_LABEL, REFUND_WALLET_ONLY_TEXT, checkoutOutcome, formatSek, similarItemsHref, type PaymentScenario } from "./listing-booking-flow";
import { formatCheckoutRange } from "./listing-dates";
import { autoCloseKey, autoCloseSeconds, createAutoClose } from "./checkout-auto-close";
import { InfoTip } from "./info-tip";
import { FailureVisual } from "./failure-visual";
import { canRetryFailedPayment } from "./checkout-failed-retry";
import { fitNoteHeight } from "./checkout-note-fit";
import { CheckoutReveal } from "./checkout-method";
import styles from "./listing-booking.module.css";
import visual from "./payment-status.module.css";
import { ApprovalPendingBadge, ConfirmedBadge, PaymentReceiptHero, PaymentWaitingVisual, WalletSuccessHero, isWalletOnlySuccess, formatReceiptTime } from "./payment-status-visual";

export const SIMULATOR_NOTE = "Swish test simulator — no real money";
/** The only copy in an ordinary payment-waiting state. */
export const WAITING_TEXT = "Waiting for payment confirmation.";

export type CheckoutBodyProps = {
  listing: { title: string; category?: string; city?: string };
  range: { startDate: string; endDate: string } | null;
  days: number;
  totalOre: number;
  walletAppliedOre: number;
  swishAmountOre: number;
  scenario: PaymentScenario;
  scenarioLocked: boolean;
  onScenario: (value: PaymentScenario) => void;
  keepRefundInWallet: boolean;
  onKeepRefund: (value: boolean) => void;
  /** Payment method choice (balance or Swish), shown only before the first attempt. */
  walletChoice?: ReactNode;
  paymentReady?: boolean;
  paymentMethod?: "swish" | "wallet" | null;
  qrPayment?: ReactNode;
  /** Optional private note to the owner, sent once with the booking request payload. */
  note: string;
  onNote: (value: string) => void;
  booking: Booking | null;
  unresolved: boolean;
  submitting: boolean;
  retryDisabled?: boolean;
  notice: string | null;
  onSubmit: () => void;
  onNewAttempt: () => void;
  onRetryFailed?: () => void;
  onClose: () => void;
};

const money = formatSek;

function AutoCloseNotice({ stateKey, onClose }: { stateKey: string; onClose: () => void }) {
  const [kept, setKept] = useState<string | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const ctl = useRef<ReturnType<typeof createAutoClose> | null>(null);
  useEffect(() => {
    const c = createAutoClose(() => closeRef.current());
    ctl.current = c; c.arm(stateKey);
    return () => { c.dispose(); ctl.current = null; };
  }, [stateKey]);
  const isKept = kept === stateKey;
  return <p className={styles.muted} role="status">{isKept ? "This window will stay open." : `This window closes in ${autoCloseSeconds(stateKey)} seconds.`} {isKept ? null : <button type="button" className={styles.textLink} onClick={() => { ctl.current?.keepOpen(); setKept(stateKey); }}>Keep open</button>}</p>;
}

function NoteInput({ value, disabled, onChange, placeholder }: { value: string; disabled: boolean; onChange: (v: string) => void; placeholder: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => {
    const el = ref.current; if (!el) return;
    el.style.height = "auto";
    const border = el.offsetHeight - el.clientHeight;
    const r = fitNoteHeight(el.scrollHeight + border);
    el.style.height = `${r.height}px`;
    el.dataset.capped = r.capped ? "true" : "false";
  };
  useLayoutEffect(fit, [value]);
  useEffect(() => { window.addEventListener("resize", fit); return () => window.removeEventListener("resize", fit); }, []);
  return <textarea ref={ref} className={`hd-input ${styles.noteInput}`} name="note" rows={1} maxLength={1000} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />;
}

function CheckoutProcessing({ walletOnly, submitting }: { walletOnly: boolean; submitting: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current?.closest("dialog");
    // The Pay/QR controls have just left the DOM. Keep keyboard focus on the persistent Close control.
    if (dialog && !dialog.contains(document.activeElement)) dialog.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, []);
  return <div ref={ref} className={visual.processing} data-payment-state={submitting ? "submitting" : "checking"}>
    <PaymentWaitingVisual animate />
    <p className={visual.waitingTitle} role="status">{walletOnly ? "Sending your request…" : WAITING_TEXT}</p>
    {walletOnly ? <p className={styles.muted}>Not paid or booked until the result is verified.</p> : null}
  </div>;
}

export function CheckoutBody(p: CheckoutBodyProps): ReactNode {
  const outcome = checkoutOutcome(p.booking, p.unresolved);
  const walletOnly = p.swishAmountOre === 0;
  const b = p.booking;
  const wallet = b ? b.walletAppliedOre : p.walletAppliedOre;
  const swish = b ? b.swishAmountOre : p.swishAmountOre;
  const returned = b?.walletReturnedOre ?? 0;
  const total = b ? b.totalOre : p.totalOre;
  const datesText = p.range ? formatCheckoutRange(p.range.startDate, p.range.endDate, p.days) : null;
  const summary = <dl className={styles.summary}>
    <div><dt>Listing</dt><dd>{p.listing.title}</dd></div>
    {datesText ? <div><dt>Dates</dt><dd>{datesText}</dd></div> : null}
    <div className={styles.grand}><dt>Total</dt><dd>{money(total)}</dd></div>
  </dl>;
  // Refunds stay visible; the payment split is secondary and collapsed.
  const refunds = returned > 0 || (b?.originalRefundOre ?? 0) > 0 ? <dl className={styles.summary}>
    {returned > 0 ? <div><dt>Returned to wallet</dt><dd>{money(returned)}</dd></div> : null}
    {(b?.originalRefundOre ?? 0) > 0 ? <div><dt>Refunded to original source (simulated)</dt><dd>{money(b?.originalRefundOre ?? 0)}</dd></div> : null}
  </dl> : null;
  const closeKey = autoCloseKey(b, outcome, p.submitting);
  const autoClose = closeKey ? <AutoCloseNotice stateKey={closeKey} onClose={p.onClose} /> : null;
  const split = wallet > 0 || b ? <details className={styles.paymentOptions}>
    <summary>Payment details</summary>
    <dl className={styles.summary}>
      {wallet > 0 ? <div><dt>{!b || ["pending_payment", "pending_approval"].includes(b.status) ? "Balance reserved" : "Wallet used"}</dt><dd>{money(wallet)}</dd></div> : null}
      {swish > 0 ? <div><dt>Swish test payment</dt><dd>{money(swish)}</dd></div> : null}
    </dl>
  </details> : null;

  if (outcome === "sent") {
    const confirmed = b?.status === "confirmed";
    const requestedAt = b?.createdAt ? formatReceiptTime(b.createdAt) : null;
    const walletSuccess = isWalletOnlySuccess(b);
    const heroText = <>
      <h3 className={styles.sentTitle} id="checkout-status">{confirmed ? "Booking confirmed" : "Payment received"}</h3>
      <p>{confirmed ? "The owner approved your booking." : "Request sent. The owner has 24 hours to approve."}</p>
    </>;
    return <div className={styles.dialogStack}>
      <section className={walletSuccess ? `${visual.receipt} ${visual.receiptNeutral}` : visual.receipt} aria-labelledby="checkout-status" data-receipt-kind={walletSuccess ? "wallet" : "swish"}>
        {walletSuccess ? <WalletSuccessHero>{heroText}</WalletSuccessHero> : <PaymentReceiptHero confirmed={confirmed}>{heroText}</PaymentReceiptHero>}
        <div className={visual.receiptBody}>
          {requestedAt ? <p className={visual.meta}>Requested {requestedAt}</p> : null}
          <div className={visual.card}>
            <p className={visual.cardTitle}>{p.listing.title}</p>
            {datesText ? <p className={visual.cardMeta}>{datesText}</p> : null}
            <p className={visual.amountLabel}>Total</p>
            <p className={visual.amount}>{money(total)}</p>
          </div>
          <p className={visual.simNote}>{swish > 0 ? SIMULATOR_NOTE : "Demo balance — no real money"}</p>
        </div>
      </section>
      {confirmed ? <ConfirmedBadge /> : b?.status === "pending_approval" ? <div className={visual.approvalNote}>
        <ApprovalPendingBadge />
        <p>Pending: not booked or confirmed until the owner approves.</p>
      </div> : null}
      {refunds}
      {split}
      {autoClose}
      {b?.note ? <p className={styles.muted}>Your note was saved with the request for the owner.</p> : null}
      {b ? <p className={styles.muted}>{declineRule(b)}</p> : null}
      <div className={styles.actions}>
        <Link className={styles.primaryLink} href="/account#requests">View my requests</Link>
        <a className={styles.secondaryLink} href={similarItemsHref(p.listing)} onClick={p.onClose}>Explore similar items</a>
      </div>
    </div>;
  }

  if (outcome === "failed") return <div className={styles.dialogStack}>
    <FailureVisual>
      {canRetryFailedPayment(b, p.unresolved) ? <button type="button" onClick={p.onRetryFailed} disabled={!p.onRetryFailed || p.submitting || p.retryDisabled} aria-busy={p.submitting || undefined}>{p.submitting ? "Checking safely…" : "Try again"}</button> : null}
      <button type="button" onClick={p.onNewAttempt} disabled={p.submitting}>Payment options</button>
    </FailureVisual>
    {p.notice ? <p className={styles.inlineError} role="status">{p.notice}</p> : null}
    {summary}
    {refunds}
    {split}
    {returned > 0 ? <p className={styles.muted}>The wallet amount above was restored to your demo wallet.</p> : null}
  </div>;

  if (outcome === "closed" && b?.status === "declined") {
    const orig = b.originalRefundOre ?? 0;
    const lines = [
      orig > 0 ? `${money(orig)} refunded to your original payment source` : null,
      returned > 0 ? `${money(returned)} returned to your demo wallet` : null,
    ].filter(Boolean);
    return <div className={styles.dialogStack}>
      <div className={`hd-pay__status ${visual.closed}`} aria-live="polite">
        <span className={visual.closedIcon} aria-hidden="true">↩</span>
        <p className={styles.strong} role="status">Your request was declined.<InfoTip label="About this simulation">The owner declined, or another request for the same dates was approved first. Simulated: no real bank refund.</InfoTip></p>
      </div>
      {lines.length ? lines.map((line) => <p key={line} className={styles.strong}>{line}</p>) : <p className={styles.muted}>No refund amount is recorded yet. Check your requests for the latest status.</p>}
      {autoClose}
      <div className={styles.actions}>
        <Link className={styles.primaryLink} href="/account#requests">View my requests</Link>
        <button type="button" className={styles.secondary} onClick={p.onClose}>Close</button>
      </div>
    </div>;
  }

  // A QR request is not processing until the payer has chosen an outcome. Never hide their way to pay.
  const awaitingChoice = b?.paymentFlow === "qr" && !b.paymentChoice;
  const ordinaryProcessing = !p.unresolved && !p.notice && (
    (!b && p.submitting) || (outcome === "pending" && b?.paymentStatus === "pending" && !awaitingChoice)
  );
  if (ordinaryProcessing) return <CheckoutProcessing walletOnly={walletOnly} submitting={p.submitting} />;

  if (outcome === "pending" && b?.status === "pending_payment" && p.qrPayment) return <div className={styles.dialogStack}>{p.qrPayment}{summary}{p.notice ? <p role="status" className={styles.muted}>{p.notice}</p> : null}</div>;

  if (outcome === "pending" || outcome === "closed") {
    // Unknown outcomes retain their warning and recovery controls, even during a safe retry.
    const checking = p.submitting;
    const waitingTitle = p.submitting ? "Checking safely…" : "Payment outcome unknown";
    return <div className={styles.dialogStack}>
    {b && outcome === "closed" ? <div className={`hd-pay__status ${visual.closed}`} aria-live="polite">
      <span className={visual.closedIcon} aria-hidden="true">{returned > 0 || (b.originalRefundOre ?? 0) > 0 ? "↩" : "—"}</span>
      <p className={styles.strong} role="status">{b.status === "declined" ? "Request declined" : b.status === "expired" ? "Request expired" : "Request cancelled"}. No rental is confirmed.{b.status === "declined" ? <InfoTip label="About declined requests">The owner declined, or another request got the dates first. Refund follows your saved preference.</InfoTip> : null}</p>
    </div>
      : <div className={`hd-pay__status ${visual.waiting}`} data-payment-state={p.submitting ? "submitting" : b ? "checking" : "unknown"}>
        <PaymentWaitingVisual animate={checking} />
        <div aria-live="polite">
          <p className={visual.waitingTitle}>{waitingTitle}</p>
          <p className={styles.strong} role="status">Payment status not confirmed yet. Not sent to the owner until it is verified.</p>
        </div>
        {swish > 0 ? <p className={visual.simNote}>{SIMULATOR_NOTE}</p> : null}
      </div>}
    {summary}
    {refunds}
    {split}
    {b && outcome === "closed" ? <p className={styles.muted}>{bookingStatusDetail(b)}</p> : null}
    {p.notice ? <p className={styles.muted} role="status">{p.notice}</p> : null}
    {!b && p.note.trim() ? <p className={styles.muted}>Your note stays attached to this request; a retry resends the same note unchanged.</p> : null}
    <p className={styles.muted}>No new payment will be created. Keep this window open until the payment result is verified.</p>
    <div className={styles.actions}>
      {!b ? <button type="button" className={styles.primary} onClick={p.onSubmit} disabled={p.submitting || p.retryDisabled} aria-busy={p.submitting || undefined}>{p.submitting ? "Submitting safely…" : "Retry the same request"}</button> : null}
      {outcome === "closed" && b && ["paid", "credited", "refunded"].includes(b.paymentStatus) ? <Link className={styles.primaryLink} href="/account#requests">View request status</Link> : null}
      <button type="button" className={styles.secondary} onClick={p.onClose}>Close payment details</button>
    </div>
  </div>;
  }

  const pricing = checkoutPricing(p.totalOre / 100);
  const payLabel = p.submitting ? "Submitting safely…" : p.paymentMethod === "swish" ? "Pay with Swish" : p.paymentMethod === "wallet" ? walletOnly ? "Pay with wallet" : "Pay with wallet + Swish" : "Pay";
  return <div className={styles.dialogStack}>
    <div>
      {summary}
      <CheckoutReveal open={wallet > 0} name="wallet-details"><details className={styles.paymentOptions}><summary>Payment details</summary><dl className={styles.summary}><div><dt>Wallet contribution</dt><dd>{money(wallet)}</dd></div>{swish > 0 ? <div><dt>Remaining with Swish</dt><dd>{money(swish)}</dd></div> : null}</dl></details></CheckoutReveal>
      <CheckoutReveal open={wallet > 0 && swish > 0} name="mixed-summary"><p className={styles.muted}>Wallet pays {money(wallet)}. Pay the remaining {money(swish)} with Swish.</p></CheckoutReveal>
      <CheckoutReveal open={walletOnly} name="wallet-summary"><p className={styles.muted}>Your wallet pays the full amount. No Swish payment is needed.</p></CheckoutReveal>
    </div>
    <div className={styles.dialogStack}>
      <label className="hd-field"><span className="hd-field__label">Message to the owner (optional)</span>
        <NoteInput value={p.note} disabled={p.scenarioLocked || p.submitting} onChange={p.onNote} placeholder="Pickup time or a question" /></label>
    </div>
    {p.walletChoice}
    <details className={styles.paymentOptions}>
      <summary>Payment details</summary>
      <div className={styles.dialogStack}>
        <dl className={styles.summary}>
          <div><dt>Rental amount</dt><dd>{money(pricing.rentalSubtotalOre)}</dd></div>
          <div><dt>Renter booking fee</dt><dd>{money(pricing.renterBookingFeeOre)} (waived in this demo)</dd></div>
          <div className={styles.grand}><dt>Total to pay</dt><dd>{money(pricing.totalChargeOre)}</dd></div>
        </dl>
        <p className={styles.muted}>{ownerFeeLabel(pricing)}. Owner earns {money(pricing.ownerNetOre)}; the owner fee is not added to your total. Source: <a className={styles.textLink} href="https://www.hygglo.se/tos" target="_blank" rel="noopener noreferrer" aria-label="Hygglo Sweden’s terms (opens in a new tab)">Hygglo Sweden’s terms <span aria-hidden="true">↗</span></a></p>
        <p className={styles.muted}>{walletOnly ? REFUND_WALLET_ONLY_TEXT : REFUND_DEFAULT_TEXT} <InfoTip label="About simulated refunds">Simulated: the Swish part returns to its source and wallet balance is restored. Choose wallet credit to keep it here.</InfoTip></p>

      </div>
    </details>
    {p.notice ? <p className={styles.inlineError} role="alert">{p.notice}</p> : null}
    <div aria-live="polite">{p.submitting ? <div className={`hd-pay__status ${visual.waiting}`} data-payment-state="submitting">
      <PaymentWaitingVisual animate />
      {walletOnly ? <><p className={visual.waitingTitle}>Sending your request…</p><p>Not paid or booked until the result is verified.</p></> : <p className={visual.waitingTitle}>{WAITING_TEXT}</p>}
    </div> : null}</div>
    <p className={styles.muted}>Demo payment. No real money moves. <InfoTip label="About demo payments">Swish simulator only. The owner has 24 hours to approve; if declined or another request gets the dates first, you are refunded (simulated).</InfoTip></p>
    <div>
      <CheckoutReveal open={walletOnly} name="wallet-refund"><p className={styles.muted}>If declined, your balance is restored to your demo wallet.</p></CheckoutReveal>
      <CheckoutReveal open={!walletOnly} name="swish-refund"><label className={styles.strong}><input type="checkbox" checked={p.keepRefundInWallet} disabled={p.scenarioLocked || p.submitting || walletOnly} onChange={(event) => p.onKeepRefund(event.target.checked)} /> {REFUND_KEEP_LABEL}</label></CheckoutReveal>
    </div>
    <div className={styles.actions} data-payment-actions>
      <button type="button" data-payment-submit className={`hd-btn hd-btn--primary hd-btn--lg ${styles.paymentSubmit}`} onClick={p.onSubmit} disabled={p.submitting || p.retryDisabled || !p.range || !p.paymentMethod || p.paymentReady === false} aria-busy={p.submitting || undefined} aria-label={payLabel}>
        <span key={payLabel} className={styles.paymentLabel} aria-hidden="true">
          {!p.submitting && p.paymentMethod === "wallet" ? <svg className={styles.walletIcon} data-wallet-icon viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M20 8V5H6a3 3 0 0 0 0 6h15v8H6a3 3 0 0 1-3-3V8" /><path d="M21 11h-5v5h5M17 13.5h.01" /></svg> : null}
          {payLabel}
        </span>
      </button>
    </div>
  </div>;
}

export function CheckoutDialog({ open, onClose, walletOnly, children, heading: customHeading, allowBackdrop = false, confirmation }: { open: boolean; onClose: () => void; walletOnly: boolean; children: ReactNode; heading?: string; allowBackdrop?: boolean; confirmation?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const hadConfirmation = useRef(false);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  const confirming = Boolean(confirmation);
  useLayoutEffect(() => {
    if (confirming) confirmRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    else if (hadConfirmation.current) closeRef.current?.focus({ preventScroll: true });
    hadConfirmation.current = confirming;
  }, [confirming]);
  const heading = customHeading ?? (walletOnly ? "Send request" : "Pay with Swish");
  return <dialog ref={ref} className={styles.dialog} aria-labelledby="checkout-heading"
    onCancel={(event) => { event.preventDefault(); if (!confirming) onClose(); }}
    onClick={(event) => { if (event.target === ref.current && allowBackdrop && !confirming) onClose(); }}>
    {confirming ? <div ref={confirmRef} role="alertdialog" aria-modal="true" aria-labelledby="checkout-cancel-heading" className={styles.cancelConfirmation}>{confirmation}</div> : null}
    <div inert={confirming || undefined}>
      <div className={styles.dialogHead}>
        <h2 id="checkout-heading" className={styles.dialogTitle}>{heading}</h2>
        <button ref={closeRef} type="button" className={styles.secondary} onClick={onClose}>Close</button>
      </div>
      {open ? children : null}
    </div>
  </dialog>;
}
