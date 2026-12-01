import React, { useEffect, useMemo, useRef, useState } from "react";
import { Modal, TextInput, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { randomUUID } from "expo-crypto";
import { walletPayoutSchema, walletResponseSchema } from "@demo/contracts";
import { useApp } from "../state/AppContext";
import { useColors } from "../theme";
import { marketRequest } from "../lib/market";
import { AccountPayout, payoutPending, type PayoutIntent } from "../lib/account-payout";
import { accountError, ledgerKinds, oreLabel, parseAmountOre } from "../lib/account";
import { Actions, Button, Card, Copy, s, useAccountResource } from "./account-ui";

export function AccountWallet({ userId, pendingOre }: { userId: string; pendingOre: number | null }) {
  const { user, sessionLoading, revision, invalidate } = useApp();
  const c = useColors();
  const wallet = useAccountResource(userId, "/wallet", raw => walletResponseSchema.parse(raw), revision);
  const controller = useMemo(() => new AccountPayout(userId, AsyncStorage, marketRequest, randomUUID), [userId]);
  const [intent, setIntent] = useState<PayoutIntent | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState(false);
  const [amount, setAmount] = useState("");
  const [review, setReview] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const inFlight = useRef(false);
  const ctl = useRef<AbortController | null>(null);
  const live = useRef({ id: user?.id, loading: sessionLoading }); live.current = { id: user?.id, loading: sessionLoading };
  const alive = () => !!ctl.current && !ctl.current.signal.aborted && live.current.id === userId && !live.current.loading;
  useEffect(() => {
    const lifetime = new AbortController(); ctl.current = lifetime;
    controller.restore().then(saved => { if (!lifetime.signal.aborted) { setIntent(saved); setStorageReady(true); } }).catch(() => { if (!lifetime.signal.aborted) setError("Saved withdrawal could not be loaded. Test withdrawals are blocked to avoid creating a duplicate. Reopen your account to try again."); });
    return () => lifetime.abort();
  }, [controller]);
  useEffect(() => {
    if (!wallet.data || !storageReady) return;
    controller.reconcile(wallet.data, ctl.current?.signal).then(() => { if (alive()) setIntent(controller.current); }).catch(() => { if (alive()) setError("The withdrawal record could not be updated on this device. Keep checking the same request; do not start another."); });
  }, [wallet.data, storageReady, controller]);
  const unfinished = wallet.data?.payouts.filter(p => payoutPending(p.status)) ?? [];
  const check = async (payoutId?: string) => {
    if (inFlight.current || !alive() || !ctl.current || !wallet.data || !storageReady) return;
    const signal = ctl.current.signal;
    inFlight.current = true; setBusy(true); setError(null); setNotice(null);
    try {
      let payout;
      if (payoutId) payout = walletPayoutSchema.parse(await marketRequest(`/wallet/payouts/${payoutId}`, { expectedUserId: userId, signal }));
      else {
        const saved = controller.current;
        if (!saved) throw new Error("Review a test amount first.");
        payout = await controller.submit(signal, wallet.data.payouts.find(p => p.requestId === saved.requestId));
      }
      if (!alive()) return;
      setIntent(controller.current);
      setNotice(`MSS test withdrawal: ${payout.status}.${payoutPending(payout.status) ? " Amount stays reserved until verified. Check again to get its status." : " No real money moved."}`);
      setAmount(""); invalidate();
    } catch (failure) { if (alive()) { setIntent(controller.current); setError(`${accountError(failure)} The outcome may be unknown. Use Check withdrawal to reuse the same request safely.`); } }
    finally { inFlight.current = false; if (alive()) setBusy(false); }
  };
  const start = async () => {
    const approvedAmount = review;
    if (inFlight.current || approvedAmount === null || !alive() || !wallet.data || !storageReady || !ctl.current) return;
    // Recheck balance and test cap against the still-visible authoritative quote before submission.
    if (approvedAmount > Math.min(wallet.data.balanceOre, wallet.data.maxPayoutOre) || unfinished.length) { setReview(null); setError("Your available balance or withdrawal status changed. Refresh and review again."); return; }
    inFlight.current = true; setBusy(true); setReview(null); setError(null); setNotice(null);
    try {
      await controller.prepare(approvedAmount);
      if (!alive()) return;
      setIntent(controller.current);
      const payout = await controller.submit(ctl.current.signal);
      if (!alive()) return;
      setIntent(controller.current); setAmount("");
      setNotice(`MSS test withdrawal: ${payout.status}.${payoutPending(payout.status) ? " Reserved until verified. Use Check withdrawal." : " No real money moved."}`); invalidate();
    } catch (failure) { if (alive()) { setIntent(controller.current); setError(`${accountError(failure)}${controller.current ? " Use Check withdrawal; the same request is saved on this device." : " No new withdrawal was sent without a saved request."}`); } }
    finally { inFlight.current = false; if (alive()) setBusy(false); }
  };
  const openReview = () => {
    const amountOre = parseAmountOre(amount);
    if (!wallet.data || amountOre === null || amountOre > Math.min(wallet.data.balanceOre, wallet.data.maxPayoutOre)) { setError("Enter an explicit amount above zero, within your available balance and the 1,000 SEK test limit (at most two decimals)."); return; }
    setError(null); setReview(amountOre);
  };
  return <Card title="Demo wallet">
    {wallet.loading ? <Copy>Loading demo balance…</Copy> : wallet.error ? <Copy error>{wallet.error}</Copy> : wallet.data && <>
      <Copy strong>Available · {oreLabel(wallet.data.balanceOre)}</Copy>
      {pendingOre !== null && pendingOre > 0 && <Copy>Pending owner earnings · {oreLabel(pendingOre)}. Not available until you explicitly complete the demo rental.</Copy>}
      <Copy small>Fictional credits only. Owner earnings stay pending until completion. Original-payment refunds are simulated; only the wallet contribution is restored here unless wallet credit was chosen.</Copy>
    </>}
    <Actions><Button quiet label="Refresh wallet" disabled={wallet.loading || busy} onPress={wallet.refresh} /><Button quiet label={history ? "Hide balance history" : "Balance history"} onPress={() => setHistory(value => !value)} /><Button quiet label={expanded ? "Hide test withdrawal" : "Optional MSS test withdrawal"} onPress={() => setExpanded(value => !value)} /></Actions>
    {error && <Copy error>{error}</Copy>}{notice && <Copy>{notice}</Copy>}
    {history && wallet.data && <>
      <Copy strong>Balance activity</Copy>
      {!wallet.data.entries.length ? <Copy>No activity yet. Balances start at zero.</Copy> : wallet.data.entries.map(entry => <View key={entry.id} style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 10, gap: 4 }}><Copy strong>{entry.amountOre > 0 ? "+" : ""}{oreLabel(entry.amountOre)}</Copy><Copy small>{ledgerKinds[entry.kind] ?? "Demo balance adjustment"} · {new Date(entry.createdAt).toLocaleString()}</Copy></View>)}
      {wallet.data.payouts.map(payout => <View key={payout.id} style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 10, gap: 6 }}><Copy>{oreLabel(payout.amountOre)} · MSS {payout.status}{payoutPending(payout.status) ? " · reserved" : ""}</Copy><Copy small>{new Date(payout.createdAt).toLocaleString()}</Copy>{payoutPending(payout.status) && <Button quiet label="Check withdrawal status" disabled={busy} onPress={() => { void check(payout.id); }} />}</View>)}
      <Copy small>Latest 100 entries and test withdrawals. Nothing is removed from the ledger.</Copy>
    </>}
    {(expanded || intent) && <>
      <Copy strong>Merchant Swish Simulator only</Copy><Copy small>Fixed fictional test recipient. No real money, bank details or Swish app. Review an explicit amount before sending. Unknown withdrawals stay reserved until verified.</Copy>
      {intent ? <><Copy>Saved request · {oreLabel(intent.amountOre)}. Check this same withdrawal before starting another.</Copy><Button label={busy ? "Checking…" : "Check withdrawal"} disabled={busy || !storageReady || wallet.loading} onPress={() => { void check(); }} /></> : unfinished.length ? <>{unfinished.map(payout => <Button key={payout.id} quiet label={`Check ${oreLabel(payout.amountOre)} withdrawal`} disabled={busy || wallet.loading} onPress={() => { void check(payout.id); }} />)}<Copy small>Resolve existing withdrawals before creating another.</Copy></> : wallet.data?.payoutAvailable ? <>
        <Copy small>Test amount in SEK · maximum {oreLabel(Math.min(wallet.data.balanceOre, wallet.data.maxPayoutOre))}</Copy>
        <TextInput accessibilityLabel="MSS test withdrawal amount in SEK" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="Enter amount" placeholderTextColor={c.muted} editable={!busy && storageReady} style={[s.input, { color: c.ink, backgroundColor: c.field, borderColor: c.line }]} />
        <Button label="Review test withdrawal" disabled={busy || !storageReady || wallet.loading || wallet.data.balanceOre === 0} onPress={openReview} />
      </> : <Copy>MSS test withdrawals are unavailable.</Copy>}
    </>}
    <Modal transparent visible={review !== null} animationType="fade" onRequestClose={() => { if (!busy) setReview(null); }}>
      <View style={{ flex: 1, justifyContent: "center", backgroundColor: "rgba(0,0,0,0.5)", padding: 24 }}><Card title="Review test withdrawal"><Copy strong>{oreLabel(review ?? 0)}</Copy><Copy>This amount will be reserved from your demo balance and sent to the fixed Merchant Swish Simulator recipient. No real money moves.</Copy><Actions><Button quiet label="Cancel" disabled={busy} onPress={() => setReview(null)} /><Button label="Confirm MSS test withdrawal" disabled={busy} onPress={() => { void start(); }} /></Actions></Card></View>
    </Modal>
  </Card>;
}
