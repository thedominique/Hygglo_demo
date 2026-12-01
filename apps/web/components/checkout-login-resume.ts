import { calendarDateSchema } from "@demo/contracts";
import type { Selection } from "./listing-dates";

// A login continuation contains dates only, never a request, quote, phone or identity.
export const CHECKOUT_RESUME_PARAM = "checkoutResume";
export const CHECKOUT_RESUME_TTL_MS = 30 * 60 * 1000;
export const checkoutResumeKey = (listingId: string) => `demo-checkout-login:${listingId}`;
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
const tokenPattern = /^[a-f0-9-]{36}$/i;

export function rememberCheckoutLogin(storage: Storage, listingId: string, selection: Selection, token: string, now = Date.now()): boolean {
  if (!tokenPattern.test(token) || !selection.startDate || !calendarDateSchema.safeParse(selection.startDate).success || (selection.endDate !== null && !calendarDateSchema.safeParse(selection.endDate).success)) return false;
  try {
    storage.setItem(checkoutResumeKey(listingId), JSON.stringify({ listingId, token, selection: { startDate: selection.startDate, endDate: selection.endDate }, createdAt: now }));
    return true;
  } catch { return false; }
}

/** Call only after authenticated session validation. A matching return is consumed even
 * when an owner or an existing frozen request prevents using its dates. */
export function takeCheckoutLogin(storage: Storage, listingId: string, token: string | null, now = Date.now()): Selection | null {
  if (!token || !tokenPattern.test(token)) return null;
  try {
    const value = JSON.parse(storage.getItem(checkoutResumeKey(listingId)) ?? "null");
    if (!value || value.token !== token || value.listingId !== listingId) return null;
    storage.removeItem(checkoutResumeKey(listingId));
    if (typeof value.createdAt !== "number" || now < value.createdAt || now - value.createdAt > CHECKOUT_RESUME_TTL_MS || !value.selection || !calendarDateSchema.safeParse(value.selection.startDate).success || (value.selection.endDate !== null && !calendarDateSchema.safeParse(value.selection.endDate).success)) return null;
    return { startDate: value.selection.startDate, endDate: value.selection.endDate };
  } catch { return null; }
}

export function checkoutLoginReturn(pathname: string, token: string): string {
  return `${pathname}?${CHECKOUT_RESUME_PARAM}=${encodeURIComponent(token)}`;
}

/** Remove only our one-shot query, preserving unrelated listing URL state. */
export function clearCheckoutLoginReturn(href: string): string {
  const url = new URL(href);
  url.searchParams.delete(CHECKOUT_RESUME_PARAM);
  return url.pathname + url.search + url.hash;
}
