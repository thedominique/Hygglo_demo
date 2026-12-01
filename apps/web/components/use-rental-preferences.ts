"use client";

import { useEffect, useMemo, useState } from "react";
import type { Listing } from "@demo/contracts";
import { buildRentalPreferences, stockholmToday } from "../lib/catalogue-personalization";
import { marketRequest } from "../lib/market-client";
import { useSession } from "./session-provider";
import { anonymousRentalHistory, loadRentalHistory, visibleRentalHistory } from "./rental-preferences-loader";

export function useRentalPreferences(listings: Listing[]) {
  const { user, loading } = useSession();
  // Hide private state immediately while any sign-in/out or account change is unresolved.
  const userId = !loading ? user?.id ?? null : null;
  const [history, setHistory] = useState(anonymousRentalHistory);
  useEffect(() => {
    if (!userId) { setHistory(anonymousRentalHistory); return; }
    return loadRentalHistory(userId, marketRequest, setHistory);
  }, [userId]);
  const visible = visibleRentalHistory(history, userId);
  const today = stockholmToday();
  const profile = useMemo(() => visible.status === "ready" ? buildRentalPreferences(visible.items, listings, userId, today) : null, [visible.status, visible.items, listings, userId, today]);
  return { profile, status: visible.status };
}
