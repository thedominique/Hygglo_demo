import type { MintedPaymentChallenge } from "./payment-challenge";
// Capabilities stay in memory, bounded. Failed mints are retried only explicitly.
const active = new Map<string, Promise<MintedPaymentChallenge>>();
let activeUser: string | null = null;
export function clearPaymentQrSession(): void { active.clear(); activeUser = null; }
export function setPaymentQrUser(userId: string | null): void {
  if (activeUser !== userId) { active.clear(); activeUser = userId; }
}
export function forgetPaymentQr(userId: string, bookingId: string): void { active.delete(`${userId}:${bookingId}`); }
export function cachedPaymentQr(userId: string, bookingId: string, load: () => Promise<MintedPaymentChallenge>): Promise<MintedPaymentChallenge> {
  const key = `${userId}:${bookingId}`;
  let pending = active.get(key);
  if (!pending) {
    pending = load();
    if (active.size >= 32) active.delete(active.keys().next().value!);
    active.set(key, pending);
  }
  return pending;
}
