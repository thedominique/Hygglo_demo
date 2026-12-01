"use client";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { type PaymentChallenge } from "../lib/payment-challenge";
import { createPhonePaymentPoller, phonePaymentTerminal } from "../lib/phone-payment-poll";
import { phoneCredentialFromFragment, phoneRequest, phonePollAction, identityAllowsSimulation, type PhoneCredential } from "../lib/phone-bankid";
import { canShowBankidSimulator, type DemoPaymentOutcome } from "../lib/bankid-simulator";
import { BankidSimulator } from "./bankid-simulator";
import { formatSek } from "./listing-booking-flow";
import { FailureVisual } from "./failure-visual";
import styles from "./phone-payment.module.css";

/* Paid hero only: a tap (not a scroll or drag) on the green header releases a small burst of light dots from the
 * exact pointer position, clipped by the hero's rounded overflow. Decorative: aria-hidden, never blocks gestures,
 * at most MAX_BURSTS alive, each removed by its own timer; reduced motion shows nothing. */
const BURST_DOTS = 18, BURST_MS = 900, MAX_BURSTS = 6, TAP_SLOP = 10, TAP_MS = 600;
type Burst = { id: number; x: number; y: number; dots: { dx: number; dy: number; s: number; d: number }[] };
function useTapBursts() {
  const [bursts, setBursts] = useState<Burst[]>([]);
  const down = useRef<{ id: number; x: number; y: number; t: number } | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const seq = useRef(0);
  useEffect(() => { const live = timers.current; return () => { live.forEach(clearTimeout); live.clear(); }; }, []);
  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) { down.current = e.isPrimary && e.button === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp } : null; }
  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    const start = down.current; down.current = null;
    if (!start || start.id !== e.pointerId || e.timeStamp - start.t > TAP_MS || Math.hypot(e.clientX - start.x, e.clientY - start.y) > TAP_SLOP) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const id = ++seq.current;
    const dots = Array.from({ length: BURST_DOTS }, (_, i) => {
      const a = (i / BURST_DOTS) * Math.PI * 2 + Math.random() * 0.6, r = 28 + Math.random() * 44;
      return { dx: Math.round(Math.cos(a) * r), dy: Math.round(Math.sin(a) * r), s: 3 + Math.round(Math.random() * 4), d: Math.round(Math.random() * 60) };
    });
    setBursts(list => [...list.slice(-(MAX_BURSTS - 1)), { id, x: Math.round(e.clientX - rect.left), y: Math.round(e.clientY - rect.top), dots }]);
    const timer = setTimeout(() => { timers.current.delete(timer); setBursts(list => list.filter(b => b.id !== id)); }, BURST_MS + 100);
    timers.current.add(timer);
  }
  const cancel = () => { down.current = null; };
  const layer = <div className={styles.taps} aria-hidden="true" data-tap-layer>{bursts.map(b => <span key={b.id} className={styles.burst} data-tap-burst style={{ left: b.x, top: b.y }}>
    {b.dots.map((d, i) => <i key={i} style={{ "--dx": `${d.dx}px`, "--dy": `${d.dy}px`, "--s": `${d.s}px`, animationDelay: `${d.d}ms` } as CSSProperties} />)}
  </span>)}</div>;
  return { handlers: { onPointerDown, onPointerUp, onPointerCancel: cancel, onPointerLeave: cancel }, layer };
}

