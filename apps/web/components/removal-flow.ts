// Pure helpers shared by the listing-removal and account-removal controls.
// No React, no fetch: unit tested in test/removal-flow.test.ts.

/** One-shot sessionStorage key: the catalogue shows its text once, then removes it. */
export const REMOVAL_NOTICE_KEY = "demo:removal-notice";
/** A notice older than this is stale (closed tab, back navigation) and is dropped, never shown. */
export const REMOVAL_NOTICE_MAX_AGE_MS = 60_000;

export type RemovalKind = "listing" | "account";
export type RemovalNotice = { kind: RemovalKind; text: string; at: number };

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "length" | "key">;

export function removalNoticeText(kind: RemovalKind, title?: string): string {
  if (kind === "account") return "Your demo account was deleted and you are signed out. Your listings were removed and their pending requests declined.";
  const name = title?.trim() ? `“${title.trim().slice(0, 80)}”` : "Your listing";
  return `${name} was removed. Any pending requests were declined and their money returned to the renters.`;
}

export function writeRemovalNotice(storage: StorageLike, kind: RemovalKind, title: string | undefined, now = Date.now()): void {
  const notice: RemovalNotice = { kind, text: removalNoticeText(kind, title), at: now };
  storage.setItem(REMOVAL_NOTICE_KEY, JSON.stringify(notice));
}

/** Reads and always removes the marker; returns it only when well-formed and fresh. */
export function consumeRemovalNotice(storage: StorageLike, now = Date.now()): RemovalNotice | null {
  const raw = storage.getItem(REMOVAL_NOTICE_KEY);
  if (raw === null) return null;
  storage.removeItem(REMOVAL_NOTICE_KEY);
  try {
    const value = JSON.parse(raw) as Partial<RemovalNotice>;
    if ((value.kind !== "listing" && value.kind !== "account") || typeof value.text !== "string" || typeof value.at !== "number") return null;
    if (now - value.at < 0 || now - value.at > REMOVAL_NOTICE_MAX_AGE_MS) return null;
    // The text is regenerated from our own templates only; stored text is never rendered as given.
    return { kind: value.kind, text: value.kind === "account" ? removalNoticeText("account") : value.text.slice(0, 220), at: value.at };
  } catch { return null; }
}

/** Per-user tab state that must not survive account deletion (checkout drafts, one-shot markers). */
export function clearAccountTabState(storage: StorageLike): void {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && (key.startsWith("demo-checkout:") || key === "demo:published-listing" || key === "demo:saved-listing")) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
}

/** reload: the session must be re-read when the dialog closes (expired, or another account is now signed in). */
export type RemovalError = { text: string; signIn: boolean; blocked: boolean; reload?: boolean };

const BLOCKED_FALLBACK: Record<string, string> = {
  active_rentals: "Complete or settle your confirmed demo rentals first.",
  payment_unresolved: "A payment is still being resolved. Wait for its final status first.",
  payout_unresolved: "A payout is still being resolved. Wait for its final status first.",
  balance_remaining: "Your demo wallet still has available credit. Settle the balance first.",
  pending_earnings: "Complete your confirmed demo rentals and settle their earnings first.",
  renter_requests_pending: "Cancel or settle your pending rental requests first.",
};

/** Maps a failed DELETE to user-facing text. 409 keeps the server's reason; nothing is removed locally. */
export function describeRemovalError(kind: RemovalKind, status: number, code: string, message: string): RemovalError {
  if (status === 401) return { text: "Your sign-in has expired. Sign in again, then try once more.", signIn: true, blocked: false, reload: true };
  if (status === 409 && code === "account_changed") return { text: `Nothing was deleted. ${message.trim() || "This browser is now signed in to a different account."}`, signIn: false, blocked: true, reload: true };
  if (status === 403) return { text: kind === "listing" ? "Only the owner can remove this listing." : "You can only delete your own account.", signIn: false, blocked: false };
  if (status === 404 && kind === "listing") return { text: "This listing was not found. It may already have been removed.", signIn: false, blocked: false };
  if (status === 409 && code === "removal_retry") return { text: message.trim() || "Something changed while deleting. Please try again.", signIn: false, blocked: false };
  if (status === 409) {
    const text = message.trim() || BLOCKED_FALLBACK[code] || "Something still needs to be settled first.";
    return { text: `${kind === "listing" ? "This listing can't be removed yet." : "Your account can't be deleted yet."} ${text}`, signIn: false, blocked: true };
  }
  if (status === 0) return { text: "The connection was interrupted. Refresh the page to check whether anything changed before trying again.", signIn: false, blocked: false };
  return { text: kind === "listing" ? "The listing could not be removed. Refresh the page to check it, then try again." : "Your account could not be deleted. Refresh the page to check it, then try again.", signIn: false, blocked: false };
}

export function isOkResult(value: unknown): boolean {
  return typeof value === "object" && value !== null && (value as { ok?: unknown }).ok === true;
}
