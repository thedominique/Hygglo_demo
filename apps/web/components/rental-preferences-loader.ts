import { bookingsResponseSchema, type Booking } from "@demo/contracts";

export type RentalHistoryState = { userId: string | null; status: "anonymous" | "loading" | "ready" | "error"; items: Booking[] };
export const anonymousRentalHistory: RentalHistoryState = { userId: null, status: "anonymous", items: [] };
type Request = (path: string, options: RequestInit) => Promise<unknown>;

/** Render-time identity gate hides the previous account before effect cleanup or a new fetch. */
export function visibleRentalHistory(state: RentalHistoryState, userId: string | null): RentalHistoryState {
  if (!userId) return anonymousRentalHistory;
  return state.userId === userId ? state : { userId, status: "loading", items: [] };
}

/** One cancellable private request per identity, with no polling, persistence or shared cache. */
export function loadRentalHistory(userId: string, request: Request, publish: (state: RentalHistoryState) => void): () => void {
  const controller = new AbortController();
  publish({ userId, status: "loading", items: [] });
  void request("/bookings", { signal: controller.signal, cache: "no-store" }).then((result) => {
    if (controller.signal.aborted) return;
    const parsed = bookingsResponseSchema.parse(result);
    // Defence in depth: the API includes both owner and renter bookings.
    const items = parsed.items.filter((item) => item.renter.id === userId && item.owner.id !== userId);
    publish({ userId, status: "ready", items });
  }).catch(() => {
    if (!controller.signal.aborted) publish({ userId, status: "error", items: [] });
  });
  return () => controller.abort();
}
