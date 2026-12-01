"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { availabilitySchema, bookingSchema, bookingsResponseSchema, type Availability, type Booking } from "@demo/contracts";
import { useSession } from "./session-provider";
import { MarketApiError, loginHref, marketRequest } from "../lib/market-client";
import { classifyBookingFailure, bookingStatusLabel, parseSavedCheckout, formatSek, refundPreferenceFor, checkoutOutcome, isDeadBooking, canStartAnotherRequest, ownPendingRequests, type CheckoutRequest, type PaymentScenario, type SavedCheckout } from "./listing-booking-flow";
import { bookingTab } from "../lib/account-overview";
import { Price } from "./currency-price";
import {
  MAX_BOOKING_DAYS, addMonths, formatDate, formatMonth, inclusiveDays, isBlocked, isSelectable,
  monthGrid, monthKey, nextSelection, resolveRange, validateRange, type Selection,
} from "./listing-dates";
import { checkoutIdentity } from "../lib/checkout-identity";
import { CheckoutMethod } from "./checkout-method";
import { useCheckoutPhoneRequired } from "./use-checkout-phone";
import { PaymentQr, setPaymentQrUser } from "./payment-qr";
import { walletContribution, validDemoMobile } from "../lib/qr-checkout";
import { CheckoutBody, CheckoutDialog } from "./checkout-dialog";
import { checkoutCanClose, checkoutCanCancel } from "./checkout-close-guard";
import { checkoutCancelRequest } from "./checkout-cancel-request";
import { InfoTip } from "./info-tip";
import { canRetryFailedPayment, freshFailedPaymentRequest } from "./checkout-failed-retry";
import { AvailabilitySkeleton } from "./availability-skeleton";
import { CHECKOUT_RESUME_PARAM, checkoutLoginReturn, clearCheckoutLoginReturn, rememberCheckoutLogin, takeCheckoutLogin } from "./checkout-login-resume";
import styles from "./listing-booking.module.css";

const WEEKDAYS = [["Mon", "Monday"], ["Tue", "Tuesday"], ["Wed", "Wednesday"], ["Thu", "Thursday"], ["Fri", "Friday"], ["Sat", "Saturday"], ["Sun", "Sunday"]] as const;

type ListingSummary = { id: string; title: string; dailyPriceSek: number; category?: string; city?: string };

type AvailabilityState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: Availability };

type Notice = { kind: "error" | "info"; text: string } | null;

// null means no definitive answer: a network failure (status 0), an unreadable
// response, or not an API error at all. The booking may then already exist.
function statusOf(error: unknown): number | null {
  if (!(error instanceof MarketApiError) || error.code === "invalid_response" || error.status <= 0) return null;
  return error.status;
}

function useAvailability(listingId: string, scope: string) {
  const [snapshot, setSnapshot] = useState<{ scope: string; state: AvailabilityState }>({ scope, state: { status: "loading" } });
  const state: AvailabilityState = snapshot.scope === scope ? snapshot.state : { status: "loading" };
  const setState = (state: AvailabilityState) => setSnapshot({ scope, state });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    // Fresh per visit (no-store), and aborted on unmount or refresh so a slow
    // earlier response can never overwrite a newer one.
    const controller = new AbortController();
    setSnapshot(current => current.scope === scope && current.state.status === "ready" ? current : { scope, state: { status: "loading" } });
    marketRequest<Availability>(`/listings/${encodeURIComponent(listingId)}/availability`, { cache: "no-store", signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setState({ status: "ready", data }); })
      .catch(() => { if (!controller.signal.aborted) setState({ status: "error" }); });
    return () => controller.abort();
  }, [listingId, scope, version]);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  return [state, refresh] as const;
}

export function ListingPanel({ listing }: { listing: ListingSummary }) {
  const { user, loading: sessionLoading, error: sessionError } = useSession();
  const [availability, refresh] = useAvailability(listing.id, `${listing.id}:${sessionLoading ? "checking" : user?.id ?? "public"}`);
  useEffect(() => { setPaymentQrUser(sessionLoading ? null : user?.id ?? null); }, [sessionLoading, user?.id]);
  const data = availability.status === "ready" ? availability.data : null;
  const owner = data?.owner ?? null;
  const isOwner = Boolean(user && owner && user.id === owner.id);

  return availability.status === "ready" ? <BookingForm key={`${listing.id}:${sessionLoading ? "checking" : user?.id ?? "public"}`} listing={listing} availability={availability.data} refresh={refresh} userId={user?.id ?? null} sessionLoading={sessionLoading} sessionError={sessionError} isOwner={isOwner} /> : <>
    <aside className={`${styles.panel} ${styles.desktopBooking}`} aria-label="Booking"><section className={`${styles.box} ${styles.bookingCard}`}>
      <div className={styles.priceRow}><h2 className={styles.heading}>Request to rent</h2><p className={styles.price}><strong><Price amountSek={listing.dailyPriceSek} /></strong> / day</p></div>
      {availability.status === "loading" ? <AvailabilitySkeleton /> : <div className={styles.notice} role="alert"><p>Availability didn’t load.</p><button type="button" className={styles.secondary} onClick={refresh}>Try again</button></div>}
    </section></aside>
    <div className={`hd-mbar hd-mbar--sticky ${styles.mobileBar}`}><div className="hd-mbar__price"><strong><Price amountSek={listing.dailyPriceSek} suffix=" / day" /></strong><span>{availability.status === "loading" ? "Loading availability…" : "Availability didn’t load"}</span></div><button type="button" className="hd-btn hd-btn--outline" disabled={availability.status === "loading"} onClick={refresh}>{availability.status === "loading" ? "Choose dates" : "Try again"}</button></div>
  </>;
}

