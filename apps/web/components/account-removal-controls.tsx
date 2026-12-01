"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { loginHref, MarketApiError, marketRequest } from "../lib/market-client";
import { useSession } from "./session-provider";
import { RemovalDialog } from "./removal-dialog";
import { clearAccountTabState, consumeRemovalNotice, describeRemovalError, isOkResult, writeRemovalNotice, type RemovalError } from "./removal-flow";
import styles from "./removal-controls.module.css";

/**
 * Quiet "Delete account" settings row. The session is cleared only after the
 * server confirms {ok:true}; a 409 leaves the account, listings and session as they were.
 */
export function AccountRemovalControls({ returnTo = "/account" }: { returnTo?: string }) {
  const router = useRouter();
  const { user, loading, refresh } = useSession();
  const checkId = useId();
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RemovalError | null>(null);
  const inFlight = useRef(false);
  const generation = useRef(0);
  // The identity this tab is acting as right now (unsettled while a session check runs).
  const live = useRef({ loading, id: user?.id ?? null });
  useEffect(() => { live.current = { loading, id: user?.id ?? null }; });
  const isLive = (id: string) => !live.current.loading && live.current.id === id;
  const [userId, setUserId] = useState<string | null>(null);
  useEffect(() => { if (!loading) setUserId(user?.id ?? null); }, [loading, user]);

  // Another sign-in (or sign-out) in this tab closes the dialog and ignores any late answer.
  useEffect(() => {
    if (openFor !== null && openFor !== userId) { generation.current += 1; inFlight.current = false; setOpenFor(null); setBusy(false); setError(null); setUnderstood(false); }
  }, [openFor, userId]);
  useEffect(() => () => { generation.current += 1; }, []);

  if (!userId && openFor === null) return null;

  const close = () => {
    if (inFlight.current) return;
    const expired = error?.reload;
    setOpenFor(null); setError(null); setUnderstood(false);
    if (expired) void refresh();
  };
  const confirm = async () => {
    const target = openFor;
    if (inFlight.current || !understood || !target || target !== userId || !isLive(target)) return;
    inFlight.current = true;
    const version = ++generation.current;
    setBusy(true); setError(null);
    try {
      const result = await marketRequest<unknown>("/auth/account", { method: "DELETE", headers: { "X-Demo-Expected-User": target } });
      if (version !== generation.current) return;
      if (!isOkResult(result)) throw new MarketApiError(502, "invalid_response", "");
      if (!isLive(target)) {
        // The tab switched identity while the request ran: never sign out, clear or redirect for
        // whoever is current now. Re-read the session the server actually holds instead.
        generation.current += 1; inFlight.current = false; setBusy(false); setOpenFor(null); setUnderstood(false);
        void refresh();
        return;
      }
      try { clearAccountTabState(sessionStorage); writeRemovalNotice(sessionStorage, "account", undefined); } catch { /* Optional storage. */ }
      // The server revoked this account's sessions without changing the browser cookie.
      // Re-read the current session rather than signing out a newly selected account.
      await refresh();
      inFlight.current = false;
      router.replace("/");
      router.refresh();
    } catch (err) {
      if (version !== generation.current) return;
      const failure = err instanceof MarketApiError ? err : new MarketApiError(0, "network_error", "");
      inFlight.current = false;
      setBusy(false);
      setError(describeRemovalError("account", failure.status, failure.code, failure.status === 409 ? failure.message : ""));
    }
  };

  const open = openFor !== null && (openFor === userId || busy);
  return <section className={styles.settings} aria-labelledby="account-removal-heading" data-tour="account-removal">
    <h2 id="account-removal-heading" className={styles.settingsTitle}>Delete account</h2>
    <p className={styles.settingsText}>Permanently close your demo account and take your listings off the catalogue.</p>
    <button type="button" className={`hd-btn hd-btn--ghost hd-btn--sm ${styles.trigger}`} aria-haspopup="dialog" onClick={() => { setError(null); setUnderstood(false); setOpenFor(userId); }}>Delete account…</button>
    <RemovalDialog id="delete-account" open={open} title="Delete your demo account?" confirmLabel="Delete account" busyLabel="Deleting…" busy={busy}
      confirmDisabled={!understood || !!error?.blocked || !!error?.signIn} onConfirm={() => { void confirm(); }} onCancel={close}
      footer={<>
        <label className={styles.check} htmlFor={checkId}>
          <input id={checkId} type="checkbox" checked={understood} disabled={busy} onChange={(event) => { setUnderstood(event.target.checked); if (!error?.signIn) setError(null); }} />
          <span>I understand my account and listings will be removed.</span>
        </label>
        {error ? <div className={styles.error} role="alert"><p>{error.text}</p>{error.signIn && <p><Link href={loginHref(returnTo)} prefetch={false}>Sign in again</Link></p>}</div> : null}
      </>}>
      <p>You will be signed out, and you can&apos;t undo this.</p>
      <ul className={styles.facts}>
        <li>All your listings are taken out of the catalogue.</li>
        <li>Pending requests for your listings are declined, and renters get their money back.</li>
        <li>Finish confirmed rentals, settle your demo wallet and cancel your own pending requests first.</li>
      </ul>
    </RemovalDialog>
  </section>;
}

/** Catalogue status line shown once after a confirmed removal in this tab. */
export function RemovalNotice() {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    try { const notice = consumeRemovalNotice(sessionStorage); if (notice) setText(notice.text); } catch { /* Optional storage. */ }
  }, []);
  if (!text) return null;
  return <p className={styles.notice} role="status"><span aria-hidden="true">✓ </span>{text}
    <button type="button" className={styles.dismiss} aria-label="Dismiss notice" onClick={() => setText(null)}>×</button></p>;
}
