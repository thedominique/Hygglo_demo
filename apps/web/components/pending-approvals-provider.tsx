"use client";

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { Booking } from "@demo/contracts";
import { marketRequest } from "../lib/market-client";
import { PendingApprovalStore } from "./pending-approvals";
import { useToast } from "./toast-provider";

/** Fired after an account approve/decline/cancel (and wallet changes) so the avatar dot refreshes at once. */
export const BOOKINGS_CHANGED_EVENTS = ["booking-approvals-changed", "demo-wallet-change"] as const;

const Context = createContext<PendingApprovalStore | null>(null);

export function PendingApprovalsProvider({ userId, enabled, children }: { userId: string | null; enabled: boolean; children: ReactNode }) {
  const store = useMemo(() => userId ? new PendingApprovalStore(userId, (signal) => marketRequest<{ items: Booking[] }>("/bookings", { signal })) : null, [userId]);
  const notify = useToast();
  // The first load is a baseline; only requests seen arriving on a later refresh announce themselves.
  useEffect(() => store?.onArrival((ids) => { notify("profile", { key: `request:${ids.join(",")}`, text: "You have a new rental request." }); }), [store, notify]);
  useEffect(() => {
    if (!store || !enabled) { store?.stop(); return; }
    let timer: ReturnType<typeof setInterval> | undefined;
    const pause = () => { if (timer) clearInterval(timer); timer = undefined; store.stop(); };
    const resume = () => {
      if (document.visibilityState !== "visible") { pause(); return; }
      store.start();
      if (!timer) timer = setInterval(() => { void store.refresh(); }, 60_000);
    };
    const changed = () => { void store.refresh(true); };
    const visibility = () => { if (document.visibilityState === "visible") resume(); else pause(); };
    resume();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("focus", resume);
    for (const name of BOOKINGS_CHANGED_EVENTS) window.addEventListener(name, changed);
    return () => {
      pause();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("focus", resume);
      for (const name of BOOKINGS_CHANGED_EVENTS) window.removeEventListener(name, changed);
    };
  }, [store, enabled]);
  return <Context.Provider value={store}>{children}</Context.Provider>;
}

const empty = () => () => undefined;
const none = () => null;

/** Number of the current user's requests awaiting their approval; 0 for guests or another identity. */
export function usePendingApprovals(currentUserId: string | null | undefined): number {
  const store = useContext(Context);
  const snapshot = useSyncExternalStore(store?.subscribe ?? empty, store?.getSnapshot ?? none, store?.getSnapshot ?? none);
  if (!store || !snapshot || !currentUserId || store.userId !== currentUserId) return 0;
  return store.count();
}
