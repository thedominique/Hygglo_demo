"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { CatalogueResponse } from "@demo/contracts";
import { AccountGuard } from "./account-guard";
import { errorMessage } from "./account-format";
import { marketRequest } from "../lib/market-client";
import { myListingsPath } from "../lib/account-overview";
import { listingImages } from "../lib/listing-images";
import styles from "./account-ui.module.css";
import d from "./account-dashboard.module.css";

export const LISTINGS_PATH = "/account/listings";
const PAGE_SIZE = 12;


/** Small lazy thumbnail from the existing listing image helper; no photo or a failed load shows a neutral placeholder, never a broken image. */
function Thumb({ listing }: { listing: CatalogueResponse["items"][number] }) {
  const image = listingImages(listing).images[0];
  const [failed, setFailed] = useState(false);
  return <span className={d.thumb} data-listing-thumb={image && !failed ? "image" : "placeholder"}>
    {image && !failed ? <img src={image.src} alt="" width={64} height={64} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} /> : <span aria-hidden="true">No photo</span>}
  </span>;
}

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; page: CatalogueResponse };

/** Own listings: a short preview on /account, bounded pages on /account/listings. Remounts per user (AccountGuard key). */
export function MyListings({ userId, mode }: { userId: string; mode: "preview" | "full" }) {
  const limit = mode === "preview" ? 3 : PAGE_SIZE;
  const [offset, setOffset] = useState(0);
  const [state, setState] = useState<State>({ status: "loading" });
  const [retry, setRetry] = useState(0);
  const gen = useRef(0);
  useEffect(() => {
    const ctl = new AbortController();
    const mine = ++gen.current;
    setState({ status: "loading" });
    marketRequest<CatalogueResponse>(myListingsPath(offset, limit), { signal: ctl.signal, cache: "no-store" })
      .then((page) => { if (mine === gen.current && !ctl.signal.aborted) setState({ status: "ready", page }); })
      .catch((e) => { if (mine === gen.current && !ctl.signal.aborted) setState({ status: "error", message: errorMessage(e) }); });
    return () => ctl.abort();
  }, [userId, offset, limit, retry]);

  const heading = mode === "preview" ? <h2 id="listings-heading">My listings{state.status === "ready" && state.page.total > 0 ? <> <span className={styles.count}>({state.page.total})</span></> : null}</h2> : null;
  let body;
  if (state.status === "loading") body = <p role="status" className={styles.muted}>Loading your listings…</p>;
  else if (state.status === "error") body = <p className={styles.muted} role="alert">Your listings could not be loaded. {state.message} <button type="button" className={d.linkButton} onClick={() => setRetry((n) => n + 1)}>Try again</button></p>;
  else if (state.page.total === 0) body = <p className={styles.muted}>You have no listings yet. <Link href="/create">Create a listing</Link>.</p>;
  else {
    const { page } = state;
    const first = offset + 1, last = offset + page.items.length;
    body = (
      <>
        <ul className={d.rows} data-my-listings={mode}>
          {page.items.map((l) => (
            <li key={l.id} className={`${d.row} ${d.listingRow}`} data-listing-id={l.id}>
                <Thumb listing={l} />
              <div className={d.rowMain}>
                <h4><Link href={`/listings/${l.id}`}>{l.title}</Link></h4>
                <p className={d.rowWhen}>{l.city} · SEK {l.dailyPriceSek} / day</p>
              </div>
              <div className={styles.actions}>
                <Link className="hd-btn hd-btn--outline" href={`/listings/${l.id}`} aria-label={`View ${l.title}`}>View</Link>
                <Link className="hd-btn hd-btn--outline" href={`/listings/${l.id}/edit`} aria-label={`Edit ${l.title}`}>Edit</Link>
              </div>
            </li>
          ))}
        </ul>
        {mode === "preview"
          ? (page.total > page.items.length ? <p className={d.seeAll}><Link className="hd-btn hd-btn--outline" href={LISTINGS_PATH} data-see-all-listings="">See all my listings ({page.total})</Link></p> : null)
          : (
            <nav className={d.pager} aria-label="Listing pages">
              <button type="button" className="hd-btn hd-btn--outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>Previous</button>
              <span role="status">{first}–{last} of {page.total}</span>
              <button type="button" className="hd-btn hd-btn--outline" disabled={page.nextOffset === null} onClick={() => page.nextOffset !== null && setOffset(page.nextOffset)}>Next</button>
            </nav>
          )}
      </>
    );
  }
  return mode === "preview"
    ? <section id="account-listings" className={styles.section} aria-labelledby="listings-heading" tabIndex={-1}>{heading}{body}</section>
    : <>{body}</>;
}

export function AccountListings() {
  return (
    <AccountGuard returnTo={LISTINGS_PATH} title="My listings" className={d.listShell}>
      {(user) => (
        <>
          <header className={d.head}>
            <div>
              <p className={d.back}><Link href="/account">← Your account</Link></p>
              <h1>My listings</h1>
              <p>Items you offer for rent. View or edit each one.</p>
            </div>
            <p className={d.headLinks}><Link className="hd-btn hd-btn--outline hd-btn--sm" href="/create">Create listing</Link></p>
          </header>
          <div className={d.body}><section className={styles.section} aria-label="Your listings"><MyListings userId={user.id} mode="full" /></section></div>
        </>
      )}
    </AccountGuard>
  );
}
