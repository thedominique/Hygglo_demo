/**
 * A tiny, dependency-free transient-notice lane: one visible toast, at most `max` held in total
 * (current plus waiting), each key shown once per lane lifetime, auto-dismissed after `durationMs`.
 * Time is injected so lifecycle tests need no real clock. Only benign confirmations use it;
 * errors and payment outcomes stay persistent in their own components.
 */
export type Toast = { key: string; text: string };
type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void; now: () => number };

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export const TOAST_DURATION_MS = 3000;
export const TOAST_MAX = 3;

export class ToastQueue {
  private items: Toast[] = [];
  private seen = new Set<string>();
  private listeners = new Set<() => void>();
  private timer: unknown = null;
  private startedAt = 0;
  private remaining = 0;
  private paused = false;
  private closed = false;

  constructor(private durationMs = TOAST_DURATION_MS, private max = TOAST_MAX, private timers: Timers = realTimers) {}

  current = (): Toast | null => this.items[0] ?? null;
  size = () => this.items.length;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };

  /** Returns false for a duplicate key, after close(), or when nothing is added. */
  show = (toast: Toast): boolean => {
    if (this.closed || this.seen.has(toast.key)) return false;
    this.seen.add(toast.key);
    this.items.push(toast);
    // Cap the lane: keep the visible toast, drop the oldest waiting ones.
    while (this.items.length > this.max) this.items.splice(1, 1);
    if (this.items.length === 1) this.arm(this.durationMs);
    this.emit();
    return true;
  };

  dismiss = () => {
    if (!this.items.length) return;
    this.disarm();
    this.items.shift();
    this.paused = false;
    if (this.items.length) this.arm(this.durationMs);
    this.emit();
  };

  pause = () => {
    if (this.paused || this.timer === null) return;
    this.remaining = Math.max(0, this.remaining - (this.timers.now() - this.startedAt));
    this.disarm();
    this.paused = true;
  };

  resume = () => {
    if (!this.paused) return;
    this.paused = false;
    if (this.items.length) this.arm(this.remaining);
  };

  /** Cancels everything (account switch, unmount); later show() calls are ignored. */
  close = () => {
    this.closed = true;
    this.disarm();
    this.items = [];
    this.emit();
  };

  private arm(ms: number) {
    this.disarm();
    this.remaining = ms;
    this.startedAt = this.timers.now();
    this.timer = this.timers.set(this.dismiss, ms);
  }
  private disarm() { if (this.timer !== null) this.timers.clear(this.timer); this.timer = null; }
  private emit() { this.listeners.forEach((fn) => fn()); }
}