/** Compact owner card for the description panel. Owner comes from the listing (no extra request). */
export function ListingOwner({ listing, owner }: { listing: ListingSummary; owner?: { id: string; name: string } | null }) {
  const { user } = useSession();
  const isOwner = Boolean(user && owner && user.id === owner.id);
  return (
    <section className={`${styles.box} ${styles.ownerCard}`} aria-label="Listing owner">
      <div className={styles.owner}>
        <span className={styles.avatar} aria-hidden="true">{owner?.name.trim().charAt(0).toUpperCase() ?? "?"}</span>
        <div><p className={styles.ownerName}>{owner?.name ?? "Owner"}</p></div>
      </div>
      {isOwner ? <p className={styles.muted}>Your listing · manage rental requests in <Link href="/account">your account</Link>.</p> : null}
    </section>
  );
}

type BookingFormProps = {
  listing: ListingSummary; availability: Availability; refresh: () => void;
  userId: string | null; sessionLoading: boolean; sessionError: string | null; isOwner: boolean;
};

function BookingForm({ listing, availability, refresh, userId, sessionLoading, sessionError, isOwner }: BookingFormProps) {
  const pathname = usePathname() ?? `/listings/${listing.id}`;
  // This form is remounted while checking/switching accounts: no stale private
  // state can render for even one frame under another identity.
  const [ownRequests, setOwnRequests] = useState<Booking[]>([]);
  const [requestsVersion, setRequestsVersion] = useState(0);
  const [requestsError, setRequestsError] = useState(false);
  const [requestsLoaded, setRequestsLoaded] = useState(false);
  const refreshRequests = useCallback(() => setRequestsVersion((value) => value + 1), []);
  useEffect(() => {
    if (!userId || sessionLoading || isOwner) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const { items } = bookingsResponseSchema.parse(await marketRequest("/bookings", { signal: controller.signal }));
        if (!controller.signal.aborted) {
          setOwnRequests(items.filter((item) => item.renter.id === userId && item.listingId === listing.id));
          setRequestsError(false); setRequestsLoaded(true);
          refresh();
        }
      } catch { if (!controller.signal.aborted) setRequestsError(true); }
      finally { if (!controller.signal.aborted) timer = setTimeout(load, 8000); }
    };
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [userId, sessionLoading, isOwner, listing.id, requestsVersion, refresh]);
  const firstMonth = monthKey(availability.today); const lastMonth = monthKey(availability.maxDate);
  const [month, setMonth] = useState(firstMonth);
  const [selection, setSelection] = useState<Selection>({ startDate: null, endDate: null });
  const [paymentVersion, setPaymentVersion] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [booking, setBooking] = useState<Booking | null>(null);
  const latestBooking = useRef(booking); latestBooking.current = booking;
  const [needsLogin, setNeedsLogin] = useState(false);
  const [loginToken] = useState(() => crypto.randomUUID());
  const [wrongUser, setWrongUser] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [useBalance, setUseBalance] = useState(false);
  const [bankidTest, setBankidTest] = useState(false);
  const identityUnavailable = bankidTest && (useBalance || availability.bankidTestAvailable !== true);
  const [method, setMethod] = useState<"swish" | "wallet" | null>(null);
  const [mobile, setMobile] = useState("");
  const phoneRequired = useCheckoutPhoneRequired();
  const submitLock = useRef(false);
  const [scenario, setScenario] = useState<PaymentScenario>("success");
  const [keepRefund, setKeepRefund] = useState(false);
  const [note, setNote] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelNotice, setCancelNotice] = useState<string | null>(null);
  const cancelLock = useRef(false);
  const bookingRevision = useRef(0);
  const [step, setStep] = useState(1);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const calendarRef = useRef<HTMLTableElement>(null);
  const restoreFocusRef = useRef(false);
  useEffect(() => {
    if (dialogOpen || !restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    // Reset may replace the receipt CTA with a new mobile trigger or a blank
    // desktop calendar. Wait for that commit (and the dialog to close) first.
    const target = [mobileTriggerRef.current, triggerRef.current, calendarRef.current]
      .find((element) => element?.getClientRects().length);
    target?.focus({ preventScroll: true });
  }, [dialogOpen]);
  const [balanceOre, setBalanceOre] = useState<number | null>(null);
  const requestRef = useRef<CheckoutRequest | null>(null);
  const currentUser = useRef(userId); currentUser.current = userId;
  useEffect(() => { currentUser.current = userId; return () => { currentUser.current = null; }; }, [userId]);
  const storageKey = `demo-checkout:${listing.id}:${userId ?? "public"}`;
  const store = useCallback((value: SavedCheckout | null) => {
    try { if (value) sessionStorage.setItem(storageKey, JSON.stringify(value)); else sessionStorage.removeItem(storageKey); } catch { /* Account remains the server-backed recovery path. */ }
  }, [storageKey]);
  const refreshWallet = useCallback(async () => {
    if (!userId) { setBalanceOre(null); return; }
    try {
      const wallet = await marketRequest<{ balanceOre: number }>("/wallet");
      if (currentUser.current === userId) setBalanceOre(wallet.balanceOre);
    } catch { if (currentUser.current === userId) setBalanceOre(null); }
  }, [userId]);
  useEffect(() => { void refreshWallet(); }, [refreshWallet]);

  // Preserve the exact request/quote across a lost response, refresh or login return.
  useEffect(() => {
    if (sessionLoading) return;
    setPaymentQrUser(userId);
    const controller = new AbortController();
    let saved: SavedCheckout | null = null;
    let resumeDates: Selection | null = null;
    try {
      saved = parseSavedCheckout(sessionStorage.getItem(storageKey), listing.id);
      // Migrate only the original renter's legacy payload. Never display or
      // overwrite another account's recovery record.
      if (!saved) {
        const legacyKey = `demo-checkout:${listing.id}`;
        const legacy = parseSavedCheckout(sessionStorage.getItem(legacyKey), listing.id);
        if (legacy && (legacy.userId === userId || (!legacy.request && legacy.userId === null))) {
          saved = legacy; store(legacy); sessionStorage.removeItem(legacyKey);
        }
      }
      // Only a deliberate login return can transfer public dates. Never copy a
      // guest payload or overwrite a frozen original-user recovery record.
      if (userId && !sessionError) {
        const token = new URL(window.location.href).searchParams.get(CHECKOUT_RESUME_PARAM);
        const dates = takeCheckoutLogin(sessionStorage, listing.id, token);
        if (token) window.history.replaceState(window.history.state, "", clearCheckoutLoginReturn(window.location.href));
        if (dates && !isOwner && !saved?.request) {
          resumeDates = dates;
          saved = { selection: dates, userId: null, request: null, bookingId: null };
          store(saved);
          const guestKey = `demo-checkout:${listing.id}:public`;
          const guest = parseSavedCheckout(sessionStorage.getItem(guestKey), listing.id);
          if (guest && !guest.request) sessionStorage.removeItem(guestKey);
        }
      }
    } catch { /* Storage can be disabled. */ }
    setSubmitting(false); submitLock.current = false; setMobile(""); setMethod(null); setUseBalance(false); setBankidTest(false); setBooking(null); setNeedsLogin(false); setWrongUser(false); requestRef.current = null; setUnknown(false);
    if (saved) {
      setSelection(saved.selection);
      if (saved.selection.startDate) setMonth(monthKey(saved.selection.startDate));
      if (saved.request) {
        requestRef.current = saved.request; setUseBalance(saved.request.useBalance); setBankidTest(saved.request.paymentIdentity === "bankid-test"); setUnknown(true); setScenario(saved.request.paymentScenario ?? "success"); setKeepRefund(saved.request.refundPreference === "wallet"); setNote(saved.request.note ?? "");
        if (saved.userId !== userId) {
          setWrongUser(true); setNeedsLogin(true);
          setNotice({ kind: "info", text: "Sign in to the original renter account to recover this payment request. A different account must not retry it." });
        } else if (saved.bookingId) {
          marketRequest(`/bookings/${saved.bookingId}`, { signal: controller.signal }).then((data) => {
            if (controller.signal.aborted) return;
              const restored = bookingSchema.parse(data);
              if (restored.renter.id !== userId || restored.listingId !== listing.id) throw new Error("Request does not belong to this renter/listing.");
              // A dead (failed/declined/cancelled/expired) attempt is not surfaced again: show the booking option.
              if (isDeadBooking(restored)) { requestRef.current = null; store({ selection: saved.selection, userId: null, request: null, bookingId: null }); setUnknown(false); setWrongUser(false); setNeedsLogin(false); setNotice(null); return; }
              if (checkoutOutcome(restored, false) === "sent") {
                // A verified funded checkout belongs in the compact request list,
                // not a removed receipt CTA that would keep new dates locked.
                setOwnRequests((items) => [restored, ...items.filter((item) => item.id !== restored.id)]);
                requestRef.current = null; store(null); setUnknown(false);
                setSelection({ startDate: null, endDate: null }); setNote(""); setMobile(""); setMethod(null); setUseBalance(false); setNotice(null);
                return;
              }
              setBooking(restored); setUnknown(false);
          }).catch(() => { if (!controller.signal.aborted) setNotice({ kind: "error", text: "Couldn’t refresh the saved request. Retry uses its original payment details." }); });
        }
      }
    }
    if (resumeDates) {
      const resumedRange = resolveRange(resumeDates);
      const problem = resumedRange ? validateRange(resumedRange, availability) : "Choose dates to continue.";
      setStep(problem ? 1 : 2); setDialogOpen(true);
      setNotice({ kind: "info", text: problem ? "Your dates need a fresh review. Choose available dates before continuing." : "Your dates are saved. Review your payment choice; nothing has been submitted." });
    }
    setHydrated(true);
    return () => controller.abort();
  }, [listing.id, storageKey, userId, sessionLoading]);

  useEffect(() => {
    if (!booking || !userId || !["pending_payment", "pending_approval"].includes(booking.status)) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const revision = bookingRevision.current;
      try {
        const result = bookingSchema.parse(await marketRequest(`/bookings/${booking.id}`, { signal: controller.signal }));
        if (!controller.signal.aborted && revision === bookingRevision.current && result.id === booking.id && currentUser.current === userId && result.renter.id === userId && result.listingId === listing.id) { setBooking(result); setNotice(null); refreshRequests(); refresh(); void refreshWallet(); }
      } catch (error) {
        if (!controller.signal.aborted) {
          setNotice({ kind: "info", text: "Status check interrupted. Your request is saved; the server keeps checking. No new payment is created." });
          if (statusOf(error) === 401) setNeedsLogin(true);
        }
      } finally { if (!controller.signal.aborted) timer = setTimeout(poll, 8000); }
    };
    timer = setTimeout(poll, paymentVersion > 0 ? 0 : 8000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [booking?.id, booking?.status, userId, refreshWallet, paymentVersion]);

  const range = resolveRange(selection);
  // The public response also includes the owner's closed availability window.
  // Those days stay disabled, but must not be described as confirmed bookings.
  const publicBookedRanges = availability.blocked.filter((item) => (!availability.availableFrom || item.endDate >= availability.availableFrom) && (!availability.availableUntil || item.startDate <= availability.availableUntil));
  const pendingRequests = ownPendingRequests(ownRequests, userId ?? "", listing.id);
  const pendingRanges = pendingRequests.map(({ startDate, endDate }) => ({ startDate, endDate }));
  const rangeError = range && !unknown && !booking ? validateRange(range, availability)
    ?? (pendingRanges.some((item) => item.startDate <= range.endDate && item.endDate >= range.startDate) ? "Choose dates outside your pending requests, or view their status above." : null) : null;
  const days = range ? inclusiveDays(range.startDate, range.endDate) : 0;
  const totalSek = Math.max(0, listing.dailyPriceSek * days);
  const walletApplied = walletContribution(totalSek * 100, balanceOre ?? 0, useBalance);
  const quote = { totalOre: totalSek * 100, walletAppliedOre: walletApplied, swishAmountOre: totalSek * 100 - walletApplied };
  const overLimit = totalSek > availability.checkoutMaxTotalSek;
  const checkoutUnavailable = quote.swishAmountOre > 0 && !availability.checkoutAvailable;
  const swishDown = Boolean(range) && !availability.checkoutAvailable;
  const walletCanCover = balanceOre !== null && balanceOre >= totalSek * 100;
  const paymentReady = Boolean(method && (method !== "wallet" || (balanceOre ?? 0) > 0) && (quote.swishAmountOre === 0 || !phoneRequired || validDemoMobile(mobile)));
  const unresolvedElsewhere = !booking && !requestRef.current && pendingRequests.some((item) => checkoutOutcome(item, false) === "pending");
  const checkingRequests = Boolean(userId && !isOwner && !requestsLoaded && !requestRef.current && !booking);
  const locked = submitting || unknown || Boolean(booking) || unresolvedElsewhere || checkingRequests;
  const rememberDates = () => {
    if (!requestRef.current) {
      store({ selection, userId: null, request: null, bookingId: null });
      try { rememberCheckoutLogin(sessionStorage, listing.id, selection, loginToken); } catch { /* Dates remain available in this tab when storage permits. */ }
    }
  };
  const loginTarget = loginHref(requestRef.current ? pathname : checkoutLoginReturn(pathname, loginToken));
  const loginRequired = !userId || needsLogin || wrongUser || Boolean(sessionError);
  const authBlocked = loginRequired || sessionLoading || !hydrated;
  const pick = (date: string) => {
    if (locked) return;
    setNotice(null); setBooking(null); store(null);
    setSelection((current) => nextSelection(current, date));
  };
  const submit = async () => {
    if (submitLock.current || authBlocked || !userId || wrongUser || !range || rangeError || isOwner || submitting || (!requestRef.current && !paymentReady) || (!requestRef.current && (checkingRequests || unresolvedElsewhere || overLimit || checkoutUnavailable || (useBalance && balanceOre === null)))) return;
    if (!requestRef.current && identityUnavailable) { setNotice({ kind: "error", text: "BankID TEST is no longer available. Review your verification choice before paying." }); return; }
    const body = requestRef.current ?? { listingId: listing.id, ...range, requestId: crypto.randomUUID(), ...checkoutIdentity(bankidTest, useBalance, availability.bankidTestAvailable === true), useBalance, expectedTotalOre: quote.totalOre, expectedWalletAppliedOre: quote.walletAppliedOre, ...(quote.swishAmountOre > 0 ? { paymentFlow: "qr" as const } : {}), refundPreference: refundPreferenceFor(quote.swishAmountOre, keepRefund), ...(note.trim() ? { note: note.trim() } : {}) };
    if (body.paymentScenario === undefined) delete body.paymentScenario;
    if (body.refundPreference === undefined) delete body.refundPreference;
    await submitRequest(body);
  };
  // Shared submission/recovery path: every uncertain result keeps this exact payload.
  const submitRequest = async (body: CheckoutRequest) => {
    if (!userId || currentUser.current !== userId) return;
    requestRef.current = body;
    store({ selection, userId, request: body, bookingId: null });
    submitLock.current = true; setSubmitting(true); setNotice(null); setNeedsLogin(false);
    try {
      const result = bookingSchema.parse(await marketRequest("/bookings", { method: "POST", headers: { "X-Demo-Expected-User": userId }, body: JSON.stringify(body) }));
      if (result.renter.id !== userId || result.listingId !== listing.id) throw new Error("Request does not belong to this renter/listing.");
      if (currentUser.current !== userId) return;
      store({ selection, userId, request: body, bookingId: result.id });
      setUnknown(false); setBooking(result); refreshRequests(); refresh(); void refreshWallet();
    } catch (error) {
      if (currentUser.current !== userId) return;
      const accountRequired = error instanceof MarketApiError && ([401, 403].includes(error.status) || error.code === "account_changed");
      const failure = accountRequired ? "login" : classifyBookingFailure(statusOf(error));
      if (failure === "unknown" || failure === "login" || (error instanceof MarketApiError && error.code === "idempotency_conflict")) {
        setUnknown(true); setNeedsLogin(failure === "login");
        setNotice({ kind: "error", text: failure === "login" ? "Sign in again to the same account. Your original request is saved for a safe retry."
          : "The result is uncertain. Retry safely with the same request. Do not start a second payment." });
      } else {
        requestRef.current = null; store(null); setUnknown(false);
        setNotice({ kind: "error", text: error instanceof Error ? error.message : "Request could not be submitted." });
        if (error instanceof MarketApiError && error.code === "wallet_quote_changed") void refreshWallet();
        if (error instanceof MarketApiError && error.code === "dates_unavailable") { setSelection({ startDate: null, endDate: null }); refresh(); }
      }
    } finally { submitLock.current = false; if (currentUser.current === userId) setSubmitting(false); }
  };
  const finishClose = (terminal: Booking | null) => {
    restoreFocusRef.current = true;
    setConfirmClose(false); setCancelNotice(null);
    if (terminal) {
      bookingRevision.current++;
      setOwnRequests(items => [terminal, ...items.filter(item => item.id !== terminal.id)]);
      requestRef.current = null; store(null); setBooking(null); setUnknown(false);
      setSelection({ startDate: null, endDate: null }); setNote(""); setMobile(""); setMethod(null); setUseBalance(false); setBankidTest(false); setNotice(null); setStep(1);
      refreshRequests(); refresh(); void refreshWallet();
    }
    setDialogOpen(false);
  };
  const closeDialog = () => {
    if (!dialogOpen || cancelLock.current) return;
    if (checkoutCanClose(booking, unknown, submitting)) { finishClose(booking); return; }
    if (!requestRef.current && !booking && !submitting && !unknown && (step === 1 || loginRequired || isOwner)) { finishClose(null); return; }
    setCancelNotice(null); setConfirmClose(true);
  };
  // A receipt that arrives while the warning is open wins over cancellation.
  useEffect(() => {
    if (confirmClose && checkoutCanClose(booking, unknown, submitting)) { setConfirmClose(false); setCancelNotice(null); }
  }, [confirmClose, booking, unknown, submitting]);
  const cancelAndClose = async () => {
    if (cancelLock.current) return;
    if (checkoutCanClose(booking, unknown, submitting)) { setConfirmClose(false); return; }
    if (!requestRef.current && !booking && !submitting && !unknown) { finishClose(null); return; }
    if (submitting || unknown || !checkoutCanCancel(booking)) {
      setCancelNotice(submitting ? "Still submitting your saved request. Cancellation is not available until its result is known. Keep waiting; an interrupted request can be retried safely with the same details."
        : unknown ? "The payment result is uncertain, so cancellation is not confirmed. Keep waiting, then retry the same saved request to recover its status. Do not start another payment."
        : "Payment is already processing. Wait for its result."); return;
    }
    if (!booking || !userId || needsLogin || wrongUser) { setCancelNotice("Sign in to the original renter account to check this payment."); return; }
    const id = booking.id;
    cancelLock.current = true; setCancelling(true); setCancelNotice(null);
    // Invalidate older in-flight polls without stopping future polling.
    bookingRevision.current++;
    const reconcile = (value: unknown): Booking | null => {
      if (currentUser.current !== userId) return null;
      const result = bookingSchema.parse(value);
      if (result.id !== id || result.renter.id !== userId || result.listingId !== listing.id) throw new Error("Request does not belong to this renter/listing.");
      if (latestBooking.current?.id === id && checkoutCanClose(latestBooking.current, false, false) && !checkoutCanClose(result, false, false)) return latestBooking.current;
      bookingRevision.current++;
      setBooking(result); setUnknown(false); refreshRequests(); refresh(); void refreshWallet();
      if (requestRef.current) store({ selection, userId, request: requestRef.current, bookingId: id });
      return result;
    };
    try {
      const result = reconcile(await checkoutCancelRequest(`/bookings/${id}/cancel-payment`, { method: "POST", headers: { "X-Demo-Expected-User": userId }, body: JSON.stringify({}) }, 5000));
      if (!result) return;
      if (result.status === "cancelled") finishClose(result);
      else if (checkoutCanClose(result, false, false)) { setConfirmClose(false); setCancelNotice(null); }
      else setCancelNotice("Cancellation is not confirmed. Keep waiting or try again with this saved payment request.");
    } catch (error) {
      if (currentUser.current !== userId) return;
      // A receipt received by normal polling wins over a late network failure.
      if (checkoutCanClose(latestBooking.current, false, false)) { setConfirmClose(false); setCancelNotice(null); return; }
      const detail = error instanceof MarketApiError && error.status > 0 && error.code !== "invalid_response" ? `${error.message} ` : "";
      setCancelNotice(`${detail}Cancellation is not confirmed. Your original payment request is saved. Check its status or try again.`);
      try {
        const result = reconcile(await checkoutCancelRequest(`/bookings/${id}`, { cache: "no-store", headers: { "X-Demo-Expected-User": userId } }, 3000));
        if (!result) return;
        if (result.status === "cancelled") finishClose(result);
        else if (checkoutCanClose(result, false, false)) { setConfirmClose(false); setCancelNotice(null); }
        else if (!checkoutCanCancel(result)) setCancelNotice("Payment is already processing. Wait for its result.");
      } catch { /* Ambiguous cancellation never discards the original request. */ }
      if (error instanceof MarketApiError && [401, 403].includes(error.status)) setNeedsLogin(true);
    } finally {
      cancelLock.current = false;
      if (currentUser.current === userId) setCancelling(false);
    }
  };
  const openFlow = () => { setConfirmClose(false); setCancelNotice(null); setStep(range ? 2 : 1); setDialogOpen(true); };
  // Payment options is review only. It never submits or reuses a phone capability.
  const newAttempt = () => { if (!canRetryFailedPayment(booking, unknown) || submitLock.current) return; bookingRevision.current++; setMobile(""); setMethod(null); setUseBalance(false); setBankidTest(false); requestRef.current = null; store({ selection, userId: null, request: null, bookingId: null }); setBooking(null); setUnknown(false); setNotice(null); setStep(2); refresh(); void refreshWallet(); };
  const retryFailed = async () => {
    if (submitLock.current || !userId || needsLogin || wrongUser || sessionLoading || !hydrated || !booking || !canRetryFailedPayment(booking, unknown)) return;
    const failed = booking, original = requestRef.current;
    const revision = ++bookingRevision.current;
    submitLock.current = true; setSubmitting(true); setNotice(null);
    try {
      const [fresh, available, wallet, requests] = await Promise.all([
        marketRequest(`/bookings/${failed.id}`, { cache: "no-store", headers: { "X-Demo-Expected-User": userId } }).then(value => bookingSchema.parse(value)),
        marketRequest(`/listings/${listing.id}/availability`, { cache: "no-store" }).then(value => availabilitySchema.parse(value)),
        marketRequest<{ balanceOre: number }>("/wallet", { cache: "no-store" }),
        marketRequest("/bookings", { cache: "no-store" }).then(value => bookingsResponseSchema.parse(value)),
      ]);
      if (currentUser.current !== userId || revision !== bookingRevision.current || latestBooking.current?.id !== failed.id || !canRetryFailedPayment(latestBooking.current)) return;
      if (fresh.id !== failed.id || fresh.renter.id !== userId || fresh.listingId !== listing.id) throw new Error("Payment request changed. Return to checkout to review.");
      if (!canRetryFailedPayment(fresh)) { setBooking(fresh); throw new Error("Payment status changed. No new payment was created."); }
      if (ownPendingRequests(requests.items, userId, listing.id).some(item => item.id !== failed.id && item.startDate <= failed.endDate && item.endDate >= failed.startDate)) throw new Error("Another request is still open for these dates. Check its status before paying again.");
      const body = freshFailedPaymentRequest({ booking: fresh, original, availability: available, userId, balanceOre: wallet.balanceOre, requestId: crypto.randomUUID() });
      // No failed booking remains underneath an ambiguous new submission.
      setBooking(null); latestBooking.current = null; setUnknown(false); setConfirmClose(false);
      await submitRequest(body);
    } catch (error) {
      if (currentUser.current !== userId || revision !== bookingRevision.current) return;
      if (error instanceof MarketApiError && ([401, 403].includes(error.status) || error.code === "account_changed")) setNeedsLogin(true);
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Couldn’t check payment details. No new payment was created." });
      refresh(); void refreshWallet();
    } finally { submitLock.current = false; if (currentUser.current === userId) setSubmitting(false); }
  };
  const reset = () => {
    if (!canStartAnotherRequest(booking, unknown) || submitting) return;
    requestRef.current = null; store(null); setBooking(null); setUnknown(false);
    setSelection({ startDate: null, endDate: null }); setNote(""); setMobile(""); setMethod(null); setUseBalance(false); setBankidTest(false); setNotice(null);
    setStep(1); setDialogOpen(false); refreshRequests(); refresh(); void refreshWallet();
  };

  const monthIndexLabel = formatMonth(month);
  const calendar = <>      <div className={styles.calendarHead}>
        <button type="button" className={styles.navButton} onClick={() => setMonth(addMonths(month, -1))} disabled={month <= firstMonth} aria-label="Previous month">‹</button>
        <h3 className={styles.month} aria-live="polite">{monthIndexLabel}</h3>
        <button type="button" className={styles.navButton} onClick={() => setMonth(addMonths(month, 1))} disabled={month >= lastMonth} aria-label="Next month">›</button>
      </div>
      <table ref={calendarRef} tabIndex={-1} className={styles.calendar} aria-label={`Availability for ${monthIndexLabel}. Select start and end dates, up to ${MAX_BOOKING_DAYS} days.`}>
        <thead>
          <tr>{WEEKDAYS.map(([short, long]) => <th key={short} scope="col"><abbr title={long}>{short}</abbr></th>)}</tr>
        </thead>
        <tbody>
          {monthGrid(month).map((week, index) => (
            <tr key={index}>
              {week.map((date, day) => {
                if (!date) return <td key={day} />;
                const booked = isBlocked(date, publicBookedRanges) && (!availability.availableFrom || date >= availability.availableFrom) && (!availability.availableUntil || date <= availability.availableUntil);
                const pending = !booked && isBlocked(date, pendingRanges);
                const selectable = isSelectable(date, availability);
                const isStart = !booking && date === selection.startDate;
                const isEnd = !booking && date === range?.endDate;
                const inRange = Boolean(!booking && range && date > range.startDate && date < range.endDate);
                const state = booked ? "booked" : pending ? "your pending request" : !selectable ? "unavailable" : isStart ? "start date" : isEnd ? "end date" : inRange ? "selected" : "available";
                const classes = [styles.day, booked && styles.booked, pending && styles.pending, (isStart || isEnd) && styles.edge, inRange && styles.inRange, date === availability.today && styles.today].filter(Boolean).join(" ");
                return (
                  <td key={day}>
                    <button
                      type="button"
                      className={classes}
                      disabled={!selectable || pending || locked}
                      aria-pressed={isStart || isEnd || inRange}
                      aria-label={`${formatDate(date)}, ${state}`}
                      onClick={() => pick(date)}
                    >
                      {Number(date.slice(8))}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <ul className={styles.legend} aria-label="Calendar legend">
        {selection.startDate && !booking ? <li><span className={`${styles.swatch} ${styles.edge}`} aria-hidden="true" />Selected</li> : null}
        {pendingRequests.length ? <li><span className={`${styles.swatch} ${styles.pending}`} aria-hidden="true" />Your pending request</li> : null}
        {publicBookedRanges.length ? <li><span className={`${styles.swatch} ${styles.booked}`} aria-hidden="true" />Booked</li> : null}
      </ul>

      {!booking && !unknown ? <div aria-live="polite">{range ? <div className={styles.reveal}><div className={styles.revealInner}>
        {range.endDate > range.startDate ? <div className={styles.selection}>
          <div><span className={styles.muted}>Start</span><strong>{formatDate(range.startDate)}</strong></div>
          <div className={styles.fieldIn}><span className={styles.muted}>End</span><strong>{formatDate(range.endDate)}</strong></div>
        </div> : <div className={`${styles.selection} ${styles.selectionSingle}`}><div><span className={styles.muted}>Date</span><strong>{formatDate(range.startDate)}</strong></div></div>}
      </div></div> : null}</div> : null}
</>;
  const quoteDetails = <>      {range && !rangeError ? <div className={styles.fieldIn}>
        <p className={styles.total}><span><Price amountSek={listing.dailyPriceSek} /> × {days} {days === 1 ? "day" : "days"}</span><strong><Price amountSek={totalSek} /></strong></p>
      </div> : null}
</>;
  const canContinue = Boolean(range && !rangeError && !overLimit && !checkoutUnavailable && !checkingRequests && !unresolvedElsewhere && !(useBalance && balanceOre === null));
  const requestOutcome = checkoutOutcome(booking, unknown);
  const canViewRequest = Boolean(booking && requestOutcome === "sent" && bookingTab(booking, availability.today) !== "history");
  const currentRequestHref = booking ? `/account/requests/${booking.id}` : "/account/requests";
  const mobileBar = <div className={`hd-mbar hd-mbar--sticky ${styles.mobileBar}`}><div className="hd-mbar__price"><strong><Price amountSek={listing.dailyPriceSek} suffix=" / day" /></strong><span>{canViewRequest ? booking?.status === "confirmed" ? "Booking confirmed" : "Awaiting owner response" : booking && canStartAnotherRequest(booking, unknown) ? "Pick-up and return dates" : booking ? bookingStatusLabel(booking) : range ? `${formatDate(range.startDate)} – ${formatDate(range.endDate)}` : "Pick-up and return dates"}</span></div>{unresolvedElsewhere ? <Link className="hd-btn hd-btn--primary" href="/account/requests?tab=requests&role=renting">Check status</Link> : canViewRequest ? <Link className="hd-btn hd-btn--primary" href={currentRequestHref}>{booking?.status === "confirmed" ? "View booking" : "View request"}</Link> : <button type="button" className="hd-btn hd-btn--primary" ref={mobileTriggerRef} onClick={checkingRequests ? refreshRequests : booking && canStartAnotherRequest(booking, unknown) ? reset : openFlow} disabled={sessionLoading || !hydrated || (checkingRequests && !requestsError)} aria-haspopup={checkingRequests || (booking && canStartAnotherRequest(booking, unknown)) ? undefined : "dialog"}>{checkingRequests ? requestsError ? "Retry requests" : "Checking requests…" : booking && canStartAnotherRequest(booking, unknown) ? "Choose other dates" : booking || unknown ? "Check payment status" : range ? "Request to rent" : "Choose dates"}</button>}</div>;
  const frozen = requestRef.current;
  const dialogTotalOre = booking ? booking.totalOre : quote.totalOre;
  const dialogWallet = frozen?.expectedWalletAppliedOre ?? quote.walletAppliedOre;
  // Choice only when the renter has positive balance (or a saved request already reserved some); zero balance shows Swish alone.
  const walletChoice = !frozen && !authBlocked && !isOwner ? <CheckoutMethod selected={method} onSelect={value => { setMethod(value); setUseBalance(value === "wallet"); if (value === "wallet") setBankidTest(false); }} bankidTestAvailable={availability.bankidTestAvailable === true} bankidTestSelected={bankidTest} onBankidTest={setBankidTest} balanceOre={balanceOre} totalOre={dialogTotalOre} mobile={mobile} onMobile={setMobile} showPhone={phoneRequired} disabled={locked} /> : null;
  const paymentBody = <CheckoutBody listing={listing} range={range} days={days} totalOre={dialogTotalOre} walletAppliedOre={dialogWallet}
      swishAmountOre={dialogTotalOre - dialogWallet} scenario={frozen?.paymentScenario ?? scenario} scenarioLocked={Boolean(frozen)} onScenario={setScenario} keepRefundInWallet={frozen ? frozen.refundPreference === "wallet" : keepRefund} onKeepRefund={setKeepRefund}
      paymentMethod={method} paymentReady={!identityUnavailable && paymentReady} qrPayment={booking && userId && booking.paymentFlow === "qr" && !booking.paymentChoice && booking.paymentStatus === "pending" ? <PaymentQr key={`${userId}:${booking.id}`} userId={userId} bookingId={booking.id} onUnavailable={() => setPaymentVersion(v => v + 1)} /> : undefined}
      walletChoice={walletChoice} note={frozen ? frozen.note ?? "" : note} onNote={setNote} booking={booking} unresolved={unknown} submitting={submitting} retryDisabled={needsLogin || wrongUser || !userId || isOwner || sessionLoading || !hydrated || (!frozen && !canContinue)} notice={notice?.kind === "error" ? notice.text : null}
      onSubmit={submit} onNewAttempt={newAttempt} onRetryFailed={retryFailed} onClose={closeDialog} />;
  const choosingDates = !booking && !unknown && step === 1;
  const showingLogin = !choosingDates && authBlocked;
  const confirmation = confirmClose ? <>
    <h3 id="checkout-cancel-heading" className={styles.heading}>Cancel payment and close?</h3>
    <p>{!frozen && !booking && !submitting && !unknown ? "No payment has been started. Close without paying?" : "The payment window will stay open unless cancellation is confirmed. A payment already processing cannot be cancelled here."}</p>
    <p role="status" aria-live="polite" className={styles.strong}>{cancelling ? "Checking cancellation… This can take up to 8 seconds. Your payment request stays saved." : cancelNotice}</p>
    <div className={styles.actions}>
      <button type="button" className={styles.primary} onClick={() => { setConfirmClose(false); setCancelNotice(null); }}>{frozen || booking || submitting || unknown ? "Keep waiting" : "Continue payment"}</button>
      <button type="button" className={styles.secondary} disabled={cancelling} aria-busy={cancelling || undefined} onClick={cancelAndClose}>{cancelling ? "Checking cancellation…" : "Cancel and close"}</button>
    </div>
  </> : null;
  const dialog = <CheckoutDialog open={dialogOpen} onClose={closeDialog} allowBackdrop={checkoutCanClose(booking, unknown, submitting)} confirmation={confirmation} walletOnly={(dialogTotalOre - dialogWallet) === 0} heading={choosingDates ? "Choose dates" : showingLogin ? "Log in to request" : !booking && !unknown ? "Choose payment" : undefined}>
    <div className={styles.flowStep}>
      {isOwner ? <p className={styles.inlineError}>You can’t rent your own listing.</p> : showingLogin ? <>
        <p className={styles.strong}>{listing.title}</p>
        {range ? <p>{formatDate(range.startDate)} – {formatDate(range.endDate)}</p> : null}
        <p>{frozen ? "Your original payment request is saved. Sign in to the original renter account to recover it safely." : "Log in before choosing a payment method. Your selected dates will be kept; nothing is booked or paid yet."}</p>
        {sessionError ? <p className={styles.inlineError} role="alert">Your session could not be checked. Sign in again before continuing.</p> : null}
        {notice ? <p role="status">{notice.text}</p> : null}
        {sessionLoading || !hydrated ? <p role="status">Checking your session…</p> : <Link className={styles.primaryLink} href={loginTarget} onClick={rememberDates}>{frozen ? "Sign in to the original renter account" : "Log in to continue"}</Link>}
        {!frozen ? <button type="button" className={styles.textButton} onClick={() => setStep(1)}>Change dates</button> : null}
      </> : choosingDates ? <>
        <p className={styles.strong}>{listing.title}</p>{calendar}
        {notice ? <p role="status">{notice.text}</p> : null}
        {rangeError ? <p className={styles.inlineError} role="alert">{rangeError}</p> : null}
        {overLimit ? <p className={styles.inlineError}>This total exceeds the supported numeric storage range. No payment was started.</p> : null}
        {checkoutUnavailable ? <p className={styles.inlineError}>Swish simulator is temporarily unavailable.</p> : null}
        <div className={styles.flowFooter}><button type="button" className="hd-btn hd-btn--primary hd-btn--lg" disabled={sessionLoading || !hydrated || !range || Boolean(rangeError) || overLimit || isOwner || checkingRequests || unresolvedElsewhere} onClick={() => setStep(2)}>Request to rent</button></div>
      </> : <>
        {!booking && !unknown ? <button type="button" className={styles.textButton} onClick={() => setStep(1)}>Change dates</button> : null}
        {!frozen && rangeError ? <p className={styles.inlineError} role="alert">{rangeError}</p> : null}
        {!frozen && overLimit ? <p className={styles.inlineError} role="alert">This total exceeds the supported numeric storage range. No payment was started.</p> : null}
        {!frozen && checkoutUnavailable ? <p className={styles.inlineError} role="alert">Swish simulator is temporarily unavailable.</p> : null}
        {notice?.kind === "info" ? <p className={styles.muted} role="status">{notice.text}</p> : null}
        {paymentBody}
      </>}
    </div>
  </CheckoutDialog>;

  // Keep history in Account, not beside the calendar. The current checkout wins
  // over an older list response, without changing its saved retry payload.
  const activeRequests = [booking, ...ownRequests.filter((item) => item.id !== booking?.id)]
    .filter((item): item is Booking => Boolean(item && bookingTab(item, availability.today) !== "history"));
  const requestStatus = <section className={styles.requestStatus} aria-label="Your requests for this listing">
    {activeRequests.length ? <ul className={styles.activeRequests}>{activeRequests.map((item) => {
      const funded = item.status === "pending_approval" && item.paymentStatus === "paid";
      const confirmed = item.status === "confirmed";
      return <li key={item.id} data-listing-request={item.id}>
        <strong>{funded ? "Awaiting owner response" : confirmed ? "Booking confirmed" : item.paymentStatus === "unknown" ? "Payment outcome unknown" : "Verifying test payment"}</strong>
        <span>{formatDate(item.startDate)} – {formatDate(item.endDate)}</span>
        <Link href={`/account/requests/${item.id}`}>{confirmed ? "View booking" : funded ? "View request" : "Check payment status"}</Link>
      </li>;
    })}</ul> : null}
    {unresolvedElsewhere ? <p className={styles.strong} role="status">A previous payment for this listing is still being verified. Check its request status before starting another request.</p> : null}
    {unknown && !booking ? <p className={styles.strong} role="status">Payment outcome unknown. Your original request is saved; recover it before choosing new dates.</p> : null}
    {booking && canStartAnotherRequest(booking, unknown) ? <button type="button" className={styles.secondary} onClick={reset}>Choose other dates</button> : null}
    {booking && !canStartAnotherRequest(booking, unknown) ? <p className={styles.muted}>This payment must be resolved before starting another request.</p> : null}
    {requestsError ? <p className={styles.muted}>{requestsLoaded ? "Couldn’t refresh your requests." : "Couldn’t load your requests. Check them before starting a new request."} <button type="button" className={styles.textButton} onClick={refreshRequests}>{requestsLoaded ? "Retry status check" : "Retry loading your requests"}</button></p> : null}
  </section>;

  return (
    <>
    <aside className={styles.panel} aria-label="Booking"><section className={`${styles.box} ${styles.bookingCard}`} aria-labelledby="booking-heading">
    {requestStatus}
    <div className={styles.priceRow}><h2 id="booking-heading" className={styles.heading}>Request to rent</h2><p className={styles.price}><strong><Price amountSek={listing.dailyPriceSek} /></strong> / day</p></div>
    <div className={styles.booking}>
      {!dialogOpen ? calendar : null}
      {!booking ? quoteDetails : null}
      {!booking && overLimit ? <p className={styles.inlineError} role="alert">This total exceeds the supported numeric storage range. No payment was started; the price is never reduced.</p> : null}
      {swishDown && !unknown ? <p className={styles.inlineError}>Swish simulator is temporarily unavailable.{walletCanCover ? " Your balance can still fund this request." : ""}</p> : null}
      {rangeError ? <p className={styles.inlineError} role="alert">{rangeError}</p> : null}
      {notice ? <p className={notice.kind === "error" ? styles.inlineError : styles.muted} role={notice.kind === "error" ? "alert" : "status"}>{notice.text}</p> : null}
      {range || booking || unknown || isOwner || unresolvedElsewhere ? <div className={range && !booking && !unknown ? styles.fieldIn : undefined}>
      {booking ? !canStartAnotherRequest(booking, unknown) ? <button type="button" className={styles.primary} ref={triggerRef} onClick={openFlow} aria-haspopup="dialog">Check payment status</button> : null
        : unknown ? <button type="button" className={styles.primary} ref={triggerRef} onClick={openFlow} aria-haspopup="dialog">Recover saved request</button>
        : isOwner ? <button type="button" className={styles.primary} disabled>You can’t rent your own listing</button>
        : unresolvedElsewhere ? null
        : sessionLoading || !hydrated || checkingRequests ? <button type="button" className={styles.primary} disabled>{checkingRequests ? "Checking your requests…" : "Checking your session…"}</button>
        : <button type="button" className={styles.primary} ref={triggerRef} onClick={openFlow}
          disabled={!range || Boolean(rangeError) || (!unknown && (overLimit || (swishDown && !walletCanCover)))} aria-haspopup="dialog" aria-busy={submitting || undefined}>
          {unknown ? "Recover saved request" : "Request to rent"}
        </button>}
      </div> : null}
      <p className={styles.muted}>Demo payment. No real money moves. <InfoTip label="About rental requests">The owner has 24 hours to approve; only approval reserves the dates. If another request gets them first, yours is declined and refunded (simulated). You can edit or cancel while pending; confirmed rentals cannot be cancelled. Optional BankID TEST needs an issued test identity.</InfoTip></p>
    </div>
    </section></aside>
    {mobileBar}
    {dialog}
    </>
  );
}
