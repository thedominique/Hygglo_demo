import { availabilitySchema, bookingCreateSchema, bookingPaymentChallengeMintSchema, bookingReplacementSchema, bookingSchema, calendarDateSchema, walletResponseSchema, type Availability, type Booking, type BookingCreate, type BookingReplacement } from "@demo/contracts";
import { addDays, inclusiveDays, validateRange, type DateRange } from "../../../web/components/listing-dates";
import { canReplaceRequest, projectedReplacementWallet } from "../../../web/lib/request-replacement";
import { WEB_BASE_URL } from "./config";

export { addDays, addMonths, formatCheckoutRange, formatDate, formatMonth, inclusiveDays, isBlocked, monthGrid, monthKey, nextSelection, resolveRange, type Selection, type DateRange } from "../../../web/components/listing-dates";
export { canReplaceRequest, REPLACEMENT_WARNING } from "../../../web/lib/request-replacement";

export type PaymentMethod = "swish" | "wallet";
/** Native-owned draft. `paymentScenario` exists only on legacy saved drafts; new QR checkouts never send it.
 * The Swish test phone number is deliberately NOT part of the draft: it is never persisted or sent. */
export type RequestDraft = { startDate: string; endDate: string; note: string; useBalance: boolean; refundPreference: "original" | "wallet"; method?: PaymentMethod | null; paymentScenario?: "success" | "error" };
export type PaymentChallenge = { token: string; url: string; amountOre: number; expiresAt: string; status: "waiting" | "processing" | "paid" | "failed" | "unknown" | "expired" | "cancelled" };
export type BookingScope = { userId: string; listingId: string; parentId: string | null };
export type BookingQuote = { availability: Availability; walletOre: number; projectedWalletOre: number; totalOre: number; walletAppliedOre: number; swishAmountOre: number; days: number; original?: Booking };
export type BookingTransport = (path: string, options?: { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: unknown; expectedUserId?: string; signal?: AbortSignal }) => Promise<unknown>;
export type BookingStorage = { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void>; remove(key: string): Promise<void> };
export type SavedBooking = {
  version: 1; scope: BookingScope; source: RequestDraft; payloadJson: string | null;
  quotedTotalOre: number | null; bookingId: string | null; phase: "draft" | "frozen" | "rejected" | "settled";
};
export type BookingState = { loaded: boolean; busy: boolean; saved: SavedBooking | null; booking: Booking | null; error: string | null; challenge: PaymentChallenge | null; challengeBusy: boolean; challengeError: string | null };
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export const bookingStorageKey = (s: BookingScope) => `native-booking:v1:${s.userId}:${s.listingId}:${s.parentId ?? "new"}`;
export const blankDraft = (range: DateRange): RequestDraft => ({ startDate: range.startDate, endDate: range.endDate, note: "", useBalance: false, refundPreference: "original", method: null });
/** Swedish mobile test-number format only (07xxxxxxxx or 467xxxxxxxx). UI-side check; the value never leaves the field. */
export const SWISH_TEST_NUMBER = /^(?:07\d{8}|467\d{8})$/;
export const digitsOnly = (text: string) => text.replace(/\D/g, "").slice(0, 11);
export const validSwishTestNumber = (text: string) => SWISH_TEST_NUMBER.test(text);
export const paymentUrl = (token: string, base = WEB_BASE_URL) => `${base}/pay#token=${token}`;
/** Wallet is offered when there is any balance, but enabled only when it covers the whole total. */
export function walletOption(quote: Pick<BookingQuote, "projectedWalletOre" | "totalOre"> | null): { visible: boolean; enabled: boolean; reason: string | null } {
  if (!quote || quote.projectedWalletOre <= 0) return { visible: false, enabled: false, reason: null };
  const enabled = quote.projectedWalletOre >= quote.totalOre;
  return { visible: true, enabled, reason: enabled ? null : `Wallet ${money(quote.projectedWalletOre)} cannot cover the full ${money(quote.totalOre)}. Pay with Swish.` };
}
/** Pick a method: wallet means the whole total from the wallet; Swish means the whole total through the QR test flow. */
export const methodPatch = (method: PaymentMethod): Partial<RequestDraft> => ({ method, useBalance: method === "wallet" });
/** Restored drafts drop legacy outcome selectors; frozen payloads are never rewritten. */
export function normalizeDraft(d: RequestDraft): RequestDraft {
  const { paymentScenario: _legacy, ...rest } = d;
  return { ...rest, method: d.method === "swish" || d.method === "wallet" ? d.method : null };
}
export function needsChallenge(b: Booking | null): boolean {
  // Only an unchosen gate can mint. After the phone page chose an outcome the server owns the attempt:
  // poll the booking, never re-mint (the API answers 409 by design).
  return Boolean(b && b.paymentFlow === "qr" && b.status === "pending_payment" && b.swishAmountOre > 0 && !b.paymentChoice && ["not_paid", "pending"].includes(b.paymentStatus));
}
export function money(ore: number): string {
  if (!Number.isSafeInteger(ore) || ore < 0) throw new Error("Invalid money value.");
  return `${Math.trunc(ore / 100)}.${String(ore % 100).padStart(2, "0")} SEK`;
}
export function bookingRangeError(range: DateRange, a: Availability): string | null {
  if (!calendarDateSchema.safeParse(range.startDate).success || !calendarDateSchema.safeParse(range.endDate).success) return "Choose valid dates.";
  const maxDate = a.maxDate < addDays(a.today, 365) ? a.maxDate : addDays(a.today, 365);
  return validateRange(range, { ...a, maxDate }) ??
    (a.availableFrom && range.startDate < a.availableFrom || a.availableUntil && range.endDate > a.availableUntil ? "Those dates are outside the listing’s availability." : null);
}
export function quoteBooking(draft: RequestDraft, availability: Availability, walletOre: number, original?: Booking): BookingQuote {
  const error = bookingRangeError(draft, availability);
  if (error) throw new Error(error);
  const daily = availability.dailyPriceSek;
  if (!Number.isSafeInteger(daily) || !daily || daily <= 0) throw new Error("The current price is unavailable. Refresh before reviewing.");
  if (!Number.isSafeInteger(walletOre) || walletOre < 0) throw new Error("The wallet balance is unavailable. Refresh before reviewing.");
  const days = inclusiveDays(draft.startDate, draft.endDate);
  const totalOre = daily * days * 100;
  const projectedWalletOre = original ? projectedReplacementWallet(walletOre, original) : walletOre;
  if (!Number.isSafeInteger(totalOre) || !Number.isSafeInteger(projectedWalletOre) || projectedWalletOre < 0) throw new Error("The quote could not be verified.");
  if (totalOre > availability.checkoutMaxTotalSek * 100) throw new Error("This total exceeds the supported numeric storage range. No payment was started.");
  const walletAppliedOre = draft.useBalance ? Math.min(projectedWalletOre, totalOre) : 0;
  const swishAmountOre = totalOre - walletAppliedOre;
  if (swishAmountOre > 0 && !availability.checkoutAvailable) throw new Error("The Swish test simulator is unavailable.");
  return { availability, walletOre, projectedWalletOre, totalOre, walletAppliedOre, swishAmountOre, days, ...(original ? { original } : {}) };
}
export async function loadBookingQuote(transport: BookingTransport, scope: BookingScope, signal: AbortSignal) {
  const [rawAvailability, rawWallet] = await Promise.all([
    transport(`/listings/${scope.listingId}/availability`, { signal, expectedUserId: scope.userId }),
    transport("/wallet", { signal, expectedUserId: scope.userId }),
  ]);
  const availability = availabilitySchema.parse(rawAvailability);
  if (availability.listingId !== scope.listingId || !availability.dailyPriceSek) throw new Error("The current listing price is unavailable.");
  return { availability, walletOre: walletResponseSchema.parse(rawWallet).balanceOre };
}
export function funded(booking: Booking | null): boolean {
  return Boolean(booking && booking.paymentStatus === "paid" && ["pending_approval", "confirmed"].includes(booking.status));
}
export function terminal(booking: Booking | null): boolean {
  return Boolean(booking && (funded(booking) || ["declined", "expired", "cancelled", "payment_failed"].includes(booking.status)) && !["unknown", "pending"].includes(booking.paymentStatus));
}
export function bookingLabel(booking: Booking): string {
  if (booking.paymentStatus === "unknown") return "Payment outcome unknown";
  if (booking.status === "pending_payment") return "Waiting for payment confirmation.";
  if (booking.status === "pending_approval") return funded(booking) ? "Paid · awaiting owner approval" : "Funding not verified";
  if (booking.status === "confirmed") return funded(booking) ? "Booking confirmed" : "Legacy reservation · not paid";
  return ({ declined: "Request declined", expired: "Request expired", cancelled: "Request cancelled", payment_failed: "Test payment failed" })[booking.status];
}
function draftValid(d: RequestDraft): boolean {
  return Boolean(d && calendarDateSchema.safeParse(d.startDate).success && calendarDateSchema.safeParse(d.endDate).success && typeof d.note === "string" && d.note.length <= 1000 && typeof d.useBalance === "boolean" && ["original", "wallet"].includes(d.refundPreference) && (d.paymentScenario === undefined || ["success", "error"].includes(d.paymentScenario)) && (d.method === undefined || d.method === null || ["swish", "wallet"].includes(d.method)));
}
export function parseSavedBooking(text: string, scope: BookingScope): SavedBooking {
  const s = JSON.parse(text) as SavedBooking;
  if (!s || s.version !== 1 || s.scope?.userId !== scope.userId || s.scope?.listingId !== scope.listingId || s.scope?.parentId !== scope.parentId || !draftValid(s.source) || !["draft", "frozen", "rejected", "settled"].includes(s.phase)) throw new Error("Saved checkout cannot be verified. Nothing has been submitted; do not start another payment until its outcome is checked.");
  if (s.bookingId !== null && (typeof s.bookingId !== "string" || !uuid.test(s.bookingId))) throw new Error("Invalid saved request link.");
  if (s.payloadJson !== null) {
    if (typeof s.payloadJson !== "string") throw new Error("Invalid saved payload.");
    const raw = JSON.parse(s.payloadJson);
    const payload = scope.parentId ? bookingReplacementSchema.parse(raw).request : bookingCreateSchema.parse(raw);
    if (payload.listingId !== scope.listingId || !Number.isSafeInteger(s.quotedTotalOre) || s.quotedTotalOre! <= 0) throw new Error("Saved checkout scope does not match.");
    // Validation only: never stringify schema output or apply defaults to a retry.
  } else if (s.phase !== "draft" || s.bookingId !== null) throw new Error("Saved request is missing its immutable payload.");
  return s;
}
function definitiveRejection(error: unknown): boolean {
  const e = error as { status?: number; code?: string };
  // A removed listing may return 404 on replay before finding an older committed
  // create. Missing access/resource is not proof that the saved payment never ran.
  return Boolean(e && e.status && e.status >= 400 && e.status < 500 && ![401, 403, 404, 408, 429].includes(e.status) && !["account_changed", "idempotency_conflict", "invalid_response", "invalid-response"].includes(e.code ?? ""));
}
const queues = new Map<string, Promise<void>>();
function serial<T>(key: string, action: () => Promise<T>): Promise<T> {
  const pending = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(action);
  const tail = pending.then(() => {}, () => {});
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return pending;
}

