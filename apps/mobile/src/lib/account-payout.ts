import { walletPayoutCreateSchema, walletPayoutSchema, type WalletPayout, type WalletResponse } from "@demo/contracts";

export type PayoutIntent = { requestId: string; amountOre: number };
export interface PayoutStorage { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void>; removeItem(key: string): Promise<void> }
export type PayoutTransport = (path: string, options: { method?: "GET" | "POST"; body?: unknown; expectedUserId: string; signal: AbortSignal }) => Promise<unknown>;
export const payoutPending = (status: string) => ["CREATING", "CREATED", "UNKNOWN"].includes(status);

// AsyncStorage has no compare-and-swap. Serialize every read/modify/write for this key across
// mounted and disposed controllers in this JS process, then compare the immutable operation id.
const storageOperations = new Map<string, Promise<void>>();
function withStorageKey<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = storageOperations.get(key) ?? Promise.resolve();
  const result = previous.then(operation);
  const settled = result.then(() => undefined, () => undefined);
  storageOperations.set(key, settled);
  void settled.then(() => { if (storageOperations.get(key) === settled) storageOperations.delete(key); });
  return result;
}
const sameIntent = (a: PayoutIntent, b: PayoutIntent) => a.requestId === b.requestId && a.amountOre === b.amountOre;

/** One durable intent per account, written before any POST. Unknown outcomes never create a second UUID. */
export class AccountPayout {
  private intent: PayoutIntent | null = null;
  private busy = false;
  private ready = false;
  private readonly key: string;
  constructor(private userId: string, private storage: PayoutStorage, private transport: PayoutTransport, private randomId: () => string) {
    this.key = `dominique:native:payout:v1:${userId}`;
  }
  get current() { return this.intent; }
  private async read(): Promise<PayoutIntent | null> {
    const raw = await this.storage.getItem(this.key);
    // Corrupt storage blocks rather than discarding a possibly submitted request.
    return raw === null ? null : walletPayoutCreateSchema.parse(JSON.parse(raw));
  }
  async restore(): Promise<PayoutIntent | null> {
    return withStorageKey(this.key, async () => {
      this.intent = await this.read();
      this.ready = true;
      return this.intent;
    });
  }
  async prepare(amountOre: number): Promise<PayoutIntent> {
    if (!this.ready) throw new Error("Load the saved test withdrawal before continuing.");
    if (this.busy) throw new Error("A test withdrawal is already being checked.");
    this.busy = true;
    try {
      return await withStorageKey(this.key, async () => {
        const saved = await this.read();
        if (saved) {
          this.intent = saved;
          if (saved.amountOre !== amountOre) throw new Error("Check the existing withdrawal before choosing another amount.");
          return saved;
        }
        const input = walletPayoutCreateSchema.parse({ requestId: this.randomId(), amountOre });
        await this.storage.setItem(this.key, JSON.stringify(input));
        this.intent = input;
        return input;
      });
    } finally { this.busy = false; }
  }
  async reconcile(wallet: WalletResponse, signal?: AbortSignal): Promise<void> {
    const intent = this.intent;
    if (!intent || signal?.aborted) return;
    const found = wallet.payouts.find(p => p.requestId === intent.requestId && p.amountOre === intent.amountOre);
    if (found && !payoutPending(found.status)) await this.clear(intent, signal);
  }
  async submit(signal: AbortSignal, knownPayout?: WalletPayout): Promise<WalletPayout> {
    if (this.busy) throw new Error("A test withdrawal is already being checked.");
    if (!this.ready || !this.intent) throw new Error("Review an explicit test amount first.");
    if (signal.aborted) throw new Error("This account view has closed. Reopen it to check your withdrawal.");
    const intent = this.intent;
    if (knownPayout && !sameIntent(knownPayout, intent)) throw new Error("Withdrawal identity changed. Refresh and try again.");
    this.busy = true;
    try {
      const raw = await this.transport(knownPayout ? `/wallet/payouts/${knownPayout.id}` : "/wallet/payouts", {
        method: knownPayout ? "GET" : "POST", ...(knownPayout ? {} : { body: intent }), expectedUserId: this.userId, signal,
      });
      // fetch may ignore cancellation or finish after unmount. Such a response owns no storage.
      if (signal.aborted) throw new Error("This account view has closed. Reopen it to check your saved withdrawal.");
      const payout = walletPayoutSchema.parse(raw);
      if (!sameIntent(payout, intent)) throw new Error("The withdrawal response did not match the reviewed request. Keep this request for checking.");
      if (!payoutPending(payout.status)) await this.clear(intent, signal);
      return payout;
    } finally { this.busy = false; }
  }
  private async clear(expected: PayoutIntent, signal?: AbortSignal) {
    await withStorageKey(this.key, async () => {
      if (signal?.aborted) return;
      const saved = await this.read();
      if (signal?.aborted) return;
      // An old controller must never remove a new controller's operation, even without abort.
      if (saved && !sameIntent(saved, expected)) return;
      if (saved) await this.storage.removeItem(this.key);
      // If removal failed, retain memory too: duplicate prevention wins.
      if (this.intent && sameIntent(this.intent, expected)) this.intent = null;
    });
  }
}
