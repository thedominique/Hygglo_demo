import type { Booking } from "@demo/contracts";
import { canDecide } from "../lib/booking-ui";

type ApprovalBooking = Parameters<typeof canDecide>[0] & Pick<Booking, "holdExpiresAt"> & { id?: string };

/** A request the signed-in owner must still approve or decline: funded and its hold not yet expired. */
export function needsOwnerApproval(b: ApprovalBooking, userId: string, now = Date.now()): boolean {
  if (!canDecide(b, userId) || !["paid", "credited"].includes(b.paymentStatus)) return false;
  return b.holdExpiresAt === null || Date.parse(b.holdExpiresAt) > now;
}

export function pendingApprovalCount(items: ApprovalBooking[], userId: string, now = Date.now()): number {
  return items.filter((b) => needsOwnerApproval(b, userId, now)).length;
}

export function approvalAccountLabel(name: string, count: number): string {
  return `My account for ${name}${count > 0 ? `, ${count} ${count === 1 ? "request needs" : "requests need"} your approval` : ""}`;
}

type Snapshot = { items: ApprovalBooking[] | null };
type FetchBookings = (signal: AbortSignal) => Promise<{ items: ApprovalBooking[] }>;

/**
 * One store per signed-in identity (the provider is keyed by user id). Requests are shared and
 * deduplicated; a stopped or invalidated store ignores late results so another user's dot never shows.
 */
export class PendingApprovalStore {
  private snapshot: Snapshot = { items: null };
  private listeners = new Set<() => void>();
  private controller: AbortController | null = null;
  private pending: Promise<void> | null = null;
  private generation = 0;
  private active = false;
  /** Ids of actionable requests already seen by this identity's store; null until the first load (baseline). */
  private known: Set<string> | null = null;
  private arrivals = new Set<(ids: string[]) => void>();
  constructor(readonly userId: string, private fetchBookings: FetchBookings) {}
  getSnapshot = () => this.snapshot;
  /** Called with ids of actionable requests that appeared after the first load; old ones never fire. */
  onArrival = (listener: (ids: string[]) => void) => { this.arrivals.add(listener); return () => { this.arrivals.delete(listener); }; };
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  count = (now = Date.now()) => pendingApprovalCount(this.snapshot.items ?? [], this.userId, now);
  start = () => { this.active = true; void this.refresh(); };
  stop = () => { this.active = false; this.invalidate(); };
  private noteArrivals(items: ApprovalBooking[]) {
    const ids = items.filter((b) => b.id && needsOwnerApproval(b, this.userId)).map((b) => b.id!);
    if (!this.known) { this.known = new Set(ids); return; }
    const fresh = ids.filter((id) => !this.known!.has(id));
    fresh.forEach((id) => this.known!.add(id));
    if (fresh.length) this.arrivals.forEach((fn) => fn(fresh));
  }
  private invalidate() { this.generation++; this.controller?.abort(); this.controller = null; this.pending = null; }
  refresh = (invalidate = false): Promise<void> => {
    if (invalidate) this.invalidate();
    if (!this.active) return Promise.resolve();
    if (this.pending) return this.pending;
    const controller = new AbortController();
    this.controller = controller;
    const version = ++this.generation;
    this.pending = this.fetchBookings(controller.signal).then((result) => {
      if (!controller.signal.aborted && this.active && version === this.generation) {
        this.snapshot = { items: result.items };
        this.listeners.forEach((fn) => fn());
        this.noteArrivals(result.items);
      }
    }).catch(() => { /* keep the last known state; the next focus or event retries */ })
      .finally(() => { if (version === this.generation) this.pending = null; });
    return this.pending;
  };
}