/** One write at a time; persist the source AND exact request before network dispatch.
 * Mount/restart only reads. Unknown outcomes never trigger an automatic POST. */
export class NativeBookingSession {
  private state: BookingState = { loaded: false, busy: false, saved: null, booking: null, error: null, challenge: null, challengeBusy: false, challengeError: null };
  private minting = false; private challengeGen = 0;
  private listeners = new Set<() => void>();
  private life = new AbortController();
  private lock = false;
  private key: string;
  constructor(readonly scope: BookingScope, private storage: BookingStorage, private transport: BookingTransport, private newId: () => string, private current: () => boolean = () => true) { this.key = bookingStorageKey(scope); }
  snapshot = () => this.state;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private active() { return !this.life.signal.aborted && this.current(); }
  private emit(patch: Partial<BookingState>) { if (this.active()) { this.state = { ...this.state, ...patch }; this.listeners.forEach(fn => fn()); } }
  private persist(saved: SavedBooking) { const text = JSON.stringify(saved); return serial(this.key, () => this.storage.set(this.key, text)); }
  dispose() { this.life.abort(); this.listeners.clear(); }
  async restore() {
    try {
      const raw = await serial(this.key, () => this.storage.get(this.key));
      if (!this.active()) return;
      const saved = raw === null ? null : parseSavedBooking(raw, this.scope);
      this.emit({ loaded: true, saved, error: null });
      if (saved?.bookingId) await this.check();
    } catch (e) { this.emit({ error: e instanceof Error ? e.message : "Recovery storage is unavailable. No payment can be submitted." }); }
  }
  async saveDraft(source: RequestDraft) {
    if (!this.active() || !this.state.loaded || this.lock || this.state.saved?.phase === "frozen" || this.state.saved?.phase === "settled") return;
    if (!draftValid(source)) throw new Error("Check the draft dates and note.");
    const saved: SavedBooking = { version: 1, scope: this.scope, source: { ...source }, payloadJson: null, quotedTotalOre: null, bookingId: null, phase: "draft" };
    this.emit({ saved });
    try { await this.persist(saved); this.emit({ error: null }); }
    catch { this.emit({ error: "Could not save the draft. Submission requires working device storage." }); throw new Error("Could not save the draft."); }
  }
  /** Called only by an explicit reviewed submit button, never an effect or poll. */
  async submit(source?: RequestDraft, quote?: BookingQuote): Promise<void> {
    if (!this.active() || this.lock || !this.state.loaded) return;
    this.lock = true; this.emit({ busy: true, error: null });
    let saved = this.state.saved;
    let dispatched = false;
    let awaitingPost = false;
    try {
      if (saved?.bookingId) { await this.readBooking(saved); return; }
      if (saved?.phase === "rejected") throw new Error("Review a fresh quote before starting a new attempt.");
      if (saved?.phase !== "frozen") {
        if (!source || !quote || !draftValid(source)) throw new Error("Review the current quote before submitting.");
        if (source.method !== "swish" && source.method !== "wallet") throw new Error("Choose Swish or wallet before paying.");
        if (source.method === "wallet" && quote.swishAmountOre !== 0) throw new Error("The wallet does not cover the whole total. Choose Swish.");
        if (source.method === "swish" && quote.walletAppliedOre !== 0) throw new Error("Review the changed quote.");
        if (this.scope.parentId && (!quote.original || quote.original.id !== this.scope.parentId || !canReplaceRequest(quote.original, this.scope.userId))) throw new Error("The original request is no longer editable. Refresh its status.");
        const checked = quoteBooking(source, quote.availability, quote.walletOre, quote.original);
        if (checked.totalOre !== quote.totalOre || checked.walletAppliedOre !== quote.walletAppliedOre || checked.swishAmountOre !== quote.swishAmountOre) throw new Error("Review the changed quote.");
        const request: BookingCreate = { listingId: this.scope.listingId, requestId: this.newId(), startDate: source.startDate, endDate: source.endDate, note: source.note.trim(), useBalance: source.useBalance, expectedWalletAppliedOre: quote.walletAppliedOre, expectedTotalOre: quote.totalOre,
          // New checkouts: Swish is deferred behind the phone-page QR gate; its outcome is chosen there, never here.
          ...(quote.swishAmountOre > 0 ? { refundPreference: source.refundPreference, paymentFlow: "qr" as const } : {}) };
        const payload: BookingCreate | BookingReplacement = this.scope.parentId ? { request, expectedTotalOre: quote.totalOre } : request;
        (this.scope.parentId ? bookingReplacementSchema : bookingCreateSchema).parse(payload);
        saved = { version: 1, scope: this.scope, source: { ...source }, payloadJson: JSON.stringify(payload), quotedTotalOre: quote.totalOre, bookingId: null, phase: "frozen" };
        this.emit({ saved });
      }
      if (!saved?.payloadJson) throw new Error("The saved retry payload is missing.");
      // Re-save even on retry; a previous storage failure must never be bypassed.
      await this.persist(saved);
      if (!this.active()) return;
      dispatched = true; awaitingPost = true;
      const path = this.scope.parentId ? `/bookings/${this.scope.parentId}/replace` : "/bookings";
      const raw = await this.transport(path, { method: "POST", body: JSON.parse(saved.payloadJson), expectedUserId: this.scope.userId, signal: this.life.signal });
      awaitingPost = false;
      // An abort-ignoring transport may reply after this screen is disposed. It must
      // not overwrite a newer recovered/closed/restarted intent under the same key.
      if (!this.active()) return;
      const item = this.verify(raw, saved, false); // Preserve the verified identity/link even if funding needs reconciliation.
      saved = { ...saved, bookingId: item.id };
      await this.persist(saved);
      if (!this.active()) return;
      this.emit({ saved });
      // POST is not a receipt. GET reconciles against the authoritative provider-backed booking.
      await this.readBooking(saved);
      if (this.active() && needsChallenge(this.state.booking)) { this.lock = false; this.emit({ busy: false }); await this.mintChallenge(); }
    } catch (e) {
      if (!this.active()) return;
      if (awaitingPost && saved && definitiveRejection(e)) {
        saved = { ...saved, phase: "rejected" };
        try { await this.persist(saved); this.emit({ saved }); } catch { /* Keep the frozen payload if rejection cannot be saved. */ }
        this.emit({ error: `${e instanceof Error ? e.message : "Request rejected."} Your draft is kept. Review a fresh quote; nothing is retried automatically.` });
      } else this.emit({ error: dispatched ? "Outcome not verified. The exact request is saved. Check or retry only this request; no new payment will be created." : e instanceof Error ? e.message : "Could not save checkout. No request was sent." });
    } finally { this.lock = false; this.emit({ busy: false }); }
  }
  private verify(raw: unknown, saved: SavedBooking, financial = true): Booking {
    const b = bookingSchema.parse(raw);
    const parsed = JSON.parse(saved.payloadJson!);
    const request: BookingCreate = this.scope.parentId ? parsed.request : parsed;
    if (b.renter.id !== this.scope.userId || b.listingId !== this.scope.listingId || b.startDate !== request.startDate || b.endDate !== request.endDate || (b.replacesBookingId ?? null) !== this.scope.parentId || (saved.bookingId && saved.bookingId !== b.id)) throw new Error("The booking response could not be verified.");
    const wallet = request.expectedWalletAppliedOre ?? 0;
    // A QR request must come back QR-gated; a direct legacy request must never be reported as QR (absent = direct).
    if (financial && (request.paymentFlow === "qr") !== (b.paymentFlow === "qr")) throw new Error("The payment flow does not match the saved request. Its outcome remains unresolved; check this exact request.");
    if (financial && (b.totalOre !== saved.quotedTotalOre || b.walletAppliedOre !== wallet || b.swishAmountOre !== saved.quotedTotalOre! - wallet || b.totalPriceSek * 100 !== b.totalOre)) throw new Error("The funding amounts do not match the saved quote. Its outcome remains unresolved; check this exact request, never create a new payment.");
    return b;
  }
  private async readBooking(saved: SavedBooking) {
    if (!saved.bookingId || !this.active()) return;
    const b = this.verify(await this.transport(`/bookings/${saved.bookingId}`, { expectedUserId: this.scope.userId, signal: this.life.signal }), saved);
    if (!this.active()) return;
    const next = { ...saved, phase: terminal(b) ? "settled" as const : "frozen" as const };
    await this.persist(next);
    // The challenge is a display convenience only; the booking GET stays authoritative.
    this.emit({ saved: next, booking: b, error: null, ...(needsChallenge(b) ? {} : { challenge: null, challengeError: null }) });
  }
  /** A token is bound to the minting login session: drop it whenever the session changes, even for the same account. */
  clearChallenge() { this.challengeGen++; if (this.state.challenge || this.state.challengeError) this.emit({ challenge: null, challengeError: null }); }
  /** Explicit user action (Pay / Get payment link). Mints a short-lived phone-page capability for the
   * existing gated booking; held in memory only, never persisted or logged. Not a payment. */
  async mintChallenge() {
    const b = this.state.booking;
    if (!this.active() || this.minting || this.lock || !b || !needsChallenge(b) || b.id !== this.state.saved?.bookingId) return;
    this.minting = true; const gen = ++this.challengeGen; this.emit({ challengeBusy: true, challengeError: null });
    try {
      const raw = await this.transport(`/bookings/${b.id}/payment-challenge`, { method: "POST", body: {}, expectedUserId: this.scope.userId, signal: this.life.signal });
      if (!this.active() || gen !== this.challengeGen) return;
      const c = bookingPaymentChallengeMintSchema.parse(raw);
      if (c.amountOre !== b.swishAmountOre) throw new Error("mismatch");
      this.emit({ challenge: { token: c.token, url: paymentUrl(c.token), amountOre: c.amountOre, expiresAt: c.expiresAt, status: c.status }, challengeError: null });
    } catch {
      if (!this.active() || gen !== this.challengeGen) return;
      this.emit({ challenge: null, challengeError: "Could not create a payment link. Nothing was paid here; the status below is read from the server." });
    } finally { this.minting = false; this.emit({ challengeBusy: false }); }
    // A refusal (e.g. the outcome was already chosen on the phone page) is settled by the authoritative GET.
    if (this.active() && !this.state.challenge) await this.check();
  }
  async check() {
    if (!this.active() || this.lock || !this.state.saved?.bookingId) return;
    this.lock = true; this.emit({ busy: true });
    try { await this.readBooking(this.state.saved); }
    catch { this.emit({ error: "Could not verify payment status. The saved request is unchanged; check again safely." }); }
    finally { this.lock = false; this.emit({ busy: false }); }
  }
  async clearDraft() {
    if (!this.active() || this.lock || !this.state.loaded || this.state.saved?.phase === "frozen" || this.state.saved?.phase === "settled") return false;
    this.lock = true;
    try { await serial(this.key, () => this.storage.remove(this.key)); this.emit({ saved: null, error: null }); return true; }
    catch { this.emit({ error: "Could not clear the saved draft." }); return false; }
    finally { this.lock = false; }
  }
  async closeSettled() {
    if (!this.active() || this.lock || !terminal(this.state.booking) || this.state.saved?.phase !== "settled") return false;
    // A replacement's original→child link is permanent; closing its receipt never erases it.
    if (this.scope.parentId) return true;
    this.lock = true;
    try { await serial(this.key, () => this.storage.remove(this.key)); this.emit({ saved: null, booking: null, error: null }); return true; }
    catch { this.emit({ error: "Could not close the saved receipt. Try again; no payment will repeat." }); return false; }
    finally { this.lock = false; }
  }
}
