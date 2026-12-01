"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { SwishConfig, SwishKind, SwishScenario, SwishTransaction } from "@demo/contracts";
import { createTransaction, fetchConfig, getTransaction } from "../lib/swish-client";
import { formatOre, parseSekToOre } from "../lib/swish-amount";
import { isPending, pollUntilSettled, rememberTransaction } from "../lib/swish-poll";
import { InfoTip } from "./info-tip";
import { ActionButton } from "./ui";

type Notice = { tone: "info" | "error"; text: string } | null;

const KIND_LABEL: Record<SwishKind, string> = { payment: "Incoming payment", payout: "Outgoing payout" };

function statusText(tx: SwishTransaction): string {
  if (tx.status === "PAID") return tx.kind === "payment" ? "PAID (simulated) — test environment, no real money moved" : "PAID OUT (simulated) — test environment, no real money moved";
  if (tx.status === "UNKNOWN") return "UNKNOWN — the outcome could not be confirmed; this is not a success";
  return tx.status;
}

export function SwishLab() {
  const [config, setConfig] = useState<SwishConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [kind, setKind] = useState<SwishKind>("payment");
  const [scenario, setScenario] = useState<SwishScenario>("success");
  const [amount, setAmount] = useState("10");
  const [amountError, setAmountError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [checking, setChecking] = useState(false);
  const [current, setCurrent] = useState<SwishTransaction | null>(null);
  const [history, setHistory] = useState<SwishTransaction[]>([]);
  const [notice, setNotice] = useState<Notice>(null);
  const [pollNote, setPollNote] = useState<string | null>(null);
  // An ambiguous failure keeps its requestId so a retry cannot start a second transfer.
  const [pendingRequest, setPendingRequest] = useState<{ requestId: string; kind: SwishKind; scenario: SwishScenario; amountOre: number } | null>(null);
  const pollAbort = useRef<AbortController | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchConfig(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setConfig(result.value);
      else setConfigError(result.message);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => () => pollAbort.current?.abort(), []);

  const record = useCallback((tx: SwishTransaction) => {
    setCurrent((prev) => (prev === null || prev.id === tx.id ? tx : prev));
    setHistory((prev) => rememberTransaction(prev, tx));
  }, []);

  const startPolling = useCallback((initial: SwishTransaction) => {
    pollAbort.current?.abort();
    if (!isPending(initial.status)) { setPollNote(null); return; }
    const controller = new AbortController();
    pollAbort.current = controller;
    setPollNote("Waiting for the final status. Checking every few seconds for up to 60 seconds.");
    pollUntilSettled({
      initial, signal: controller.signal, onUpdate: record,
      fetchTx: async (id, signal) => { const r = await getTransaction(id, signal); return r.ok ? r.value : null; },
    }).then((outcome) => {
      if (outcome.state === "aborted") return;
      setPollNote(outcome.state === "timeout" ? "Still not final after 60 seconds. Use “Check status” to look again; nothing is assumed to have succeeded." : null);
    });
  }, [record]);

  const available = config?.available === true;
  const locked = creating || pendingRequest !== null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current || !available) return;
    let request = pendingRequest;
    if (!request) {
      const parsed = parseSekToOre(amount);
      if (!parsed.ok) { setAmountError(parsed.error); return; }
      request = { requestId: crypto.randomUUID(), kind, scenario, amountOre: parsed.ore };
    }
    setAmountError(null);
    busy.current = true;
    setCreating(true);
    setNotice({ tone: "info", text: "Creating the test transaction…" });
    const result = await createTransaction({ requestId: request.requestId, kind: request.kind, amountOre: request.amountOre, scenario: request.scenario });
    busy.current = false;
    setCreating(false);
    if (result.ok) {
      setPendingRequest(null);
      setCurrent(result.value);
      setHistory((prev) => rememberTransaction(prev, result.value));
      setNotice(null);
      startPolling(result.value);
    } else if (result.ambiguous) {
      setPendingRequest(request);
      setNotice({ tone: "error", text: `${result.message} Retrying reuses the same request id, so it cannot create a second transfer.` });
    } else {
      setPendingRequest(null);
      setNotice({ tone: "error", text: `${result.message} (${result.code})` });
    }
  }

  async function checkStatus() {
    if (!current || checking) return;
    setChecking(true);
    const result = await getTransaction(current.id);
    setChecking(false);
    if (result.ok) { record(result.value); setNotice(null); startPolling(result.value); }
    else setNotice({ tone: "error", text: `Status check failed: ${result.message} (${result.code})` });
  }

  return (
    <main id="main-content" className="wrap swish-page">
      <a className="text-link" href="/">← Back to the catalogue</a>
      <div className="swish-banner" role="note"><strong>Swish test environment · No real money</strong></div>
      <h1 className="swish-title">Swish test lab <InfoTip label="About the Swish test lab">Merchant Swish Simulator only: no real Swish, phone numbers, identities or BankID.</InfoTip></h1>
      <p className="swish-lead">Create a simulated incoming payment or outgoing payout. “PAID” means simulated paid, never real money. <InfoTip label="About test aliases">Fixed official test aliases are used; enter nothing personal.</InfoTip></p>

      {configError && <div className="state-panel" role="alert"><p className="state-kicker">Test lab unavailable</p><h3>The Swish test service can’t be reached.</h3><p>{configError} Creating transactions is disabled.</p></div>}
      {!config && !configError && <p className="filter-notice" role="status">Checking test lab availability…</p>}
      {config && !config.available && <div className="state-panel" role="alert"><p className="state-kicker">Test lab unavailable</p><h3>Test transactions are switched off.</h3><p>{config.reason ?? "The backend reports that Swish testing is not available."}</p></div>}

      <form className="swish-form" onSubmit={submit} aria-label="Create a Swish test transaction" aria-busy={creating}>
        <div role="group" aria-label="Transaction type" className="swish-tabs">
          {(["payment", "payout"] as const).map((value) => (
            <button key={value} type="button" className="swish-tab" aria-pressed={kind === value} disabled={locked} onClick={() => setKind(value)}>{KIND_LABEL[value]}</button>
          ))}
        </div>
        <p className="swish-hint">{KIND_LABEL[kind]} <InfoTip label={`About ${KIND_LABEL[kind].toLowerCase()}`}>{kind === "payment" ? "A fictional test payer pays the merchant test alias." : "The merchant test alias pays out to a fixed fictional test payee."}</InfoTip></p>
        <div className="swish-fields">
          <div className="search-field">
            <label htmlFor="swish-amount">Amount (SEK, at least 0.01)</label>
            <div className="input-wrap"><input id="swish-amount" inputMode="decimal" autoComplete="off" value={amount} disabled={locked} onChange={(e) => { setAmount(e.target.value); setAmountError(null); }} aria-invalid={amountError ? true : undefined} aria-describedby={amountError ? "swish-amount-error" : undefined} /></div>
            {amountError && <p id="swish-amount-error" className="swish-error" role="alert">{amountError}</p>}
          </div>
          <div className="category-field">
            <label htmlFor="swish-scenario">Scenario</label>
            <select id="swish-scenario" value={scenario} disabled={locked} onChange={(e) => setScenario(e.target.value as SwishScenario)}>
              <option value="success">Simulate success</option>
              <option value="error">Simulate an error</option>
            </select>
          </div>
        </div>
        <ActionButton type="submit" disabled={!available || creating}>{creating ? "Creating…" : pendingRequest ? "Retry same request" : `Create test ${kind}`}</ActionButton>
        {pendingRequest && !creating && <button type="button" className="clear-link" onClick={() => { setPendingRequest(null); setNotice(null); }}>Discard this unconfirmed request and start over</button>}
      </form>

      <div aria-live="polite">{notice && <p className={notice.tone === "error" ? "swish-error" : "filter-notice"} role={notice.tone === "error" ? "alert" : "status"}>{notice.text}</p>}</div>

      {current && (
        <section className="swish-result" aria-labelledby="swish-result-heading" aria-live="polite">
          <h2 id="swish-result-heading">{KIND_LABEL[current.kind]}</h2>
          <p className={`swish-status status-${current.status.toLowerCase()}`}>{statusText(current)}</p>
          {pollNote && <p className="filter-notice" role="status">{pollNote}</p>}
          <dl>
            <dt>Provider status</dt><dd>{current.status}</dd>
            <dt>Amount</dt><dd>{formatOre(current.amountOre)} (test)</dd>
            <dt>Scenario</dt><dd>{current.scenario}</dd>
            <dt>Provider id</dt><dd><code>{current.upstreamId}</code></dd>
            <dt>Request id</dt><dd><code>{current.id}</code></dd>
            {current.paymentReference && (<><dt>Payment reference</dt><dd><code>{current.paymentReference}</code></dd></>)}
            {current.errorCode && (<><dt>Error code</dt><dd><code>{current.errorCode}</code></dd></>)}
            {current.errorMessage && (<><dt>Error message</dt><dd>{current.errorMessage}</dd></>)}
            <dt>Callback received</dt><dd>{current.callbackReceived ? "Yes (notification only)" : "No"}</dd>
            <dt>Last updated</dt><dd>{current.updatedAt}</dd>
          </dl>
          <ActionButton type="button" onClick={checkStatus} disabled={checking}>{checking ? "Checking…" : "Check status"}</ActionButton>
        </section>
      )}

      {history.length > 0 && (
        <section className="swish-history" aria-labelledby="swish-history-heading">
          <h2 id="swish-history-heading">Created in this session</h2>
          <ul>{history.map((tx) => (
            <li key={tx.id}><button type="button" className="swish-history-item" onClick={() => setCurrent(tx)}>{KIND_LABEL[tx.kind]} · {formatOre(tx.amountOre)} · {tx.status}</button></li>
          ))}</ul>
        </section>
      )}
    </main>
  );
}