export function PhonePayment() {
  const taps = useTapBursts();
  const [credential, setCredential] = useState<PhoneCredential | null>(null);
  const [state, setState] = useState<PaymentChallenge | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false); // explicit recovery read in flight (feedback only)
  const [autoStartUrl, setAutoStartUrl] = useState<string | null>(null);
  const poller = useRef<ReturnType<typeof createPhonePaymentPoller> | null>(null);
  const [demoOutcome, setDemoOutcome] = useState<DemoPaymentOutcome | null>(null);
  const pendingDemo = useRef<DemoPaymentOutcome | null>(null);
  const outcomeButtons = useRef<Partial<Record<DemoPaymentOutcome, HTMLButtonElement | null>>>({});
  function clearDemo() { pendingDemo.current = null; setDemoOutcome(null); }
  const choice = useRef<"success" | "error" | null>(null);
  const lock = useRef(false);
  const life = useRef<AbortController | null>(null);
  const latest = useRef<PaymentChallenge | null>(null);
  const identityAttempted = useRef(false);
  const resolving = useRef(false); // resolve POST in flight: reads continue so the phone shows the authoritative result without waiting for the POST
  function accept(next: PaymentChallenge) {
    if (phonePaymentTerminal(latest.current)) return;
    latest.current = next; setState(next); if (next.scenario) choice.current = next.scenario;
    if (!canShowBankidSimulator(next, choice.current)) clearDemo();
  }
  useEffect(() => {
    function readFragment() {
      life.current?.abort(); poller.current?.stop(); resolving.current = false; choice.current = null; lock.current = false; identityAttempted.current = false; latest.current = null;
      clearDemo(); setState(null); setAutoStartUrl(null); setBusy(false); setChecking(false); setMessage(null);
      const value = phoneCredentialFromFragment(window.location.hash);
      if (!value) { setCredential(null); setMessage("Link missing or invalid. Scan the QR code from checkout again."); return; }
      setCredential(value);
    }
    readFragment(); window.addEventListener("hashchange", readFragment);
    // Navigation discards only the unsubmitted demo selection, never the submitted scenario latch.
    function restorePage(event: PageTransitionEvent) { if (event.persisted) clearDemo(); }
    window.addEventListener("popstate", clearDemo); window.addEventListener("pageshow", restorePage);
    return () => { window.removeEventListener("hashchange", readFragment); window.removeEventListener("popstate", clearDemo); window.removeEventListener("pageshow", restorePage); };
  }, []);
  useEffect(() => {
    if (!credential) return;
    const ctl = new AbortController(); life.current = ctl;
    const checks = createPhonePaymentPoller({
      read: signal => phoneRequest(resolving.current ? "inspect" : phonePollAction(latest.current), credential, AbortSignal.any([signal, ctl.signal])),
      receive: next => { if (resolving.current && next.status === "waiting") return; accept(next); setMessage(null); setChecking(false); },
      fast: () => resolving.current,
      error: err => { setMessage(err instanceof Error ? err.message : "Couldn't check status. Try again."); setChecking(false); },
    });
    poller.current = checks; checks.refresh();
    return () => { ctl.abort(); checks.stop(); };
  }, [credential]);
  function resumeChecks() { if (!phonePaymentTerminal(latest.current)) poller.current?.refresh(); }
  // Recovery only: a read through the single-flight poller (inspect/collect), never a write.
  function checkAgain() { if (lock.current || checking || phonePaymentTerminal(latest.current)) return; setChecking(true); resumeChecks(); }
  async function identityAction(action: "start" | "cancel") {
    if (!credential || !life.current || lock.current || !state?.identity || state.status !== "waiting") return;
    if (action === "start" && (state.identity.status !== "required" || identityAttempted.current || !("token" in credential))) return;
    poller.current?.suspend(); lock.current = true; setBusy(true); setMessage(null);
    if (action === "start") identityAttempted.current = true;
    const signal = life.current.signal;
    try {
      const next = await phoneRequest(`bankid/${action}`, credential, signal);
      if (!signal.aborted) {
        const { autoStartUrl: url, ...challenge } = "autoStartUrl" in next ? next : { ...next, autoStartUrl: null };
        accept(challenge); setAutoStartUrl(typeof url === "string" ? url : null);
      }
    } catch (err) { if (!signal.aborted) setMessage(err instanceof Error ? err.message : "Result unknown. Tap Check again."); }
    finally { if (!signal.aborted) { lock.current = false; setBusy(false); resumeChecks(); } }
  }
  async function resolve(scenario: "success" | "error") {
    if (!credential || !life.current || lock.current || !latest.current || !identityAllowsSimulation(latest.current) || (choice.current && choice.current !== scenario)) return;
    poller.current?.suspend(); lock.current = true; resolving.current = true; choice.current = scenario; setBusy(true); setMessage(null);
    const signal = life.current.signal;
    const write = phoneRequest("resolve", credential, signal, scenario);
    // A POST that outlasts the grace period gets concurrent inspect reads (never an optimistic status); quick POSTs add no read.
    const grace = setTimeout(() => { if (resolving.current && !signal.aborted) poller.current?.refresh(); }, 500);
    try {
      const next = await write;
      if (!signal.aborted) accept(next);
    } catch (err) { if (!signal.aborted && !phonePaymentTerminal(latest.current)) setMessage(err instanceof Error ? err.message : "Result unknown. Tap Check again."); }
    finally { if (!signal.aborted) { clearTimeout(grace); resolving.current = false; lock.current = false; setBusy(false); poller.current?.suspend(); resumeChecks(); } }
  }
  function selectOutcome(scenario: DemoPaymentOutcome) {
    if (lock.current || pendingDemo.current || !latest.current || !identityAllowsSimulation(latest.current) || (choice.current && choice.current !== scenario)) return;
    if (canShowBankidSimulator(latest.current, choice.current)) {
      pendingDemo.current = scenario; setDemoOutcome(scenario);
    } else void resolve(scenario); // Genuine server-verified identity and idempotent same-choice retries stay separate.
  }
  function cancelDemo() {
    const scenario = pendingDemo.current;
    clearDemo();
    requestAnimationFrame(() => { if (scenario) outcomeButtons.current[scenario]?.focus(); });
  }
  function verifyDemo() {
    const scenario = pendingDemo.current;
    if (!scenario || lock.current || !canShowBankidSimulator(latest.current, choice.current)) { clearDemo(); return; }
    clearDemo(); // Consume synchronously: a stale second click cannot submit another request.
    void resolve(scenario);
  }
  const status = state?.status;
  const identity = state?.identity;
  const needsIdentity = Boolean(identity && identity.status !== "verified");
  const identityContent = identity ? <div data-bankid-status={identity.status}>
    <h2>{identity.status === "verified" ? "BankID TEST identity verified" : identity.status === "required" ? "Verify with BankID (test)" : identity.status === "failed" ? "BankID TEST verification failed" : identity.status === "cancelled" ? "BankID TEST verification cancelled" : identity.status === "expired" ? "BankID TEST verification expired" : identity.status === "unknown" ? "BankID TEST outcome unknown" : "Continue in the BankID test app"}</h2>
    <p>{identity.status === "verified" ? "Not paid yet. Choose a test outcome." : identity.hint === "identity_mismatch" ? "Wrong test identity. Nothing was paid. Go back to checkout." : identity.hint === "device_mismatch" ? "Open this in the browser that started checkout." : ["failed", "cancelled", "expired"].includes(identity.status) ? "Nothing was paid. Go back to checkout." : identity.status === "unknown" || identity.hint === "retry_status" ? "Not verified, not paid. Check status; don't start again." : "Use your BankID test app. Never enter a PIN here."}</p>
    {identity.status === "pending" && identity.hint === "open_app" && !autoStartUrl ? <p>Open the app from the tab that started checkout, or check status there. Don't start again.</p> : null}
  </div> : null;
  const terminal = status && ["paid", "failed", "expired", "cancelled"].includes(status);
  // Presentation only below: a payment-app-like sheet, a full-phone processing view and a green receipt.
  // Phase follows the server state alone; the amount comes solely from state.amountOre.
  const loading = !state && !message; // also before the fragment is read, so first paint never flashes "Unavailable"
  const phase = status === "paid" ? "paid" : status === "processing" ? "processing" : "sheet";
  const statusContent = status === "paid" ? <h2>Test payment verified</h2> : status === "failed" ? <><h2>Test payment unsuccessful</h2><p>Nothing was paid. Try again from checkout.</p></> : status === "expired" || status === "cancelled" ? <><h2>{status === "expired" ? "Demo link expired" : "Request closed"}</h2><p>Go back to checkout. If still waiting, refresh the QR code.</p></> : status === "processing" || status === "unknown" ? <><h2>{status === "unknown" ? "Payment outcome unknown" : "Verifying test payment…"}</h2><p>Not confirmed as paid. Check again soon.</p></> : status === "waiting" ? identityContent ?? <p>Choose a test outcome.</p> : credential ? <p>Checking link…</p> : null;
  const alert = message ? <p className={styles.alert} role="alert">{message}</p> : null;
  // Ordinary waiting/processing polls on its own; a manual check appears only when it can help.
  const needsRecovery = Boolean(message) || status === "unknown" || identity?.status === "unknown" || identity?.hint === "retry_status";
  const recheck = credential && !terminal && !busy && needsRecovery ? <button className={styles.tertiary} disabled={checking} aria-busy={checking} onClick={checkAgain} data-check-again>{checking ? "Checking status…" : "Check again"}</button> : null;
  // Unmodified Swish primary mark (public/integrations/provenance.json): never covered, cropped or recoloured.
  const mark = <picture>
    <source srcSet="/integrations/swish-primary-dark.svg" media="(prefers-color-scheme: dark)" />
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img data-brand-logo src="/integrations/swish-primary-light.svg" alt="" width={420} height={566} decoding="async" draggable={false} />
  </picture>;
  const fine = <div className={styles.fineBlock}>
      <details className={styles.about}>
        <summary>About this demo</summary>
        <p className={styles.fine}>{identity ? "Needs a BankID test app and test identity." : state ? "No Swish or BankID app needed." : "Checkout details load from the server."} Only a verified server result counts as paid. This link shares only the test amount and status.</p>
      </details>
    </div>;
  if (status === "failed") return <main id="main-content" className={styles.main} data-phone-pay data-phase="failed">
    <h1 className="sr-only">Pay</h1>
    <FailureVisual phone><p>Return to checkout to try again.</p></FailureVisual>
    {alert}
    {fine}
  </main>;
  if (demoOutcome && canShowBankidSimulator(state, choice.current) && !busy) return <BankidSimulator outcome={demoOutcome} onVerify={verifyDemo} onCancel={cancelDemo} />;
  if (phase === "paid" && state) return <main id="main-content" className={`${styles.main} ${styles.paidMain}`} data-phone-pay data-phase="paid">
    <section className={styles.receipt} aria-label="Demo payment simulator">
      <h1 className="sr-only">Pay</h1>
      <div className={styles.hero} data-phone-tap-hero {...taps.handlers}>
        {taps.layer}
        <svg className={styles.check} viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="33" /><path d="M22 37.5l9.5 9.5L51 27.5" /></svg>
        <div role="status" aria-live="polite">{statusContent}</div>
      </div>
      <div className={styles.receiptBody}>
        <p className={styles.demo}>Demo only · No money moves</p>
        <div className={styles.receiptCard} data-receipt-card>
          <p className={styles.receiptName}>Dominique demo</p>
          <p className={styles.receiptSub}>Demo rental payment</p>
          <p className={styles.receiptAmount} data-amount>{formatSek(state.amountOre)}</p>
        </div>
        <p className={styles.receiptNote}>Go back to checkout for the status.</p>
        {alert}
      </div>
    </section>
    {/* Unmodified Swish secondary mark, white-text variant for the dark receipt surface (provenance.json). */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img className={styles.receiptMark} data-brand-logo src="/integrations/swish-secondary-dark.png" alt="" width={2000} height={609} decoding="async" draggable={false} />
    {fine}
  </main>;
  if (phase === "processing") return <main id="main-content" className={`${styles.main} ${styles.fullMain}`} data-phone-pay data-phase="processing">
    <section className={styles.processing} aria-label="Demo payment simulator" aria-busy="true">
      <h1 className="sr-only">Pay</h1>
      <p className={styles.demo}>Demo only · No money moves</p>
      <div className={styles.processingMark} aria-hidden="true">{mark}<span className={styles.dots}><i /><i /><i /></span></div>
      <div className={styles.status} role="status" aria-live="polite">{statusContent}</div>
      {alert}
      {recheck}
    </section>
    {fine}
  </main>;
  return <main id="main-content" className={styles.main} data-phone-pay data-phase="sheet">
    <div className={styles.brand} aria-hidden="true">{mark}</div>
    <section className={styles.sheet} aria-label="Demo payment simulator" aria-busy={loading || busy}>
      <p className={styles.demo}>Demo only · No money moves</p>
      <h1 className={styles.title}>Pay</h1>
      <dl className={styles.fields}>
        <div className={styles.field}><dt>Recipient</dt><dd><span className={styles.value}>Dominique demo</span></dd></div>
        <div className={styles.field}><dt>Amount</dt><dd>{state ? <span className={`${styles.value} ${styles.reveal}`} data-amount>{formatSek(state.amountOre)}</span> : loading ? <span className={`${styles.value} ${styles.skeleton}`} data-amount-placeholder><span className="sr-only">Loading amount…</span></span> : <span className={`${styles.value} ${styles.unavailable}`}>Unavailable</span>}</dd></div>
        <div className={styles.field}><dt>Message</dt><dd><span className={styles.value}>Demo rental payment</span></dd></div>
      </dl>
      <div className={styles.status} role="status" aria-live="polite">{statusContent}</div>
      {alert}
      {status === "waiting" && needsIdentity ? <div className={styles.actions} data-bankid-actions>
        {identity?.status === "required" && credential && "token" in credential ? <button className={styles.primary} disabled={busy || identityAttempted.current} onClick={() => void identityAction("start")}>{busy ? "Starting BankID TEST…" : "Start BankID TEST verification"}</button> : null}
        {autoStartUrl && identity?.status === "pending" && identity.hint === "open_app" ? <a className={styles.primary} href={autoStartUrl} rel="noreferrer" referrerPolicy="no-referrer">Open BankID test app</a> : null}
        {identity && ["starting", "pending", "unknown"].includes(identity.status) ? <button className={styles.secondary} disabled={busy} onClick={() => void identityAction("cancel")}>Cancel BankID TEST verification</button> : null}
      </div> : status === "waiting" ? <div className={`${styles.actions} ${styles.choices}`} data-test-outcomes>
        <button className={styles.primary} disabled={busy || (choice.current !== null && choice.current !== "success")} ref={el => { outcomeButtons.current.success = el; }} onClick={() => selectOutcome("success")}>{busy ? "Checking…" : choice.current === "success" ? "Retry successful payment" : "Successful payment"}</button>
        <button className={styles.secondary} disabled={busy || (choice.current !== null && choice.current !== "error")} ref={el => { outcomeButtons.current.error = el; }} onClick={() => selectOutcome("error")}>{choice.current === "error" ? "Retry failed payment" : "Failed payment"}</button>
      </div> : loading ? <div className={`${styles.actions} ${styles.choices}`} aria-hidden="true" data-actions-placeholder data-test-outcomes><span className={styles.placeholderButton}><span className={styles.ghostLabel}>Successful payment</span></span><span className={styles.placeholderButton}><span className={styles.ghostLabel}>Failed payment</span></span></div> : null}
      {recheck}
    </section>
    {fine}
  </main>;
}
