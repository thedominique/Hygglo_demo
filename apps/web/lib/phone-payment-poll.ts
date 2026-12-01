import type { PaymentChallenge } from "./payment-challenge";

export function phonePaymentTerminal(state: PaymentChallenge | null): boolean {
  return !!state && ["paid", "failed", "expired", "cancelled"].includes(state.status);
}

/** Fast only while MSS is settling, bounded to 10 seconds, then back off.
 * Idle links and genuine BankID collection retain their independent 4s cadence.
 */
export function phonePaymentPollDelay(state: PaymentChallenge, elapsed: number): number | null {
  if (phonePaymentTerminal(state)) return null;
  if (state.status === "processing") return elapsed < 10000 ? 500 : elapsed < 30000 ? 1000 : 4000;
  return 4000;
}

/** One read at a time, including repeated manual refreshes. Writes suspend reads;
 * an aborted/late response can neither render nor schedule another timer.
 */
export function createPhonePaymentPoller(options: {
  read: (signal: AbortSignal) => Promise<PaymentChallenge>;
  receive: (state: PaymentChallenge) => void;
  error: (error: unknown) => void;
  /** True while a resolve write is in flight: authoritative reads continue at the fast cadence. */
  fast?: () => boolean;
  now?: () => number;
  schedule?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  unschedule?: (timer: ReturnType<typeof setTimeout>) => void;
}) {
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? setTimeout, unschedule = options.unschedule ?? clearTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | null = null;
  let stopped = false, paused = false, queued = false, processingSince: number | null = null;
  function clear() { if (timer !== undefined) unschedule(timer); timer = undefined; }
  async function run() {
    clear();
    if (stopped || paused) return;
    if (active) { queued = true; return; }
    const controller = new AbortController(); active = controller;
    let delay: number | null = null;
    try {
      const state = await options.read(controller.signal);
      if (stopped || controller.signal.aborted) return;
      if (state.status === "processing") processingSince ??= now(); else processingSince = null;
      options.receive(state);
      delay = phonePaymentPollDelay(state, processingSince === null ? 0 : now() - processingSince);
      if (delay !== null && options.fast?.()) delay = Math.min(delay, 500);
      if (delay === null) queued = false;
    } catch (error) {
      if (!stopped && !controller.signal.aborted) options.error(error);
    } finally {
      active = null;
      if (!stopped && !paused) {
        if (queued) { queued = false; void run(); }
        else if (delay !== null) timer = schedule(() => { void run(); }, delay);
      }
    }
  }
  return {
    refresh() { paused = false; void run(); },
    suspend() { paused = true; queued = false; clear(); active?.abort(); },
    stop() { stopped = true; queued = false; clear(); active?.abort(); },
  };
}
