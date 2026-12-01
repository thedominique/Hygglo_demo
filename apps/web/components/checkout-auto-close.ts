/** Successful payment confirmations (sent, pending approval or confirmed) close after this long unless the payer keeps them open. */
export const AUTO_CLOSE_MS = 30_000;
/** Declined/refunded final notices keep the shorter delay. */
export const AUTO_CLOSE_FINAL_MS = 10_000;
export const AUTO_CLOSE_SECONDS = AUTO_CLOSE_MS / 1000;

/** Delay for a key from autoCloseKey: declined/refunded notices 10 s, everything else (successful payment) 30 s. */
export function autoCloseDelayMs(key: string): number {
  return /:declined:\d+:\d+$/.test(key) ? AUTO_CLOSE_FINAL_MS : AUTO_CLOSE_MS;
}
export function autoCloseSeconds(key: string): number { return autoCloseDelayMs(key) / 1000; }

export type AutoCloseTimers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};

/**
 * One pending close at a time. arm(key) restarts the countdown only when the
 * terminal state key changes (sent → declined cancels the 30 s timer and starts a fresh 10 s and drops "keep open");
 * dispose() cancels so a stale timer can never close a newer dialog.
 */
export function createAutoClose(onClose: () => void, timers: AutoCloseTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) }, delayMs: number | ((key: string) => number) = autoCloseDelayMs) {
  let handle: unknown = null;
  let current: string | null = null;
  let kept = false;
  const cancel = () => { if (handle !== null) timers.clear(handle); handle = null; };
  return {
    arm(key: string | null) {
      if (key === current) return;
      cancel(); current = key; kept = false;
      if (key === null) return;
      const mine = key;
      handle = timers.set(() => { handle = null; if (current === mine && !kept) onClose(); }, typeof delayMs === "function" ? delayMs(key) : delayMs);
    },
    keepOpen() { kept = true; cancel(); },
    isKept: () => kept,
    dispose() { cancel(); current = null; },
  };
}

/** Key of a finished, financially settled state; null for pending, unknown, submitting or failed ones. */
export function autoCloseKey(b: { id: string; status: string; paymentStatus: string; walletReturnedOre: number; originalRefundOre?: number } | null, outcome: string, submitting: boolean): string | null {
  if (!b || submitting) return null;
  if (["unknown", "failed", "error", "pending", "not_paid"].includes(b.paymentStatus) && outcome !== "closed") return null;
  if (["pending_payment", "payment_failed"].includes(b.status)) return null;
  if (outcome === "sent") return `${b.id}:${b.status}:${b.paymentStatus}`;
  if (outcome === "closed" && b.status === "declined" && ["refunded", "credited"].includes(b.paymentStatus) && (b.walletReturnedOre > 0 || (b.originalRefundOre ?? 0) > 0)) return `${b.id}:declined:${b.walletReturnedOre}:${b.originalRefundOre ?? 0}`;
  return null;
}
