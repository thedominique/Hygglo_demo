import type { SwishStatus, SwishTransaction } from "@demo/contracts";

export const POLL_INTERVAL_MS = 4000;
export const POLL_MAX_MS = 60000;

/** Only these states may still change; PAID/DECLINED/ERROR/CANCELLED are terminal. */
export function isPending(status: SwishStatus): boolean {
  return status === "CREATING" || status === "CREATED" || status === "UNKNOWN";
}

export type PollOutcome =
  | { state: "settled"; tx: SwishTransaction }
  | { state: "timeout"; tx: SwishTransaction }
  | { state: "aborted"; tx: SwishTransaction };

export interface PollOptions {
  initial: SwishTransaction;
  fetchTx: (id: string, signal: AbortSignal) => Promise<SwishTransaction | null>;
  signal: AbortSignal;
  onUpdate?: (tx: SwishTransaction) => void;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  intervalMs?: number;
  maxMs?: number;
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Polls modestly until terminal, abort or deadline. A failed poll (null) keeps the last
 * known state; success is never inferred from silence or timeout.
 */
export async function pollUntilSettled(options: PollOptions): Promise<PollOutcome> {
  const { fetchTx, signal, onUpdate } = options;
  const sleep = options.sleep ?? abortableSleep;
  const interval = options.intervalMs ?? POLL_INTERVAL_MS;
  const max = options.maxMs ?? POLL_MAX_MS;
  let tx = options.initial;
  let elapsed = 0;
  while (isPending(tx.status)) {
    if (signal.aborted) return { state: "aborted", tx };
    if (elapsed >= max) return { state: "timeout", tx };
    await sleep(interval, signal);
    elapsed += interval;
    if (signal.aborted) return { state: "aborted", tx };
    const next = await fetchTx(tx.id, signal).catch(() => null);
    if (signal.aborted) return { state: "aborted", tx };
    if (next && next.id === tx.id) {
      tx = next;
      onUpdate?.(tx);
    }
  }
  return { state: "settled", tx };
}

/** Keeps the newest 8 locally created transactions, newest first, replacing by id. */
export function rememberTransaction(history: SwishTransaction[], tx: SwishTransaction): SwishTransaction[] {
  return [tx, ...history.filter((item) => item.id !== tx.id)].slice(0, 8);
}
