"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Listing } from "@demo/contracts";
import { loginHref, MarketApiError, marketRequest } from "../lib/market-client";
import { useSession } from "./session-provider";
import { RemovalDialog } from "./removal-dialog";
import { describeRemovalError, isOkResult, writeRemovalNotice, type RemovalError } from "./removal-flow";
import styles from "./removal-controls.module.css";

/** Owner-only "Remove listing". The listing disappears only after the server confirms {ok:true}. */
export function ListingRemovalControls({ listing }: { listing: Pick<Listing, "id" | "title" | "owner"> }) {
  const router = useRouter();
  const { user, loading, refresh } = useSession();
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RemovalError | null>(null);
  const inFlight = useRef(false);
  const generation = useRef(0);
  // The identity this tab is acting as right now (unsettled while a session check runs).
  const live = useRef({ loading, id: user?.id ?? null });
  useEffect(() => { live.current = { loading, id: user?.id ?? null }; });
  const isLive = (id: string) => !live.current.loading && live.current.id === id;
  // A session check in flight keeps the last known user; only a settled different (or no) user counts.
  const [userId, setUserId] = useState<string | null>(null);
  useEffect(() => { if (!loading) setUserId(user?.id ?? null); }, [loading, user]);
  const ownsListing = !!userId && userId === listing.owner?.id;

  // A different (or no) user invalidates an open dialog and any answer still on its way.
  useEffect(() => {
    if (openFor !== null && openFor !== userId) { generation.current += 1; inFlight.current = false; setOpenFor(null); setBusy(false); setError(null); }
  }, [openFor, userId]);
  useEffect(() => () => { generation.current += 1; }, []);

  if (!ownsListing) return null;

  const close = () => {
    if (inFlight.current) return;
    const expired = error?.reload;
    setOpenFor(null); setError(null);
    if (expired) void refresh();
  };
  const confirm = async () => {
    const target = openFor;
    if (inFlight.current || !target || target !== userId || !isLive(target)) return;
    inFlight.current = true;
    const version = ++generation.current;
    setBusy(true); setError(null);
    try {
      const result = await marketRequest<unknown>(`/listings/${encodeURIComponent(listing.id)}`, { method: "DELETE" });
      if (version !== generation.current) return;
      if (!isOkResult(result)) throw new MarketApiError(502, "invalid_response", "");
      if (!isLive(target)) {
        // A different identity is current now: no redirect or notice for them; just show fresh server state.
        generation.current += 1; inFlight.current = false; setBusy(false); setOpenFor(null);
        router.refresh();
        return;
      }
      try { writeRemovalNotice(sessionStorage, "listing", listing.title); } catch { /* The removal itself is confirmed; only the notice is lost. */ }
      router.replace("/");
      router.refresh();
    } catch (err) {
      if (version !== generation.current) return;
      const failure = err instanceof MarketApiError ? err : new MarketApiError(0, "network_error", "");
      const described = describeRemovalError("listing", failure.status, failure.code, failure.status === 409 ? failure.message : "");
      inFlight.current = false;
      setBusy(false);
      setError(described);
    }
  };

  const open = openFor !== null && openFor === userId;
  return <>
    <button type="button" className={`hd-btn hd-btn--ghost hd-btn--sm ${styles.trigger}`} aria-haspopup="dialog" onClick={() => { setError(null); setOpenFor(userId); }}>Remove listing</button>
    <RemovalDialog id="remove-listing" open={open} title="Remove this listing?" confirmLabel="Remove listing" busyLabel="Removing…" busy={busy} confirmDisabled={!!error?.blocked || !!error?.signIn}
      onConfirm={() => { void confirm(); }} onCancel={close}
      footer={error ? <div className={styles.error} role="alert"><p>{error.text}</p>{error.signIn && <p><Link href={loginHref(`/listings/${listing.id}`)} prefetch={false}>Sign in again</Link></p>}</div> : null}>
      <p><strong>{listing.title}</strong> will be taken out of the catalogue.</p>
      <ul className={styles.facts}>
        <li>Any pending requests for it are declined, and renters get their money back.</li>
        <li>Finished rentals stay in your history.</li>
      </ul>
    </RemovalDialog>
  </>;
}
