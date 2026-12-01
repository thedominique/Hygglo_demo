"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { walletResponseSchema, walletPayoutSchema, type WalletResponse } from "@demo/contracts";
import { marketRequest, MarketApiError } from "../lib/market-client";
import { useSession } from "./session-provider";
import { Price } from "./currency-price";
import { formatOre } from "../lib/booking-ui";
import styles from "./wallet-panel.module.css";
import { InfoTip } from "./info-tip";

const pending = (status: string) => ["CREATING", "CREATED", "UNKNOWN"].includes(status);
const kinds: Record<string, string> = {
  booking_reserve: "Balance used for rental request", booking_release: "Unfunded request balance returned",
  booking_refund: "Funded rental returned to balance", booking_income: "Rental earnings (net of owner fee)",
  payout_reserve: "Reserved for MSS test withdrawal", payout_release: "Failed test withdrawal returned",
};
/** What the account overview may show: never a balance while loading or after a failed first load. */
export type WalletSummary = { status: "loading" | "error" | "ready"; balanceOre: number | null };

export function WalletPanel({ refreshTick = 0, pendingEarningsOre = 0, id, onWalletChange }: { refreshTick?: number; pendingEarningsOre?: number; id?: string; onWalletChange?: (summary: WalletSummary) => void }) {
  const { user } = useSession();
  const [snapshot, setSnapshot] = useState<{ userId: string; wallet: WalletResponse } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const retry = useRef<{ requestId: string; amountOre: number } | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const currentUser = useRef(user?.id);
  currentUser.current = user?.id;
  const wallet = snapshot?.userId === user?.id ? snapshot?.wallet : null;
  const notify = useRef(onWalletChange);
  notify.current = onWalletChange;
  const summaryStatus = wallet ? "ready" : error ? "error" : "loading";
  const summaryBalance = wallet ? wallet.balanceOre : null;
  useEffect(() => { notify.current?.({ status: summaryStatus, balanceOre: summaryBalance }); }, [summaryStatus, summaryBalance]);
  const refresh = useCallback(async () => {
    const userId = user?.id; const signal = lifetime.current?.signal;
    if (!userId || !signal || signal.aborted) return;
    try {
      let next = walletResponseSchema.parse(await marketRequest("/wallet", { signal }));
      const unfinished = next.payouts.filter((p) => pending(p.status));
      if (unfinished.length) {
        await Promise.all(unfinished.slice(0, 10).map((p) => marketRequest(`/wallet/payouts/${p.id}`, { signal }).catch(() => undefined)));
        next = walletResponseSchema.parse(await marketRequest("/wallet", { signal }));
      }
      if (signal.aborted || currentUser.current !== userId) return;
      if (retry.current && next.payouts.some((p) => p.requestId === retry.current?.requestId)) retry.current = null;
      setSnapshot({ userId, wallet: next }); setError(null);
    } catch (err) { if (!signal.aborted && currentUser.current === userId) setError(err instanceof Error ? err.message : "Demo wallet could not be loaded."); }
  }, [user?.id]);
  useEffect(() => {
    lifetime.current?.abort(); lifetime.current = new AbortController();
    retry.current = null; setSnapshot(null); setError(null); setBusy(false); setAmount("");
    void refresh();
    const update = () => { if (document.visibilityState === "visible") void refresh(); };
    const interval = setInterval(update, 15_000);
    window.addEventListener("demo-wallet-change", update);
    document.addEventListener("visibilitychange", update);
    return () => { lifetime.current?.abort(); clearInterval(interval); window.removeEventListener("demo-wallet-change", update); document.removeEventListener("visibilitychange", update); };
  }, [refresh]);
  useEffect(() => { void refresh(); }, [refreshTick, refresh]);
  const withdraw = async (event: FormEvent) => {
    event.preventDefault();
    if (!wallet || !user || busy) return;
    const amountOre = Math.round(Number(amount) * 100);
    if (!retry.current && (!/^\d+(?:\.\d{1,2})?$/.test(amount) || !Number.isSafeInteger(amountOre) || amountOre < 1 || amountOre > Math.min(wallet.balanceOre, wallet.maxPayoutOre))) {
      setError("Enter an amount above 0 within your available balance and the 1,000 SEK test limit."); return;
    }
    const userId = user.id; const signal = lifetime.current!.signal;
    const input = retry.current ?? { amountOre, requestId: crypto.randomUUID() };
    retry.current = input; setBusy(true); setError(null);
    try {
      walletPayoutSchema.parse(await marketRequest("/wallet/payouts", { method: "POST", body: JSON.stringify(input), signal }));
      if (signal.aborted || currentUser.current !== userId) return;
      retry.current = null; setAmount("");
      window.dispatchEvent(new Event("demo-wallet-change"));
      await refresh();
    } catch (err) {
      if (err instanceof MarketApiError && [400, 401, 403, 409].includes(err.status)) retry.current = null;
      if (!signal.aborted && currentUser.current === userId) setError(`${err instanceof Error ? err.message : "Test withdrawal response was interrupted."}${retry.current ? " Use Check withdrawal to safely retry the same request." : ""}`);
    } finally { if (!signal.aborted && currentUser.current === userId) setBusy(false); }
  };
  if (!user) return null;
  const unfinished = wallet ? wallet.payouts.filter((p) => pending(p.status)).length : 0;
  return <section id={id} className={styles.panel} aria-labelledby="wallet-heading" tabIndex={-1}>
    <div className={styles.heading}><div className={styles.title}><h2 id="wallet-heading">Demo wallet</h2><InfoTip label="How the demo wallet works">Fictional credits for checkout, no real money. Refunds are simulated: the Swish part returns to its source, the wallet part here, unless you chose wallet credit. Earnings arrive after you complete the rental. Shared demo account: enter no personal or bank details.</InfoTip></div><button type="button" className="hd-btn hd-btn--outline hd-btn--sm" onClick={() => void refresh()} disabled={busy}>Refresh</button></div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {!wallet ? (error ? <p className={styles.muted}>Demo balance unavailable right now. Use Refresh to try again.</p> : <p role="status" className={styles.muted}>Loading demo balance…</p>) : <>
      <dl className={styles.figures}>
        <div className={styles.figure}><dt>Available balance</dt><dd><Price amountSek={wallet.balanceOre / 100} />{wallet.balanceOre === 0 ? <small>Balances start at zero.</small> : null}</dd></div>
        {pendingEarningsOre > 0 && <div className={styles.figure}><dt>Pending owner earnings</dt><dd>{formatOre(pendingEarningsOre)} <small>Not withdrawable yet.</small></dd></div>}
        {unfinished > 0 && <div className={styles.figure}><dt>Withdrawals being verified</dt><dd>{unfinished} <small>Stay reserved until verified.</small></dd></div>}
      </dl>
      <details className={styles.more} open={withdrawOpen || Boolean(retry.current)} onToggle={(event) => setWithdrawOpen(event.currentTarget.open)}>
        <summary>Optional Swish test withdrawal</summary>
        <p>Test withdrawals go only to the Merchant Swish Simulator (MSS), to a fixed test recipient. Maximum {formatOre(wallet.maxPayoutOre)} each. Only the available balance can be withdrawn, not pending earnings. Pending or unknown withdrawals stay reserved until verified.</p>
        {wallet.payoutAvailable ? <form onSubmit={withdraw} className={styles.form}>
          <label className="hd-field"><span className="hd-field__label">Test amount (SEK)</span><input className="hd-input" inputMode="decimal" type="text" value={amount} disabled={busy || Boolean(retry.current)} onChange={(event) => setAmount(event.target.value)} placeholder="100.00" /></label>
          <button type="submit" className="hd-btn hd-btn--secondary" disabled={busy || (!retry.current && wallet.balanceOre === 0)}>{busy ? "Checking MSS…" : retry.current ? "Check withdrawal" : "Withdraw via MSS test"}</button>
        </form> : <p>MSS test withdrawals are currently unavailable.</p>}
      </details>
      <details className={styles.more}>
        <summary>Balance history <span className={styles.count}>({wallet.entries.length + wallet.payouts.length})</span></summary>
        {wallet.payouts.length > 0 && <><h3>Test withdrawals</h3><ul className={styles.history}>{wallet.payouts.map((p) => <li key={p.id}><span>{formatOre(p.amountOre)} <small>{new Date(p.createdAt).toLocaleDateString()}</small></span><strong>{p.status}{pending(p.status) ? " · reserved" : ""}</strong></li>)}</ul></>}
        <h3>Balance activity</h3>
        {wallet.entries.length === 0 ? <p>No balance activity yet. Balances start at zero.</p> : <ul className={styles.history}>{wallet.entries.map((entry) => <li key={entry.id}><span>{kinds[entry.kind] ?? entry.kind}<small>{new Date(entry.createdAt).toLocaleString()}</small></span><strong>{entry.amountOre > 0 ? "+" : ""}{formatOre(entry.amountOre)}</strong></li>)}</ul>}
        <small className={styles.muted}>Latest 100 entries and withdrawals shown. Nothing is deleted from the ledger.</small>
      </details>
    </>}
  </section>;
}
