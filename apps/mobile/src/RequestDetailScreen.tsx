import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { bookingSchema, calendarDateSchema, type Availability, type Booking } from "@demo/contracts";
import { useApp } from "./state/AppContext";
import { marketRequest } from "./lib/market";
import { useColors } from "./theme";
import { Body, Button, Card, ErrorNotice, Loading, Screen, Title } from "./ui";
import { BookingCalendar, BookingStatusCard, CheckoutModal } from "./BookingControls";
import { useNativeBooking } from "./useNativeBooking";
import { blankDraft, normalizeDraft, canReplaceRequest, formatCheckoutRange, loadBookingQuote, money, quoteBooking, resolveRange, REPLACEMENT_WARNING, type BookingQuote, type RequestDraft, type Selection } from "./lib/native-booking";

export function RequestDetailScreen({ id }: { id: string }) {
  const { user, sessionLoading, navigate } = useApp();
  if (sessionLoading) return <Screen><Loading label="Checking your demo account…" /></Screen>;
  if (!user) return <Screen><Title>Request details</Title><Body>Sign in with the demo account that owns this request.</Body><Button title="Sign in" onPress={() => navigate({ name: "login" })} /></Screen>;
  // New route IDs and identities get a new scroll/editor lifetime, never stale private details.
  return <PrivateRequest key={`${user.id}:${id}`} id={id} userId={user.id} />;
}
function verified(raw: unknown, id: string, userId: string): Booking {
  const item = bookingSchema.parse(raw);
  if (item.id !== id || item.renter.id !== userId && item.owner.id !== userId) throw new Error("This request could not be verified for your account.");
  return item;
}
function PrivateRequest({ id, userId }: { id: string; userId: string }) {
  const app = useApp(); const c = useColors();
  const [booking, setBooking] = useState<Booking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const account = useRef<string | null>(userId); account.current = app.sessionLoading ? null : app.user?.id ?? null;
  useEffect(() => {
    const life = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const item = verified(await marketRequest(`/bookings/${id}`, { signal: life.signal, expectedUserId: userId }), id, userId);
        if (!life.signal.aborted && account.current === userId) { setBooking(item); setError(null); }
      } catch { if (!life.signal.aborted && account.current === userId) setError("Could not refresh this request. Its status is not verified; no edit or cancellation can be submitted."); }
      finally { if (!life.signal.aborted) timer = setTimeout(() => { void load(); }, 8000); }
    }
    void load(); return () => { life.abort(); clearTimeout(timer); };
  }, [id, userId, app.revision, version]);
  const renter = booking?.renter.id === userId;
  return <Screen>
    <Button secondary title="Back" onPress={app.goBack} />
    <Title>Request details</Title>
    {error ? <><ErrorNotice message={error} /><Button secondary title="Refresh request status" onPress={() => setVersion(v => v + 1)} /></> : null}
    {!booking ? !error ? <Loading label="Loading request…" /> : null : <>
      <Card>
        <Text accessibilityRole="header" style={{ color: c.ink, fontWeight: "700", fontSize: 23 }}>{booking.listingTitle}</Text>
        <Body>{formatCheckoutRange(booking.startDate, booking.endDate, booking.days)}</Body>
        <BookingStatusCard booking={booking} renter={renter} />
        <Body>Renter: {booking.renter.name} · Owner: {booking.owner.name}</Body>
        {booking.note ? <Body>Request note: {booking.note}</Body> : null}
        {booking.holdExpiresAt && booking.status === "pending_approval" ? <Body muted>Owner decision due: {new Date(booking.holdExpiresAt).toLocaleString()}</Body> : null}
        {booking.status === "pending_payment" ? <><Body>{booking.paymentStatus === "unknown" ? "The payment is not verified. Do not create another payment for this request." : "Waiting for payment confirmation."}</Body><Button secondary title="Check payment status" onPress={() => setVersion(v => v + 1)} /></> : null}
        {booking.replacementBookingId ? <><Body>This original request was replaced. Its history is unchanged; it will not be restored if the new payment fails.</Body><Button title="View replacement request" onPress={() => app.navigate({ name: "request", id: booking.replacementBookingId! })} /></> : null}
        {booking.replacesBookingId ? <Button secondary title="View original request and history" onPress={() => app.navigate({ name: "request", id: booking.replacesBookingId! })} /> : null}
        {renter ? <FinancialDetails booking={booking} /> : <Body muted>Manage owner decisions in your account. The renter’s payment sources and refund details are private.</Body>}
        <Button secondary title="View listing" onPress={() => app.navigate({ name: "listing", id: booking.listingId })} />
        {!renter ? <Button title="Manage incoming requests" onPress={() => app.navigate({ name: "requests", tab: "incoming" })} /> : null}
      </Card>
      {renter ? <RequestEditor booking={booking} userId={userId} fresh={!error} onBooking={setBooking} onRefresh={() => setVersion(v => v + 1)} /> : null}
    </>}
    <Body muted>Demo only. No real money moves. Only owner approval confirms the dates.</Body>
  </Screen>;
}
function FinancialDetails({ booking: b }: { booking: Booking }) {
  const [open, setOpen] = useState(false);
  return <View style={{ gap: 10 }}><Button secondary title={`${open ? "Hide" : "Payment and refund details"} · ${money(b.totalOre)}`} onPress={() => setOpen(v => !v)} />{open ? <>
    <Body>Request total: {money(b.totalOre)}</Body><Body>Wallet used: {money(b.walletAppliedOre)}</Body><Body>Swish test: {money(b.swishAmountOre)} · {b.payment?.status ?? b.paymentStatus}</Body>
    <Body>Saved refund choice: {b.financialPolicyVersion === "original-source-v1" && b.refundPreference !== "wallet" ? "Restore wallet; refund Swish to original source (simulated)" : "Return funding to demo wallet"}.</Body>
    <Body>Returned to wallet: {money(b.walletReturnedOre)}</Body><Body>Original-source refund (simulated): {money(b.originalRefundOre ?? 0)}</Body>
  </> : null}</View>;
}
function RequestEditor({ booking, userId, fresh, onBooking, onRefresh }: { booking: Booking; userId: string; fresh: boolean; onBooking: (b: Booking) => void; onRefresh: () => void }) {
  const app = useApp(); const c = useColors(); const scope = { userId, listingId: booking.listingId, parentId: booking.id };
  const { state, controller } = useNativeBooking(scope);
  const [draft, setDraft] = useState<RequestDraft>(() => ({ ...blankDraft(booking), note: booking.note ?? "", refundPreference: booking.refundPreference ?? "original" }));
  const [selection, setSelection] = useState<Selection>({ startDate: booking.startDate, endDate: booking.endDate });
  const [editing, setEditing] = useState(false);
  const [modal, setModal] = useState(false);
  const [quoteData, setQuoteData] = useState<{ availability: Availability; walletOre: number; original: Booking } | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelUnknown, setCancelUnknown] = useState(false);
  const [cancelMessage, setCancelMessage] = useState<string | null>(null);
  const [clock, setClock] = useState(Date.now());
  const initialized = useRef(false); const lock = useRef(false);
  const life = useRef<AbortController | null>(null);
  const quoteLife = useRef<AbortController | null>(null);
  const account = useRef<string | null>(userId); account.current = app.sessionLoading ? null : app.user?.id ?? null;
  useEffect(() => { const ctl = new AbortController(); life.current = ctl; const timer = setInterval(() => setClock(Date.now()), 1000); return () => { ctl.abort(); quoteLife.current?.abort(); clearInterval(timer); }; }, []);
  useEffect(() => {
    if (!state.loaded || initialized.current) return;
    initialized.current = true;
    if (state.saved) { setDraft(state.saved.phase === "frozen" || state.saved.phase === "settled" ? state.saved.source : normalizeDraft(state.saved.source)); setSelection({ startDate: state.saved.source.startDate, endDate: state.saved.source.endDate }); setEditing(true); }
  }, [state.loaded, state.saved]);
  // A fresh authoritative GET resolves a cancellation uncertainty, never an assumed local rollback.
  useEffect(() => { if (fresh) setCancelUnknown(false); }, [booking, fresh]);
  const frozen = state.saved?.phase === "frozen" || state.saved?.phase === "settled";
  const editable = fresh && !cancelUnknown && canReplaceRequest(booking, userId, clock);
  let quote: BookingQuote | null = null, computedError: string | null = null;
  if (quoteData) { try { quote = quoteBooking(draft, quoteData.availability, quoteData.walletOre, quoteData.original); } catch (e) { computedError = e instanceof Error ? e.message : "Could not quote these dates."; } }
  function change(patch: Partial<RequestDraft>) {
    if (frozen || state.busy || quoteLoading || cancelBusy) return;
    const next = { ...draft, ...patch }; setDraft(next); setReviewed(false); setQuoteError(null);
    if (calendarDateSchema.safeParse(next.startDate).success && calendarDateSchema.safeParse(next.endDate).success) void controller.current?.saveDraft(next).catch(() => {});
  }
  function select(next: Selection) {
    setSelection(next); const range = resolveRange(next); change(range ?? { startDate: "", endDate: "" });
  }
  async function loadQuote(review: boolean, openModal = false) {
    if (lock.current || frozen || !state.loaded || cancelUnknown) return;
    lock.current = true; setQuoteLoading(true); setQuoteError(null); setQuoteData(null); setReviewed(false);
    const source = { ...draft }; const ctl = new AbortController(); quoteLife.current?.abort(); quoteLife.current = ctl;
    try {
      const [latest, data] = await Promise.all([
        marketRequest(`/bookings/${booking.id}`, { signal: ctl.signal, expectedUserId: userId }).then(raw => verified(raw, booking.id, userId)),
        loadBookingQuote(marketRequest, scope, ctl.signal),
      ]);
      if (ctl.signal.aborted || account.current !== userId) return;
      onBooking(latest); setClock(Date.now());
      if (!canReplaceRequest(latest, userId)) throw new Error("The original request is no longer editable. Your draft is preserved; no replacement was submitted.");
      setQuoteData({ ...data, original: latest });
      // Keep payment choices reachable even if the initial split needs changing
      // (for example wallet-only funding while the simulator is unavailable).
      if (openModal) setModal(true);
      if (review) {
        quoteBooking(source, data.availability, data.walletOre, latest);
        await controller.current?.saveDraft(source);
        if (ctl.signal.aborted || account.current !== userId) return;
        setReviewed(true);
      }
    } catch (e) { if (!ctl.signal.aborted && account.current === userId) setQuoteError(e instanceof Error ? e.message : "Could not refresh this quote."); }
    finally { lock.current = false; if (!ctl.signal.aborted && account.current === userId) setQuoteLoading(false); }
  }
  async function cancel() {
    if (!editable || frozen || !state.loaded || lock.current || state.busy || !life.current || account.current !== userId) return;
    lock.current = true; setCancelBusy(true); setCancelUnknown(true); setCancelMessage(null);
    const signal = life.current.signal;
    try {
      // No optimistic cancellation/refund. A result is followed by a fresh server GET.
      await marketRequest(`/bookings/${booking.id}/cancel`, { method: "POST", body: {}, expectedUserId: userId, signal });
      const next = verified(await marketRequest(`/bookings/${booking.id}`, { expectedUserId: userId, signal }), booking.id, userId);
      if (signal.aborted || account.current !== userId) return;
      onBooking(next); setCancelUnknown(false); setCancelConfirm(false); setEditing(false); setReviewed(false);
      setCancelMessage(next.status === "cancelled" ? "Request cancelled. Refunds follow its original choice; history is kept." : "The server status is shown above. No cancellation was assumed."); app.invalidate();
    } catch { if (!signal.aborted && account.current === userId) { setCancelMessage("Cancellation outcome is not verified. Check the server status before trying again; no refund is assumed."); onRefresh(); } }
    finally { lock.current = false; if (!signal.aborted && account.current === userId) setCancelBusy(false); }
  }
  function submit() {
    if (frozen) { void controller.current?.submit(); return; }
    if (reviewed && editable && quote && !quoteError && !computedError) { setReviewed(false); void controller.current?.submit(draft, quote); }
  }
  return <View style={{ gap: 18 }}>
    {state.error ? <ErrorNotice message={state.error} /> : null}
    {!state.loaded ? <><Loading label="Checking saved replacement…" />{state.error ? <Button secondary title="Retry replacement recovery" onPress={() => { void controller.current?.restore(); }} /> : null}</> : null}
    {cancelMessage ? <Body>{cancelMessage}</Body> : null}
    {cancelUnknown ? <Button secondary title="Check cancellation status" onPress={onRefresh} /> : null}
    {frozen ? <Card><Text accessibilityRole="header" style={{ color: c.ink, fontWeight: "700", fontSize: 20 }}>{state.saved?.phase === "settled" ? "Replacement receipt" : "Recover replacement"}</Text><Body>The original → replacement link and exact submitted details are saved. If the new payment fails, the old request stays withdrawn.</Body><Body>{state.saved?.source.startDate} – {state.saved?.source.endDate}</Body><Button title={state.saved?.bookingId ? "Open replacement payment status" : "Recover exact saved replacement"} onPress={() => setModal(true)} />{state.saved?.bookingId ? <Button secondary title="View replacement request" onPress={() => app.navigate({ name: "request", id: state.saved!.bookingId! })} /> : null}</Card> : null}
    {editable && !frozen ? <Card><Button title="Edit request" disabled={!state.loaded || quoteLoading || cancelBusy || state.busy} onPress={() => { setEditing(true); setCancelConfirm(false); void loadQuote(false); }} /><Button secondary title="Cancel request" disabled={!state.loaded || quoteLoading || cancelBusy || state.busy} onPress={() => setCancelConfirm(true)} />
      {cancelConfirm ? <><Body>Withdraw this request? Funding is returned using its saved refund choice (simulated). Its history is kept.</Body><Button title="Confirm cancellation" loading={cancelBusy} onPress={() => { void cancel(); }} /><Button secondary title="Keep request" disabled={cancelBusy} onPress={() => setCancelConfirm(false)} /></> : null}
    </Card> : null}
    {editing && !frozen ? <Card>
      <Text accessibilityRole="header" style={{ color: c.ink, fontSize: 22, fontWeight: "700" }}>Edit request</Text>
      <Body>{REPLACEMENT_WARNING}</Body>
      {!editable ? <ErrorNotice message="This original request cannot currently be edited. Your draft is kept; refresh its status to continue." /> : null}
      {quoteData ? <BookingCalendar availability={quoteData.availability} selection={selection} onChange={select} disabled={state.busy || quoteLoading || !editable} /> : quoteLoading ? <Loading label="Refreshing current price and availability…" /> : <Button secondary title="Load fresh availability" disabled={!editable} onPress={() => { void loadQuote(false); }} />}
      {quoteError ?? computedError ? <ErrorNotice message={quoteError ?? computedError ?? ""} /> : null}
      <Body>Saved draft note: {draft.note || "None"}. Change the note and payment choices in the review window.</Body>
      <Button title="Review replacement" disabled={!editable || !state.loaded || state.busy || quoteLoading || !resolveRange(selection)} onPress={() => { void loadQuote(true, true); }} />
    </Card> : null}
    <CheckoutModal visible={modal} title={booking.listingTitle} draft={draft} quote={quote} quoteError={quoteError ?? computedError} quoteLoading={quoteLoading} reviewed={reviewed && editable} state={state} replacement onMintChallenge={() => { void controller.current?.mintChallenge(); }} onChange={change} onReview={() => { void loadQuote(true); }} onSubmit={submit} onClose={() => setModal(false)} onViewRequest={id => { setModal(false); app.navigate({ name: "request", id }); }} />
  </View>;
}
