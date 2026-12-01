import { useEffect, useRef, useState, type ElementRef } from "react";
import { AccessibilityInfo, findNodeHandle, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { calendarDateSchema, type Availability, type Booking } from "@demo/contracts";
import { Body, Button, Card, ErrorNotice, Field, Loading, Row } from "./ui";
import { useColors } from "./theme";
import { QrCode } from "./QrCode";
import { addDays, addMonths, bookingLabel, bookingRangeError, formatCheckoutRange, formatDate, formatMonth, funded, inclusiveDays, isBlocked, money, monthGrid, monthKey, nextSelection, resolveRange, terminal, digitsOnly, methodPatch, needsChallenge, validSwishTestNumber, walletOption, REPLACEMENT_WARNING, type BookingQuote, type BookingState, type RequestDraft, type Selection } from "./lib/native-booking";

export function BookingCalendar({ availability: a, selection, onChange, ownPending = [], disabled = false }: { availability: Availability; selection: Selection; onChange: (selection: Selection) => void; ownPending?: Booking[]; disabled?: boolean }) {
  const c = useColors(); const [month, setMonth] = useState(monthKey(selection.startDate ?? a.today));
  const maxDate = a.maxDate < addDays(a.today, 365) ? a.maxDate : addDays(a.today, 365);
  const minMonth = monthKey(a.today), maxMonth = monthKey(maxDate);
  useEffect(() => { setMonth(value => value < minMonth ? minMonth : value > maxMonth ? maxMonth : value); }, [minMonth, maxMonth]);
  const range = resolveRange(selection);
  const rangeError = range ? bookingRangeError(range, a) : null;
  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={{ color: c.ink, fontSize: 22, fontWeight: "700" }}>Choose dates</Text>
    <Body muted>Tap a day for a one-day rental. Tap a later day to extend it. Only approved bookings reserve dates.</Body>
    <View style={styles.monthRow}>
      <Pressable accessibilityRole="button" accessibilityLabel="Previous month" accessibilityState={{ disabled: disabled || month <= minMonth }} disabled={disabled || month <= minMonth} onPress={() => setMonth(addMonths(month, -1))} style={styles.monthButton}><Text style={{ color: c.ink, opacity: month <= minMonth ? 0.35 : 1 }}>‹</Text></Pressable>
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={{ color: c.ink, fontSize: 17, fontWeight: "600" }}>{formatMonth(month)}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Next month" accessibilityState={{ disabled: disabled || month >= maxMonth }} disabled={disabled || month >= maxMonth} onPress={() => setMonth(addMonths(month, 1))} style={styles.monthButton}><Text style={{ color: c.ink, opacity: month >= maxMonth ? 0.35 : 1 }}>›</Text></Pressable>
    </View>
    <View style={styles.week}>{["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <Text key={i} accessibilityElementsHidden style={[styles.day, { color: c.muted, minHeight: 24 }]}>{d}</Text>)}</View>
    {monthGrid(month).map((week, w) => <View key={w} style={styles.week}>{week.map((day, i) => {
      if (!day) return <View key={i} style={styles.day} />;
      const blocked = day < a.today || day > maxDate || isBlocked(day, a.blocked) || Boolean(a.availableFrom && day < a.availableFrom || a.availableUntil && day > a.availableUntil);
      const selected = Boolean(range && day >= range.startDate && day <= range.endDate);
      const pending = ownPending.some(b => day >= b.startDate && day <= b.endDate);
      return <Pressable key={day} accessibilityRole="button" accessibilityLabel={`${formatDate(day)}${blocked ? ", unavailable" : ""}${pending ? ", your pending request, not reserved" : ""}`} accessibilityState={{ selected, disabled: disabled || blocked }} disabled={disabled || blocked} onPress={() => onChange(nextSelection(selection, day))} style={[styles.day, { alignItems: "center", justifyContent: "center", borderRadius: 12, backgroundColor: selected ? c.primary : pending ? "#fff4cc" : c.surface, borderWidth: pending ? 1 : 0, borderColor: "#ad8428", opacity: blocked ? 0.35 : 1 }]}>
        <Text style={{ color: selected ? c.onPrimary : pending ? "#604609" : c.ink, textDecorationLine: blocked ? "line-through" : "none", fontWeight: selected ? "700" : "400" }}>{Number(day.slice(-2))}</Text>
        {pending && !selected ? <Text accessibilityElementsHidden style={{ color: "#604609", fontSize: 9 }}>•</Text> : null}
      </Pressable>;
    })}</View>)}
    <Body muted>Crossed out: unavailable. Pale yellow: your pending request (private, not reserved).</Body>
    {range ? <><Body>{calendarDateSchema.safeParse(range.startDate).success && calendarDateSchema.safeParse(range.endDate).success ? formatCheckoutRange(range.startDate, range.endDate, inclusiveDays(range.startDate, range.endDate)) : "Enter complete dates or tap the calendar."}</Body><Row>
      <View style={{ flex: 1, minWidth: 130 }}><Field label="Pick-up · YYYY-MM-DD" value={selection.startDate ?? ""} editable={!disabled} autoCorrect={false} maxLength={10} onChangeText={v => onChange({ startDate: v, endDate: selection.endDate })} /></View>
      <View style={{ flex: 1, minWidth: 130 }}><Field label="Return · YYYY-MM-DD" value={selection.endDate ?? selection.startDate ?? ""} editable={!disabled} autoCorrect={false} maxLength={10} onChangeText={v => onChange({ startDate: selection.startDate, endDate: v })} /></View>
    </Row>{rangeError ? <ErrorNotice message={rangeError} /> : null}<Button secondary title="Clear dates" disabled={disabled} onPress={() => onChange({ startDate: null, endDate: null })} /></> : null}
  </View>;
}

export function BookingNote({ value, onChange, disabled = false }: { value: string; onChange: (text: string) => void; disabled?: boolean }) {
  const c = useColors(); const [height, setHeight] = useState(76);
  return <View style={{ gap: 6 }}>
    <Text style={{ color: c.ink, fontWeight: "600" }}>Message to the owner (optional)</Text>
    <TextInput accessibilityLabel="Message to the owner, optional, 1000 characters maximum" multiline editable={!disabled} value={value} onChangeText={onChange} maxLength={1000} placeholder="A short note about your rental" placeholderTextColor={c.muted} onContentSizeChange={event => setHeight(Math.min(180, Math.max(76, event.nativeEvent.contentSize.height + 20)))} style={{ height, padding: 14, borderRadius: 14, borderWidth: 1, borderColor: c.line, backgroundColor: c.field, color: c.ink, fontSize: 16, textAlignVertical: "top" }} />
    <Body muted>{value.length}/1000 · Fictional demo accounts: do not enter personal information.</Body>
  </View>;
}
function Choice({ label, detail, checked, disabled, onPress }: { label: string; detail?: string; checked: boolean; disabled?: boolean; onPress: () => void }) {
  const c = useColors();
  return <Pressable accessibilityRole="radio" accessibilityLabel={detail ? `${label}. ${detail}` : label} accessibilityState={{ checked, disabled: Boolean(disabled) }} disabled={disabled} onPress={onPress} style={{ flex: 1, minWidth: 140, minHeight: 56, padding: 12, borderRadius: 14, borderWidth: checked ? 2 : 1, borderColor: checked ? c.ink : c.line, opacity: disabled ? 0.5 : 1 }}>
    <Text style={{ color: c.ink, fontWeight: "700", fontSize: 16 }}>{checked ? "● " : "○ "}{label}</Text>{detail ? <Body muted>{detail}</Body> : null}
  </Pressable>;
}
/** The test number lives only in this field's component state: never in the draft, storage, request body or logs. */
export function SwishTestNumber({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const c = useColors(); const invalid = value.length > 0 && !validSwishTestNumber(value);
  return <View style={{ gap: 6 }}>
    <Text nativeID="swish-test-number-label" style={{ color: c.ink, fontWeight: "600" }}>Swish test number</Text>
    <TextInput accessibilityLabel="Swish test number, digits only" value={value} editable={!disabled} onChangeText={t => onChange(digitsOnly(t))} keyboardType="number-pad" inputMode="numeric" maxLength={11} autoComplete="off" autoCorrect={false} importantForAutofill="no" textContentType="none" placeholder="0701234567" placeholderTextColor={c.muted} style={{ minHeight: 48, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: invalid ? c.error : c.line, backgroundColor: c.field, color: c.ink, fontSize: 18, letterSpacing: 1 }} />
    <Body muted>{invalid ? "Use 07 and 8 digits, or 467 and 8 digits." : "Test format only, e.g. 0701234567. Not sent or saved."}</Body>
  </View>;
}
export function PaymentChoices({ draft, quote, onChange, phone, onPhone, disabled = false }: { draft: RequestDraft; quote: BookingQuote | null; onChange: (patch: Partial<RequestDraft>) => void; phone: string; onPhone: (v: string) => void; disabled?: boolean }) {
  const c = useColors(); const wallet = walletOption(quote); const off = disabled || !quote;
  return <View style={{ gap: 14 }}>
    <BookingNote value={draft.note} onChange={note => onChange({ note })} disabled={disabled} />
    <Text accessibilityRole="header" style={{ color: c.ink, fontWeight: "700", fontSize: 17 }}>Pay with</Text>
    {quote ? null : <Body muted>The wallet and price must load successfully before payment can be chosen.</Body>}
    <View accessibilityRole="radiogroup" style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
      <Choice label="Swish" detail="Test payment on the payment page" checked={draft.method === "swish"} disabled={off} onPress={() => onChange(methodPatch("swish"))} />
      {wallet.visible ? <Choice label="Wallet" detail={`Balance ${money(quote!.projectedWalletOre)}`} checked={draft.method === "wallet"} disabled={off || !wallet.enabled} onPress={() => onChange(methodPatch("wallet"))} /> : null}
    </View>
    {wallet.reason ? <Body muted>{wallet.reason}</Body> : null}
    {quote?.original && wallet.visible ? <Body muted>Wallet includes the original request's wallet refund. Original-source Swish refunds are not wallet funds.</Body> : null}
    {draft.method === "swish" ? <>
      <SwishTestNumber value={phone} onChange={onPhone} disabled={disabled} />
      <Text accessibilityRole="header" style={{ color: c.ink, fontWeight: "700" }}>If declined or expired</Text>
      {([ ["original", "Refund Swish to original source (simulated)"], ["wallet", "Return the funding to my demo wallet"] ] as const).map(([value, label]) => <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: draft.refundPreference === value, disabled }} disabled={disabled} onPress={() => onChange({ refundPreference: value })} style={{ minHeight: 48, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: draft.refundPreference === value ? c.ink : c.line }}><Body>{draft.refundPreference === value ? "● " : "○ "}{label}</Body></Pressable>)}
    </> : draft.method === "wallet" ? <Body>Paid in full from the demo wallet. A decline or expiry restores it.</Body> : null}
  </View>;
}

export function BookingStatusCard({ booking, renter = true }: { booking: Booking; renter?: boolean }) {
  const c = useColors(); const paid = funded(booking); const awaiting = booking.status === "pending_approval" && paid;
  return <Card style={awaiting ? { backgroundColor: "#fff5cf", borderColor: "#e6cf88" } : paid ? { borderColor: c.success } : undefined}>
    <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={{ color: awaiting ? "#604609" : c.ink, fontSize: 18, fontWeight: "700" }}>{renter ? bookingLabel(booking) : booking.status.replaceAll("_", " ")}</Text>
    <Text style={{ color: awaiting ? "#604609" : c.muted }}>{booking.status === "pending_approval" ? "Not booked until the owner approves." : booking.status === "confirmed" && paid ? "The owner approved this paid request. Dates are confirmed." : "Only owner approval reserves dates."}</Text>
  </Card>;
}

export function CheckoutModal(p: { visible: boolean; title: string; draft: RequestDraft; quote: BookingQuote | null; quoteError: string | null; quoteLoading: boolean; reviewed: boolean; state: BookingState; replacement?: boolean; onChange: (patch: Partial<RequestDraft>) => void; onReview: () => void; onSubmit: () => void; onMintChallenge: () => void; onClose: () => void; onViewRequest: (id: string) => void }) {
  const c = useColors(); const titleRef = useRef<ElementRef<typeof Text>>(null); const close = useRef(p.onClose); close.current = p.onClose;
  const b = p.state.booking; const saved = p.state.saved; const frozen = saved?.phase === "frozen" || saved?.phase === "settled";
  const [phone, setPhone] = useState(""); const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (frozen || !p.visible) setPhone(""); }, [frozen, p.visible]);
  const [keep, setKeep] = useState(false); const success = funded(b); const receiptKey = success ? b!.id : null;
  useEffect(() => { setKeep(false); }, [receiptKey, p.visible]);
  useEffect(() => { if (!p.visible || !receiptKey || keep) return; const timer = setTimeout(() => close.current(), 30_000); return () => clearTimeout(timer); }, [receiptKey, p.visible, keep]);
  const source = frozen && saved ? saved.source : p.draft;
  const total = b?.totalOre ?? (frozen ? saved?.quotedTotalOre : p.quote?.totalOre);
  const dateValid = !bookingRangeErrorForSummary(source);
  const pending = frozen && !terminal(b);
  const ordinaryWaiting = pending && b?.status === "pending_payment" && b.paymentStatus !== "unknown";
  const qrGate = pending && needsChallenge(b ?? null); const ch = qrGate ? p.state.challenge : null;
  const expired = Boolean(ch && Date.parse(ch.expiresAt) <= now);
  useEffect(() => { if (!ch) return; const t = setInterval(() => setNow(Date.now()), 5_000); return () => clearInterval(t); }, [ch]);
  const swishPay = p.draft.method === "swish"; const methodReady = p.draft.method === "wallet" ? p.quote?.swishAmountOre === 0 : swishPay && validSwishTestNumber(phone) && p.quote?.walletAppliedOre === 0;
  return <Modal visible={p.visible} animationType="none" onRequestClose={p.onClose} onShow={() => { if (Platform.OS === "web") { titleRef.current?.focus(); return; } const handle = findNodeHandle(titleRef.current); if (handle) AccessibilityInfo.setAccessibilityFocus(handle); }} presentationStyle="fullScreen">
    <SafeAreaView style={{ flex: 1, backgroundColor: c.paper }} accessibilityViewIsModal>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 18, paddingBottom: 40 }}>
          <View style={styles.monthRow}><Text ref={titleRef} accessible accessibilityRole="header" style={{ flex: 1, color: c.ink, fontSize: 27, fontWeight: "800" }}>{success ? "Payment received" : frozen ? "Payment details" : p.replacement ? "Review replacement" : "Choose payment"}</Text><Button secondary title="Close" onPress={p.onClose} /></View>
          {success ? <Card style={{ borderColor: c.success, backgroundColor: "#e4f3e8" }}><Text accessibilityLiveRegion="polite" style={{ color: "#205c38", fontWeight: "800", fontSize: 24 }}>✓ Test payment verified</Text><Text style={{ color: "#205c38" }}>{b!.status === "confirmed" ? "Booking confirmed by the owner." : "Request sent. The owner has 24 hours to approve."}</Text></Card> : null}
          {b?.status === "pending_approval" ? <BookingStatusCard booking={b} /> : null}
          {qrGate ? <Card>
            <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={{ color: c.ink, fontSize: 19, fontWeight: "800" }}>Pay {money(b!.swishAmountOre)} on the payment page</Text>
            <Body>On this phone, tap Open payment simulator. On another device, scan the code. This screen updates by itself once the server confirms.</Body>
            {ch && !expired ? <><Button title="Open payment simulator" onPress={() => { void Linking.openURL(ch.url).catch(() => undefined); }} />
              <QrCode value={ch.url} label={`QR code for the ${money(ch.amountOre)} test payment page`} />
              <Body muted>Link valid until {new Date(ch.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. It opens a demo page; nothing is paid until you choose there.</Body></>
            : <><Body muted>{expired ? "The payment link expired. The request is still unpaid." : p.state.challengeBusy ? "Creating payment link…" : "No payment link is shown yet."}</Body>
              <Button title={expired ? "Get a new payment link" : "Get payment link"} loading={p.state.challengeBusy} disabled={p.state.busy} onPress={p.onMintChallenge} /></>}
            {p.state.challengeError ? <ErrorNotice message={p.state.challengeError} /> : null}
          </Card> : null}
          {pending ? <><Body>{qrGate ? "Waiting for the payment page. Status is read from the server." : ordinaryWaiting ? "Waiting for payment confirmation." : p.state.busy ? "Checking safely…" : "Payment outcome unknown"}</Body>{!ordinaryWaiting ? <Body muted>The exact request is saved. No new payment will be created. Closing does not cancel or repeat it.</Body> : null}</> : null}
          {b?.status === "payment_failed" ? <ErrorNotice message="The test payment failed. The request was not sent to the owner. The original request, if replaced, stays withdrawn." /> : null}
          {b && terminal(b) && !success && b.status !== "payment_failed" ? <Body>{bookingLabel(b)}. No new payment will be submitted.</Body> : null}
          <Card><Body>{p.title}</Body>{dateValid ? <Body>{formatCheckoutRange(source.startDate, source.endDate, inclusiveDays(source.startDate, source.endDate))}</Body> : null}{total !== null && total !== undefined ? <Text style={{ color: c.ink, fontSize: 28, fontWeight: "800" }}>{money(total)}</Text> : <Body muted>Quote unavailable</Body>}</Card>
          <Body muted>Demo only · Swish test simulator. No real money moves. Do not use your real Swish app.</Body>
          {p.replacement && !frozen ? <Body>{REPLACEMENT_WARNING}</Body> : null}
          {!frozen ? <PaymentChoices draft={p.draft} quote={p.quote} onChange={p.onChange} phone={phone} onPhone={setPhone} disabled={p.state.busy || p.quoteLoading} /> : null}
          {b ? <><Body>Wallet used: {money(b.walletAppliedOre)} · Swish test: {money(b.swishAmountOre)}</Body>{b.walletReturnedOre > 0 ? <Body>Restored to demo wallet: {money(b.walletReturnedOre)}</Body> : null}{(b.originalRefundOre ?? 0) > 0 ? <Body>Original-source refund (simulated): {money(b.originalRefundOre!)}</Body> : null}</> : null}
          {p.state.error ? <ErrorNotice message={p.state.error} /> : null}{!frozen && p.quoteError ? <ErrorNotice message={p.quoteError} /> : null}
          {p.quoteLoading ? <Loading label="Refreshing price and wallet…" /> : null}
          {!frozen ? <>{p.reviewed && p.quote ? <><Body>Reviewed total: {money(p.quote.totalOre)}. Wallet {money(p.quote.walletAppliedOre)}, Swish test {money(p.quote.swishAmountOre)}.</Body><Button title={`${p.replacement ? "Replace and pay" : "Pay"} with ${swishPay ? "Swish" : "wallet"} · ${money(p.quote.totalOre)}`} loading={p.state.busy} disabled={!p.state.loaded || p.quoteLoading || Boolean(p.quoteError) || !methodReady} onPress={p.onSubmit} />{swishPay && !validSwishTestNumber(phone) ? <Body muted>Enter a valid Swish test number to continue.</Body> : null}</> : <><Button title={p.replacement ? "Review fresh replacement quote" : "Review payment"} disabled={!p.state.loaded || p.state.busy || p.quoteLoading || !p.draft.method} onPress={p.onReview} />{!p.draft.method ? <Body muted>Choose Swish or wallet first.</Body> : null}</>}</> : pending ? <Button secondary title={saved?.bookingId ? "Check payment status" : "Retry exact saved request"} loading={p.state.busy} onPress={p.onSubmit} /> : null}
          {success ? <><Body muted>{keep ? "This window will stay open." : "This verified receipt closes after 30 seconds."}</Body>{!keep ? <Button secondary title="Keep open" onPress={() => setKeep(true)} /> : null}</> : null}
          {b ? <Button secondary title="View request details" onPress={() => p.onViewRequest(b.id)} /> : null}
          {terminal(b) ? <Button title={p.replacement ? "Close receipt" : "Close · choose new dates"} onPress={p.onClose} /> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}
function bookingRangeErrorForSummary(d: RequestDraft) { return !calendarDateSchema.safeParse(d.startDate).success || !calendarDateSchema.safeParse(d.endDate).success; }
const styles = StyleSheet.create({ monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }, monthButton: { width: 48, minHeight: 48, justifyContent: "center", alignItems: "center" }, week: { flexDirection: "row", gap: 2 }, day: { flex: 1, minHeight: 44, textAlign: "center", textAlignVertical: "center" } });
