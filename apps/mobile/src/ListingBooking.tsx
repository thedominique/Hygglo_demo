import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { availabilitySchema, bookingsResponseSchema, calendarDateSchema, type Availability, type Booking, type Listing } from "@demo/contracts";
import { useApp } from "./state/AppContext";
import { marketRequest } from "./lib/market";
import { useColors } from "./theme";
import { Body, Button, Card, ErrorNotice, Loading } from "./ui";
import { BookingCalendar, CheckoutModal } from "./BookingControls";
import { useNativeBooking } from "./useNativeBooking";
import { blankDraft, normalizeDraft, bookingLabel, bookingRangeError, formatCheckoutRange, inclusiveDays, loadBookingQuote, money, quoteBooking, resolveRange, terminal, type BookingQuote, type RequestDraft, type Selection } from "./lib/native-booking";

export function ListingBooking({ listing }: { listing: Listing }) {
  const { user, sessionLoading } = useApp();
  if (sessionLoading) return <Loading label="Checking your demo account…" />;
  return user ? <PrivateBooking key={`${user.id}:${listing.id}`} listing={listing} userId={user.id} /> : <PublicCalendar key={listing.id} listing={listing} />;
}
function useAvailability(listingId: string, revision: number) {
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const life = new AbortController(); setError(null);
    void marketRequest(`/listings/${listingId}/availability`, { signal: life.signal }).then(raw => {
      const a = availabilitySchema.parse(raw);
      if (a.listingId !== listingId) throw new Error("Availability could not be verified.");
      if (!life.signal.aborted) setAvailability(a);
    }).catch(() => { if (!life.signal.aborted) { setAvailability(null); setError("Availability could not be loaded. No dates can be submitted until it is checked."); } });
    return () => life.abort();
  }, [listingId, revision, retry]);
  return { availability, setAvailability, error, retry: () => setRetry(v => v + 1) };
}
function PublicCalendar({ listing }: { listing: Listing }) {
  const { navigate } = useApp(); const data = useAvailability(listing.id, 0);
  const [selection, setSelection] = useState<Selection>({ startDate: null, endDate: null });
  const range = resolveRange(selection);
  return <Card>{data.error ? <><ErrorNotice message={data.error} /><Button secondary title="Retry availability" onPress={data.retry} /></> : !data.availability ? <Loading label="Loading availability…" /> : <>
    <BookingCalendar availability={data.availability} selection={selection} onChange={setSelection} />
    {range && !bookingRangeError(range, data.availability) ? <>{data.availability.dailyPriceSek ? <Body>Rental total: {money(data.availability.dailyPriceSek * inclusiveDays(range.startDate, range.endDate) * 100)}</Body> : null}<Button title="Sign in to request these dates" onPress={() => navigate({ name: "login" })} /></> : null}
  </>}</Card>;
}
function PrivateBooking({ listing, userId }: { listing: Listing; userId: string }) {
  const app = useApp(); const c = useColors(); const data = useAvailability(listing.id, app.revision);
  const scope = { userId, listingId: listing.id, parentId: null };
  const { state, controller } = useNativeBooking(scope);
  const [selection, setSelection] = useState<Selection>({ startDate: null, endDate: null });
  const [draft, setDraft] = useState<RequestDraft | null>(null);
  const [pending, setPending] = useState<Booking[]>([]);
  const [requestsError, setRequestsError] = useState<string | null>(null);
  const [requestsVersion, setRequestsVersion] = useState(0);
  const [modal, setModal] = useState(false);
  const [quoteData, setQuoteData] = useState<{ availability: Availability; walletOre: number } | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const initialized = useRef(false);
  const quoteLife = useRef<AbortController | null>(null);
  const account = useRef<string | null>(userId); account.current = app.sessionLoading ? null : app.user?.id ?? null;
  useEffect(() => () => { quoteLife.current?.abort(); }, []);
  useEffect(() => {
    if (!state.loaded || initialized.current) return;
    initialized.current = true;
    if (state.saved) {
      setDraft(state.saved.phase === "frozen" || state.saved.phase === "settled" ? state.saved.source : normalizeDraft(state.saved.source)); setSelection({ startDate: state.saved.source.startDate, endDate: state.saved.source.endDate });
    }
  }, [state.loaded, state.saved]);
  useEffect(() => {
    const life = new AbortController();
    void marketRequest("/bookings", { signal: life.signal, expectedUserId: userId }).then(raw => {
      const list = bookingsResponseSchema.parse(raw).items;
      if (life.signal.aborted || account.current !== userId) return;
      setPending(list.filter(b => b.renter.id === userId && b.listingId === listing.id && ["pending_payment", "pending_approval"].includes(b.status)));
      setRequestsError(null);
    }).catch(() => { if (!life.signal.aborted && account.current === userId) { setPending([]); setRequestsError("Your active requests could not be checked. Refresh before starting another request."); } });
    return () => life.abort();
  }, [userId, listing.id, app.revision, requestsVersion]);
  const frozen = state.saved?.phase === "frozen" || state.saved?.phase === "settled";
  const owner = data.availability?.owner.id === userId || listing.owner?.id === userId;
  const range = resolveRange(selection);
  const rangeError = range && data.availability ? bookingRangeError(range, data.availability) : null;
  let quote: BookingQuote | null = null, computedError: string | null = null;
  if (draft && quoteData) { try { quote = quoteBooking(draft, quoteData.availability, quoteData.walletOre); } catch (e) { computedError = e instanceof Error ? e.message : "Could not quote these dates."; } }
  const persist = (next: RequestDraft) => { void controller.current?.saveDraft(next).catch(() => {}); };
  function select(next: Selection) {
    if (frozen || state.busy) return;
    setSelection(next); setReviewed(false); setQuoteData(null); setQuoteError(null);
    const nextRange = resolveRange(next);
    if (!nextRange) { setDraft(null); void controller.current?.clearDraft(); return; }
    const source = { ...(draft ?? blankDraft(nextRange)), ...nextRange };
    setDraft(source);
    if (calendarDateSchema.safeParse(source.startDate).success && calendarDateSchema.safeParse(source.endDate).success) persist(source);
  }
  function change(patch: Partial<RequestDraft>) {
    if (!draft || frozen || state.busy) return;
    const next = { ...draft, ...patch }; setDraft(next); setReviewed(false); setQuoteError(null); persist(next);
  }
  async function refreshQuote(review: boolean) {
    if (!draft || frozen || quoteLoading || owner || requestsError) return;
    const source = { ...draft }; const life = new AbortController(); quoteLife.current?.abort(); quoteLife.current = life;
    setQuoteLoading(true); setQuoteError(null); setQuoteData(null); setReviewed(false);
    try {
      const fresh = await loadBookingQuote(marketRequest, scope, life.signal);
      if (life.signal.aborted || account.current !== userId) return;
      if (fresh.availability.owner.id === userId) throw new Error("You cannot book your own listing.");
      quoteBooking(source, fresh.availability, fresh.walletOre);
      await controller.current?.saveDraft(source);
      if (life.signal.aborted || account.current !== userId) return;
      setQuoteData(fresh); data.setAvailability(fresh.availability); setReviewed(review);
    } catch (e) { if (!life.signal.aborted && account.current === userId) setQuoteError(e instanceof Error ? e.message : "The fresh price and wallet could not be checked."); }
    finally { if (!life.signal.aborted && account.current === userId) setQuoteLoading(false); }
  }
  function open() { setModal(true); if (!frozen) void refreshQuote(false); }
  async function close() {
    if (terminal(state.booking)) {
      const closed = await controller.current?.closeSettled();
      if (!closed) return;
      setSelection({ startDate: null, endDate: null }); setDraft(null); setQuoteData(null); setReviewed(false); app.invalidate();
    }
    setModal(false);
  }
  function submit() {
    if (frozen) { void controller.current?.submit(); return; }
    if (reviewed && draft && quote && !computedError && !quoteError) { setReviewed(false); void controller.current?.submit(draft, quote); }
  }
  const previewTotal = range && data.availability?.dailyPriceSek && !rangeError ? data.availability.dailyPriceSek * inclusiveDays(range.startDate, range.endDate) * 100 : null;
  return <>
    <View accessibilityElementsHidden={modal} importantForAccessibility={modal ? "no-hide-descendants" : "auto"} style={{ gap: 16 }}>
      {state.error ? <ErrorNotice message={state.error} /> : null}
      {!state.loaded ? <><Loading label="Restoring saved checkout…" />{state.error ? <Button secondary title="Retry saved checkout recovery" onPress={() => { void controller.current?.restore(); }} /> : null}</> : null}
      {requestsError ? <><ErrorNotice message={requestsError} /><Button secondary title="Refresh my requests" onPress={() => setRequestsVersion(v => v + 1)} /></> : null}
      {pending.length ? <Card><Text accessibilityRole="header" style={{ color: c.ink, fontWeight: "700", fontSize: 18 }}>Your active requests · {pending.length}</Text>{pending.slice(0, 3).map(b => <View key={b.id} style={{ gap: 5 }}><Body>{formatCheckoutRange(b.startDate, b.endDate, b.days)} · {bookingLabel(b)}</Body><Button secondary title="View request" onPress={() => app.navigate({ name: "request", id: b.id })} /></View>)}{pending.length > 3 ? <Button secondary title="View all my requests" onPress={() => app.navigate({ name: "requests", tab: "outgoing" })} /> : null}</Card> : null}
      {frozen ? <Card><Body>{state.saved?.phase === "settled" ? "Your payment receipt is saved." : "A payment outcome is unresolved. Keep this exact request; do not start another."}</Body><Button title={state.saved?.phase === "settled" ? "Open payment receipt" : "Recover saved payment"} onPress={open} />{state.saved?.phase === "settled" ? <Button secondary title="Close receipt · choose new dates" onPress={() => { void close(); }} /> : null}</Card> : null}
      <Card>{data.error ? <><ErrorNotice message={data.error} /><Button secondary title="Retry availability" onPress={data.retry} /></> : !data.availability ? <Loading label="Loading availability…" /> : <>
        {owner ? <Body>This is your listing. Rental requests from other people appear in your account.</Body> : null}
        <BookingCalendar availability={data.availability} selection={selection} onChange={select} ownPending={pending} disabled={Boolean(frozen || state.busy || owner || !state.loaded)} />
        {!owner && !frozen && range ? <>{previewTotal ? <Body>Rental total: {money(previewTotal)}</Body> : null}{!rangeError ? <Button title="Choose payment" disabled={!state.loaded || state.busy || Boolean(requestsError)} onPress={open} /> : null}</> : null}
      </>}</Card>
    </View>
    {draft ? <CheckoutModal visible={modal} title={listing.title} draft={draft} quote={quote} quoteLoading={quoteLoading} quoteError={quoteError ?? computedError} reviewed={reviewed} state={state} onMintChallenge={() => { void controller.current?.mintChallenge(); }} onChange={change} onReview={() => { void refreshQuote(true); }} onSubmit={submit} onClose={() => { void close(); }} onViewRequest={id => { setModal(false); app.navigate({ name: "request", id }); }} /> : null}
  </>;
}
