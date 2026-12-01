"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Listing } from "@demo/contracts";
import { useSession } from "./session-provider";
import { useToast } from "./toast-provider";
import styles from "./listing-edit.module.css";
import { ListingRemovalControls } from "./listing-removal-controls";
import removalStyles from "./removal-controls.module.css";

export function ListingOwnerActions({ listing }: { listing: Listing }) {
  const { user, loading } = useSession();
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  const notify = useToast();
  const ownsListing = !loading && !!user && user.id === listing.owner?.id;
  useEffect(() => {
    if (!ownsListing) return;
    const url = new URL(window.location.href);
    for (const [flag, marker, text] of [
      ["published", "demo:published-listing", "Your listing was successfully published"],
      ["saved", "demo:saved-listing", "Your listing was successfully saved"],
    ]) {
      try {
        if (url.searchParams.get(flag!) !== "1" || sessionStorage.getItem(marker!) !== listing.id) continue;
        sessionStorage.removeItem(marker!);
        // Publishing is a brief benign confirmation (toast, consumed once); saving keeps its persistent notice.
        if (flag === "published") notify("top", { key: `published:${listing.id}`, text: text! });
        else setNotice({ id: listing.id, text: text! });
        url.searchParams.delete(flag!);
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
      } catch { /* Storage may be unavailable; never invent a confirmation from query text alone. */ }
    }
  }, [ownsListing, listing.id, notify]);
  if (!ownsListing) return null;
  return <div className={styles.ownerActions} data-tour="listing-owner-actions">
    {notice?.id === listing.id && <p className={styles.success} role="status"><span aria-hidden="true">✓ </span>{notice.text}</p>}
    <div className={removalStyles.ownerRow}>
      <Link href={`/listings/${listing.id}/edit`} prefetch={false} className="hd-btn hd-btn--secondary">Edit listing</Link>
      <ListingRemovalControls listing={listing} />
    </div>
  </div>;
}
