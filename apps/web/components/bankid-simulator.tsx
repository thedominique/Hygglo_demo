"use client";
import { useEffect, useRef, useState } from "react";
import type { DemoPaymentOutcome } from "../lib/bankid-simulator";
import styles from "./bankid-simulator.module.css";

/** Deliberately not the genuine BankID TEST UI: no identity, credentials or provider calls.
 * A simulated identity failure is local presentation only: it never resolves, pays or fails the payment.
 */
export function BankidSimulator({ outcome, onVerify, onCancel }: {
  outcome: DemoPaymentOutcome;
  onVerify: () => void;
  onCancel: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const verifyButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const done = useRef(false); // one exit per mount: double clicks cannot verify or cancel twice
  const [failed, setFailed] = useState(false);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (failed && !el.open) el.showModal();
    else if (!failed && el.open) el.close();
  }, [failed]);
  function verify() { if (done.current || failed) return; done.current = true; onVerify(); }
  function cancel() { if (done.current) return; done.current = true; if (dialog.current?.open) dialog.current.close(); onCancel(); }
  function fail() { if (!done.current) setFailed(true); }
  function retry() {
    if (done.current || !failed) return;
    setFailed(false);
    requestAnimationFrame(() => verifyButton.current?.focus());
  }
  return <main id="main-content" className={styles.main} data-phone-pay data-phase="bankid-simulator">
    <section className={styles.card} aria-labelledby="bankid-simulator-title" data-bankid-simulator>
      <p className={styles.badge}>Demo only · No identity check</p>
      <div className={styles.symbol} aria-hidden="true"><svg viewBox="0 0 64 64"><rect x="15" y="7" width="34" height="50" rx="8" /><path d="M24 31l6 6 12-13M28 49h8" /></svg></div>
      <h1 ref={heading} tabIndex={-1} id="bankid-simulator-title">BankID simulator</h1>
      <p className={styles.selection}>Selected: <strong>{outcome === "success" ? "Successful payment" : "Failed payment"}</strong></p>
      <p>Simulated identity check. No real BankID.</p>
      <div className={styles.actions}>
        <button ref={verifyButton} className={styles.primary} onClick={verify}>Simulate verification</button>
        <button className={styles.danger} onClick={fail} data-bankid-fail>Fail verification</button>
        <button className={styles.secondary} onClick={cancel}>Cancel and return</button>
      </div>
    </section>
    <dialog ref={dialog} className={styles.dialog} role="alertdialog" aria-modal="true"
      aria-labelledby="bankid-failure-title" aria-describedby="bankid-failure-body" data-bankid-failure
      onCancel={event => { event.preventDefault(); cancel(); }}>
      <div className={styles.failIcon} aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 7v6M12 17h.01" /></svg></div>
      <h2 id="bankid-failure-title">Something went wrong</h2>
      <p id="bankid-failure-body">Simulated verification failed. Nothing was paid.</p>
      <div className={styles.dialogActions}>
        <button className={styles.primary} onClick={retry} autoFocus>Try again</button>
        <button className={styles.secondary} onClick={cancel}>Cancel</button>
      </div>
    </dialog>
  </main>;
}
