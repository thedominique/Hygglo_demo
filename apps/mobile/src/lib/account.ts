import type { Booking } from "@demo/contracts";
// These helpers are pure TypeScript: reuse the web's persisted-policy grouping, never DOM components.
export { accountToday, bookingTab, bookingTiming, buildAccountOverview, responseTimeLeft, isOngoingBooking, myListingsPath } from "../../../web/lib/account-overview";
export { canComplete, pendingEarningsOre, ownerNote } from "../../../web/lib/booking-ui";
import { bookingTab, isOngoingBooking } from "../../../web/lib/account-overview";

export type RequestTab = "incoming" | "outgoing" | "bookings" | "history";
export const requestTabs: readonly RequestTab[] = ["incoming", "outgoing", "bookings", "history"];
export const requestTabLabel: Record<RequestTab, string> = { incoming: "Requests to review", outgoing: "My requests", bookings: "Bookings", history: "History" };

export function requestRows(bookings: readonly Booking[], userId: string, tab: RequestTab, today: string): Booking[] {
  return bookings.filter(b => (b.owner.id === userId || b.renter.id === userId) && (
    tab === "incoming" ? bookingTab(b, today) === "requests" && b.owner.id === userId && b.renter.id !== userId :
    tab === "outgoing" ? bookingTab(b, today) === "requests" && b.renter.id === userId : bookingTab(b, today) === tab
  )).sort((a, b) => {
    if (tab === "incoming") return (Date.parse(a.holdExpiresAt ?? "") || Infinity) - (Date.parse(b.holdExpiresAt ?? "") || Infinity) || a.startDate.localeCompare(b.startDate);
    return tab === "history" ? b.createdAt.localeCompare(a.createdAt) : a.startDate.localeCompare(b.startDate);
  });
}

export function rentalStatus(b: Booking, today: string): string {
  if (isOngoingBooking(b, today)) return "Ongoing";
  if (b.status === "confirmed") return bookingTab(b, today) === "history" ? (b.ownerEarningsStatus === "available" ? "Completed" : "Ended") : "Upcoming";
  return ({ pending_payment: "Awaiting payment", pending_approval: "Waiting for approval", declined: "Declined", payment_failed: "Payment failed", expired: "Expired", cancelled: "Cancelled" } as const)[b.status];
}

/** Exact decimal-to-öre parsing: never round an unreviewed floating-point amount. */
export function parseAmountOre(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}
export function oreLabel(ore: number): string {
  if (!Number.isSafeInteger(ore)) return "Unavailable";
  const sign = ore < 0 ? "−" : "";
  const absolute = Math.abs(ore);
  return `${sign}${Math.floor(absolute / 100).toLocaleString("en-GB")}.${String(absolute % 100).padStart(2, "0")} SEK`;
}
export function accountError(error: unknown): string {
  const blocked: Record<string, string> = {
    renter_requests_pending: "Cancel or settle your own pending rental requests before deleting your account.",
    pending_earnings: "Complete your confirmed demo rentals and settle their earnings before deleting your account.",
    active_rentals: "Confirmed demo rentals must be completed or settled before removal.",
    payment_unresolved: "A payment is still being resolved. Wait for its final status before removal.",
    payout_unresolved: "A test withdrawal is still being resolved. Check its final status before deleting your account.",
    balance_remaining: "Your demo wallet still has available credit. Settle the balance before deleting your account.",
    account_changed: "The signed-in account changed. Review the current account before deleting it.",
    removal_retry: "Your listings changed. Refresh and review removal again.",
    completion_unavailable: "Only a confirmed, paid rental under the current demo release policy can be completed.",
  };
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  return blocked[code] ?? (error instanceof Error && error.name !== "ZodError" ? error.message : "The demo response could not be read. Try again.");
}
export function isOk(value: unknown): value is { ok: true } {
  return !!value && typeof value === "object" && "ok" in value && value.ok === true;
}
export const ledgerKinds: Record<string, string> = {
  booking_reserve: "Balance used for rental request", booking_release: "Unfunded request balance returned",
  booking_refund: "Rental refund to demo balance", booking_income: "Rental earnings after owner fee",
  payout_reserve: "Reserved for MSS test withdrawal", payout_release: "Failed test withdrawal returned",
};
