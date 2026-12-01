"use client";

import { AccountRemovalControls } from "./account-removal-controls";
import { ProfileAvatar } from "./profile-avatar";
import { AccountLocationSettings } from "./profile-location";
import Link from "next/link";
import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Booking, DemoUser, Notification } from "@demo/contracts";
import { MyListings } from "./account-listings";
import { AccountGuard } from "./account-guard";
import { WalletPanel, type WalletSummary } from "./wallet-panel";
import { InfoTip } from "./info-tip";
import { ownerAmount, ownerFeeLine } from "./account-dashboard-pricing";
import { errorMessage, formatTimestamp } from "./account-format";
import { canCancel, canComplete, canDecide, declinedNote, RENTER_PENDING_TIP, refundLines, formatOre, ownerNote, paymentLabel, statusLabel, walletSignature } from "../lib/booking-ui";
import { bookingTiming, isOngoingBooking, responseDeadlineTime, responseTimeLeft, accountRequestSections, buildAccountOverview, accountToday, accountBookingGroups, accountPriorityList, bookingRole, bookingTab, initialAccountTab, initialAccountRole, parseRequestsQuery, parseTab, requestsHref, ACCOUNT_ROLE_LABEL, ACCOUNT_TAB_LABEL, type AccountGroupKey, type AccountRole, type AccountTab } from "../lib/account-overview";
import { focusAccountRequest } from "../lib/account-request-focus";
import { marketRequest } from "../lib/market-client";
import { AccountSkeleton } from "./account-skeleton";
import styles from "./account-ui.module.css";
import d from "./account-dashboard.module.css";

const tone = (t: string) => (t === "ok" ? styles.ok : t === "bad" ? styles.bad : "");

const json = { "content-type": "application/json" };
const RequestClock = createContext<number | null>(null);

function ResponseDeadline({ value }: { value: string | null }) {
  const now = useContext(RequestClock);
  const valid = responseDeadlineTime(value) !== null;
  return valid ? <time dateTime={value!} title={`Response deadline: ${formatTimestamp(value!)}`} data-response-countdown="">{responseTimeLeft(value, now)}</time> : <span data-response-countdown="">{responseTimeLeft(value, now)}</span>;
}

type Act = (id: string, action: "approve" | "decline" | "cancel" | "complete") => void;
type Overview = ReturnType<typeof buildAccountOverview>;
type LeadKind = Overview["lead"]["kind"];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function formatDay(iso: string, withYear: boolean): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });
}

/** Calendar dates as <time> elements; the year only when it is not the current one. */
function Dates({ start, end, today }: { start: string; end: string; today: string }) {
  const year = today.slice(0, 4);
  const withYear = start.slice(0, 4) !== year || end.slice(0, 4) !== year;
  if (start === end) return <time dateTime={start}>{formatDay(start, withYear)}</time>;
  return <><time dateTime={start}>{formatDay(start, withYear)}</time>{"\u2013"}<time dateTime={end}>{formatDay(end, withYear)}</time></>;
}


/** Name the counterparty, not a repetitive or misleading "Your request" role label. */
function Role({ b, userId }: { b: Booking; userId: string }) {
  const renting = b.renter.id === userId;
  return <span className={d.role} data-booking-role={renting ? "renter" : "owner"}><span>{renting ? `Owner ${b.owner.name}` : `Renter ${b.renter.name}`}</span></span>;
}

/** Badge only when the payment needs a look or a refund happened; a normal paid row says nothing extra. */
function paymentWorthShowing(b: Booking): boolean {
  return !paymentLabel(b).startsWith("Paid");
}

function amountFor(b: Booking, userId: string): { label: string; ore: number } | null {
  if (b.renter.id === userId) return { label: "Total", ore: b.totalOre };
  return ownerAmount(b, userId);
}

function statusTone(b: Booking): string {
  return statusLabel(b) === "Confirmed" ? styles.ok : b.status === "payment_failed" ? styles.bad : "";
}
function paymentTone(b: Booking): string {
  return paymentLabel(b).startsWith("Paid") ? styles.ok : b.paymentStatus === "failed" || b.status === "payment_failed" ? styles.bad : "";
}

/** The renter's own pending request opens its detail page; the editor and money live there. */
const requestDetailHref = (id: string) => `/account/requests/${id}`;

function BookingRow({ b, userId, today, busy, act, detail = false }: { b: Booking; userId: string; today: string; busy: string | null; act: Act; detail?: boolean }) {
  const renting = b.renter.id === userId;
  const note = ownerNote(b, userId);
  const amount = amountFor(b, userId);
  const fee = ownerFeeLine(b, userId);
  // Only the renter sees how they paid or were refunded; the owner sees status, net earnings and actions.
  const refunds = detail && renting ? refundLines(b) : [];
  const timing = bookingTiming(b, today);
  // Renter breakdown of the persisted charge; the owner sees only their own fee, never the renter's split.
  const breakdown = !detail ? [] : renting
    ? [paymentLabel(b), b.walletAppliedOre > 0 ? `${b.status === "pending_payment" || b.status === "pending_approval" ? "Balance reserved" : "Wallet used"} ${formatOre(b.walletAppliedOre)}` : "", b.swishAmountOre > 0 ? `Swish test ${formatOre(b.swishAmountOre)}` : "", b.walletReturnedOre > 0 ? `Returned to wallet ${formatOre(b.walletReturnedOre)}` : ""].filter(Boolean)
    : fee ? [fee] : [];
  return (
    <li id={`booking-${b.id}`} data-booking-id={b.id} className={d.row} tabIndex={-1}>
      <div className={d.rowMain}>
        <Role b={b} userId={userId} />
        <h4><Link href={`/listings/${b.listingId}`}>{b.listingTitle}</Link></h4>
        {b.note?.trim() ? (b.note.trim().length <= NOTE_INLINE_MAX
          ? <p className={d.note} data-booking-note=""><span className={d.noteLabel}>{renting ? "Your note" : "Note from renter"}:</span> {b.note.trim()}</p>
          : <details className={d.details} data-booking-note=""><summary>{renting ? "Your note" : "Note from renter"}</summary><p className={d.note}>{b.note.trim()}</p></details>) : null}
        <p className={d.rowWhen}><Dates start={b.startDate} end={b.endDate} today={today} /> · {plural(b.days, "day", "days")}{timing ? <> · <span>{timing}</span></> : null}</p>
        <p className={d.badges}>
          {isOngoingBooking(b, today) ? null : <span className={`hd-badge ${d.badge} ${statusTone(b)}`}>{statusLabel(b)}</span>}
          {renting && paymentWorthShowing(b) ? <span className={`hd-badge ${d.badge} ${paymentTone(b)}`}>{paymentLabel(b)}</span> : null}
          {amount ? <span className={d.amount} data-booking-amount={renting ? "renter-total" : "owner-net"}>{amount.label} <strong>{formatOre(amount.ore)}</strong>{!renting && note && b.status !== "pending_approval" ? <InfoTip label="About your earnings">{note}</InfoTip> : null}</span> : null}
        </p>
        {refunds.map((line) => <small key={line}>{line}</small>)}
        {b.status === "pending_approval" ? <small className={d.withTip}><ResponseDeadline value={b.holdExpiresAt} /><InfoTip label="About this request">{renting ? RENTER_PENDING_TIP : note ?? "Funded request waiting for your decision."}</InfoTip></small> : null}
        {b.status === "pending_payment" ? <small>Waiting for payment confirmation. Not confirmed until paid.</small> : null}
        {b.status === "declined" ? <small className={d.withTip}>Not confirmed. The dates were not reserved.<InfoTip label="About this declined request">{renting ? declinedNote(b, true) : OWNER_DECLINED_NOTE}</InfoTip></small> : null}
        {breakdown.length > 0 ? <details className={d.details}><summary>Payment details</summary><p>{breakdown.join(" · ")}</p></details> : null}
      </div>
      <div className={styles.actions}>
        {canDecide(b, userId) ? (
          <>
            <button type="button" className="hd-btn hd-btn--secondary" disabled={busy !== null} onClick={() => act(b.id, "approve")}>{busy === b.id + "approve" ? "Approving…" : "Approve"}</button>
            <button type="button" className="hd-btn hd-btn--outline" disabled={busy !== null} onClick={() => act(b.id, "decline")}>{busy === b.id + "decline" ? "Declining…" : "Decline"}</button>
          </>
        ) : null}
        {renting && b.status === "pending_approval" ? <Link className="hd-btn hd-btn--outline" href={requestDetailHref(b.id)} data-view-request="">View request</Link> : null}
        {canCancel(b, userId) ? (
          <button type="button" className="hd-btn hd-btn--outline" disabled={busy !== null} onClick={() => act(b.id, "cancel")}>{busy === b.id + "cancel" ? "Cancelling…" : "Cancel request"}</button>
        ) : null}
        {canComplete(b, userId) ? (
          <button type="button" className="hd-btn hd-btn--secondary" disabled={busy !== null} onClick={() => act(b.id, "complete")}>{busy === b.id + "complete" ? "Completing…" : "Complete demo rental"}</button>
        ) : null}
        {renting && (b.status === "declined" || b.status === "expired" || b.status === "payment_failed") ? <Link className="hd-btn hd-btn--outline" href={`/listings/${b.listingId}#related-heading`}>Explore similar items</Link> : null}
      </div>
    </li>
  );
}

function LeadBooking({ b, userId, today }: { b: Booking; userId: string; today: string }) {
  const timing = bookingTiming(b, today);
  return <div className={d.leadBooking}>
    <Role b={b} userId={userId} />
    <p className={d.leadItem}>{b.listingTitle}</p>
    {b.status === "pending_approval" ? <p><ResponseDeadline value={b.holdExpiresAt} /></p> : null}
    <p className={d.leadDates}><Dates start={b.startDate} end={b.endDate} today={today} />{timing ? <span> · {timing}</span> : null}</p>
    <p className={d.badges}>{isOngoingBooking(b, today) ? null : <span className={`hd-badge ${d.badge} ${statusTone(b)}`}>{statusLabel(b)}</span>}{b.renter.id === userId && paymentWorthShowing(b) ? <span className={`hd-badge ${d.badge} ${paymentTone(b)}`}>{paymentLabel(b)}</span> : null}</p>
  </div>;
}

/** The one dominant card. Its single black button is the only primary action on the default view. */
function FocusCard({ overview, userId, today, wallet, previewIds, busy, act, reveal }: { overview: Overview; userId: string; today: string; wallet: WalletSummary; previewIds: ReadonlySet<string>; busy: string | null; act: Act; reveal: (hash: string) => void }) {
  const { lead } = overview;
  const b = lead.booking;
  // The lead row is in the two-row preview, or on the full list.
  const target = b ? (previewIds.has(b.id) ? `#booking-${b.id}` : `${requestsHref("all", "all", bookingTab(b, today))}#booking-${b.id}`) : "#bookings";
  const directDecision = lead.kind === "approvals" && overview.approvals.length === 1 && b && canDecide(b, userId);
  const copy: Record<LeadKind, { eyebrow: string; title: string; text: ReactNode; tip?: string; cta: string; href: string }> = {
    approvals: { eyebrow: "Needs your decision", title: lead.count === 1 ? "1 request to approve" : `${lead.count} requests to approve`, text: null, tip: "Approving declines and refunds other funded requests for these dates (simulated). Earnings stay pending until you complete the rental.", cta: "Review request", href: target },
    "payment-check": { eyebrow: "Payment to check", title: "Payment not confirmed yet", text: "Not shown as paid until confirmed.", tip: "Status updates here automatically.", cta: "View request", href: target },
    upcoming: { eyebrow: "Confirmed bookings", title: b && b.startDate <= today ? "Ongoing booking" : lead.count === 1 ? "1 upcoming booking" : `${lead.count} confirmed bookings`, text: null, cta: "View booking", href: target },
    waiting: { eyebrow: "Waiting for a reply", title: lead.count === 1 ? "1 request waiting" : `${lead.count} requests waiting`, text: null, tip: "Nothing to do; the owner will reply.", cta: "View request", href: b && b.status === "pending_approval" && b.renter.id === userId ? requestDetailHref(b.id) : target },
    earnings: { eyebrow: "Pending earnings", title: `${formatOre(overview.pendingEarningsOre)} pending`, text: "Not withdrawable yet.", tip: "Complete the demo rental to move earnings to your demo wallet.", cta: b ? "View rental" : "See your rentals", href: target },
    wallet: { eyebrow: "Demo wallet", title: `${formatOre(wallet.balanceOre ?? 0)} available`, text: "Demo money.", tip: "Fictional balance for your next checkout.", cta: "Browse the catalogue", href: "/#catalogue" },
    empty: { eyebrow: "All caught up", title: "Nothing needs you right now", text: "Find something to rent, or list an item of your own to lend.", cta: "Browse the catalogue", href: "/#catalogue" },
  };
  const c = copy[lead.kind];
  const internal = c.href.startsWith("#");
  return <article className={d.focus} data-account-priority={lead.kind} aria-labelledby="account-focus-title">
    <p className={`${d.eyebrow} ${d.withTip}`}>{c.eyebrow}{c.tip ? <InfoTip label={`About: ${c.eyebrow}`}>{c.tip}</InfoTip> : null}</p>
    <h3 id="account-focus-title" className={d.focusTitle}>{c.title}</h3>
    {b ? <LeadBooking b={b} userId={userId} today={today} /> : null}
    {c.text ? <p className={d.focusText}>{c.text}</p> : null}
    <div className={d.focusActions}>
      {directDecision && b ? <>
        <button type="button" className="hd-btn hd-btn--primary" disabled={busy !== null} onClick={() => act(b.id, "approve")}>{busy === b.id + "approve" ? "Approving…" : "Approve"}</button>
        <button type="button" className="hd-btn hd-btn--outline" disabled={busy !== null} onClick={() => act(b.id, "decline")}>{busy === b.id + "decline" ? "Declining…" : "Decline"}</button>
      </> : internal ? <a className="hd-btn hd-btn--primary" href={c.href} onClick={(event) => { if (c.href.startsWith("#booking-")) { event.preventDefault(); reveal(c.href); } }}>{c.cta}</a> : <Link className="hd-btn hd-btn--primary" href={c.href}>{c.cta}</Link>}
      {lead.kind === "empty" ? <Link className="hd-btn hd-btn--outline" href="/create">Create listing</Link> : null}
    </div>
  </article>;
}

function Tile({ label, value, sub, href }: { label: string; value: ReactNode; sub: ReactNode; href: string }) {
  return <a className={d.tile} href={href}><span className={d.tileLabel}>{label}</span><span className={d.tileValue}>{value}</span><span className={d.tileSub}>{sub}</span></a>;
}

function Preview<T>({ items, limit, render, more }: { items: readonly T[]; limit: number; render: (item: T) => ReactNode; more: (hidden: number) => string }) {
  const shown = items.slice(0, limit), hidden = items.slice(limit);
  return <>
    <ul className={styles.list}>{shown.map(render)}</ul>
    {hidden.length > 0 ? <details className={d.fold}><summary>{more(hidden.length)}</summary><ul className={styles.list}>{hidden.map(render)}</ul></details> : null}
  </>;
}

const REQUESTS_PATH = "/account/requests";
const PREVIEW_LIMIT = 2;
/** Fired after any successful booking action, so other UI showing actionable approvals can refresh. */
const APPROVALS_CHANGED_EVENT = "booking-approvals-changed";
/** Short request notes sit under the title; longer ones fold into a details toggle. */
const NOTE_INLINE_MAX = 140;

/** Owner wording for a declined request: no refund amounts or payment method of the renter. */
const OWNER_DECLINED_NOTE = "You declined this, or it was declined when you approved another request for the same dates. Payment is returned to the renter.";

const ACTION_DONE = { approve: "Approved", decline: "Declined", cancel: "Cancelled", complete: "Completed" } as const;

function Dashboard({ userId, name, view, user }: { userId: string; name: string; view: "overview" | "requests"; user?: DemoUser }) {
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [notes, setNotes] = useState<Notification[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // Identical server/first-client output. One page clock, not one timer per row.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const update = () => setNow(Date.now());
    const visible = () => { if (document.visibilityState === "visible") update(); };
    update();
    const timer = window.setInterval(visible, 60_000);
    document.addEventListener("visibilitychange", visible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, []);
  const alive = useRef(true);
  const ctl = useRef<AbortController | null>(null);
  const bookingsRef = useRef<Booking[] | null>(null);
  const polling = useRef(false);
  // Monotonic read generation: a read may apply only if no newer read or action started after it.
  const readGen = useRef(0);
  const acting = useRef(false);

  const apply = useCallback((list: Booking[]) => { bookingsRef.current = list; setBookings(list); }, []);

  /** Authoritative reload. Resolves true only when bookings and notifications were all re-read. */
  const load = useCallback(async (signal: AbortSignal): Promise<boolean> => {
    const gen = ++readGen.current;
    try {
      const [b, n] = await Promise.all([
        marketRequest<{ items: Booking[] }>("/bookings", { signal }),
        marketRequest<{ items: Notification[] }>("/notifications", { signal }).catch((e) => { if (signal.aborted) throw e; return null; }),
      ]);
      if (signal.aborted || gen !== readGen.current) return false;
      apply(b.items); if (n) setNotes(n.items); setError("");
      return n !== null;
    } catch (e) {
      if (!signal.aborted && gen === readGen.current) setError(errorMessage(e));
      return false;
    }
  }, [apply]);

  const poll = useCallback(async (signal: AbortSignal) => {
    if (polling.current || acting.current) return;
    polling.current = true;
    const gen = ++readGen.current;
    try {
      const [b, n] = await Promise.all([
        marketRequest<{ items: Booking[] }>("/bookings", { signal }),
        marketRequest<{ items: Notification[] }>("/notifications", { signal }),
      ]);
      if (signal.aborted || gen !== readGen.current || acting.current) return;
      const changed = walletSignature(bookingsRef.current ?? []) !== walletSignature(b.items);
      apply(b.items);
      setNotes(n.items);
      if (changed) { setTick((t) => t + 1); window.dispatchEvent(new Event("demo-wallet-change")); }
    } catch { /* keep current state; next poll or Refresh retries */ }
    finally { polling.current = false; }
  }, [apply]);

  useEffect(() => {
    const c = new AbortController();
    ctl.current = c;
    alive.current = true;
    void load(c.signal);
    const id = setInterval(() => { if (document.visibilityState === "visible") void poll(c.signal); }, 10_000);
    return () => { alive.current = false; c.abort(); clearInterval(id); polling.current = false; };
  }, [load, poll, userId]);

  async function refresh() {
    if (!ctl.current || busy) return;
    setBusy("refresh");
    await load(ctl.current.signal);
    if (alive.current) { setBusy(null); setTick((t) => t + 1); }
  }

  function replace(updated: Booking) {
    apply((bookingsRef.current ?? []).map((b) => (b.id === updated.id ? updated : b)));
    setTick((t) => t + 1);
    window.dispatchEvent(new Event("demo-wallet-change"));
  }

  async function act(id: string, action: "approve" | "decline" | "cancel" | "complete") {
    if (busy || acting.current) return;
    const signal = ctl.current?.signal;
    if (!signal || signal.aborted) return;
    acting.current = true;
    readGen.current++; // any poll or load already in flight is now stale
    setBusy(id + action); setError("");
    const live = () => alive.current && !signal.aborted;
    try {
      const updated = await marketRequest<Booking>(`/bookings/${id}/${action}`, { method: "POST", headers: json, body: "{}", signal });
      if (live()) {
        // The response holds only this booking. An approval can also auto-decline and refund overlapping requests,
        // so re-read everything. The POST is never repeated; a failed re-read is reported, not hidden.
        readGen.current++;
        replace(updated);
        // The server changed this booking; let the nav's approvals indicator re-read (it owns its own fetch).
        window.dispatchEvent(new Event(APPROVALS_CHANGED_EVENT));
        const fresh = await load(signal);
        if (live()) {
          if (fresh) { setTick((t) => t + 1); window.dispatchEvent(new Event("demo-wallet-change")); }
          else setError(`${ACTION_DONE[action]}, but the lists could not be refreshed. Other requests may have changed; use Refresh before relying on this page.`);
        }
      }
    } catch (e) {
      if (live()) {
        setError(errorMessage(e));
        // The POST outcome is unknown (the response may have been lost after commit). Read, never re-POST, and re-read everything.
        try {
          const cur = await marketRequest<Booking>(`/bookings/${id}`, { signal });
          if (live()) {
            readGen.current++; replace(cur);
            const fresh = await load(signal);
            if (live()) setError(fresh ? errorMessage(e) : `${errorMessage(e)} The lists could not be refreshed; use Refresh before relying on this page.`);
          }
        } catch { /* keep the original error visible */ }
      }
    }
    acting.current = false;
    if (alive.current && !signal.aborted) setBusy(null);
  }

  async function markRead(id: string) {
    if (busy) return;
    setBusy("n" + id);
    try {
      await marketRequest<{ ok: boolean }>(`/notifications/${id}/read`, { method: "POST", headers: json, body: "{}", signal: ctl.current?.signal });
      if (alive.current) setNotes((l) => l.map((x) => (x.id === id ? { ...x, readAt: new Date().toISOString() } : x)));
    } catch (e) { if (alive.current) setError(errorMessage(e)); }
    if (alive.current) setBusy(null);
  }


  const [wallet, setWallet] = useState<WalletSummary>({ status: "loading", balanceOre: null });
  const today = accountToday();
  const walletBalance = wallet.status === "ready" ? wallet.balanceOre : null;
  const overview = useMemo(() => (bookings ? buildAccountOverview({ bookings, userId, today, balanceOre: walletBalance }) : null), [bookings, userId, today, walletBalance]);
  // Each booking is listed once, in the most relevant group; the overview shows the first two relevant ones.
  const groups = useMemo(() => (overview && bookings ? accountBookingGroups(overview, bookings, userId) : []), [overview, bookings, userId]);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  // Requests are split by direction; only confirmed Bookings have a role switch.
  const ordered = useMemo(() => (overview && bookings ? accountPriorityList(overview, bookings, userId) : []), [overview, bookings, userId]);
  const autoTab = overview && bookings ? initialAccountTab(overview, bookings, userId) : "requests";
  const [tabChoice, setTabChoice] = useState<AccountTab | null>(null);
  const tab: AccountTab = tabChoice ?? autoTab;
  const tabCount = (t: AccountTab) => ordered.filter((b) => bookingTab(b, today) === t).length;
  // Overview: a short Requests list (no switch), then Bookings (confirmed only) with the one I'm renting / Renting from me switch.
  const requestRows = ordered.filter((b) => bookingTab(b, today) === "requests");
  const bookingRows = ordered.filter((b) => bookingTab(b, today) === "bookings");
  const historyRows = ordered.filter((b) => bookingTab(b, today) === "history");
  const [roleChoice, setRoleChoice] = useState<AccountRole | null>(null);
  const previewRole: AccountRole = roleChoice ?? (overview ? initialAccountRole(bookingRows, overview, userId) : "renting");
  // Full list: freeze the first automatic tab so an approval moving a row between tabs never flips what the user is looking at.
  useEffect(() => { if (overview && tabChoice === null) setTabChoice(autoTab); }, [overview, tabChoice, autoTab]);
  const requestSections = accountRequestSections(requestRows, userId).filter((g) => g.items.length > 0);
  const requestShown = requestSections.flatMap((g) => g.items.slice(0, PREVIEW_LIMIT));
  const previewRows = bookingRows.filter((b) => bookingRole(b, userId) === previewRole);
  const confirmedPreview = previewRows.slice(0, PREVIEW_LIMIT);
  const bookingSections = [
    { key: "ongoing", title: "Ongoing bookings", items: confirmedPreview.filter((b) => b.startDate <= today) },
    { key: "upcoming", title: "Upcoming bookings", items: confirmedPreview.filter((b) => b.startDate > today) },
  ].filter((g) => g.items.length > 0);
  const previewShown = [...requestShown, ...confirmedPreview];
  const loaded = bookings !== null && overview !== null;
  const refreshButton = <button type="button" className="hd-btn hd-btn--outline hd-btn--sm" disabled={busy !== null} onClick={refresh}>{busy === "refresh" ? "Refreshing…" : "Refresh"}</button>;
  const previewKey = previewShown.map((b) => b.id).join();
  const previewIds = useMemo(() => new Set(previewKey ? previewKey.split(",") : []), [previewKey]);
  // Full list: tab, role and status filters live in the URL (?tab=&role=&show=) so links open the right slice.
  const [query, setQuery] = useState<{ role: AccountRole | "all"; show: AccountGroupKey | "all" }>({ role: "all", show: "all" });
  useEffect(() => {
    if (view !== "requests") return;
    setQuery(parseRequestsQuery(window.location.search));
    const t = parseTab(window.location.search);
    if (t) setTabChoice(t);
  }, [view]);
  const setFilters = (next: { role: AccountRole | "all"; show: AccountGroupKey | "all" }, nextTab: AccountTab = tab) => {
    setQuery(next); setTabChoice(nextTab);
    window.history.replaceState(window.history.state, "", requestsHref(next.role, next.show, nextTab) + window.location.hash);
  };
  const tabGroups = useMemo(() => groups.map((g) => ({ ...g, items: g.items.filter((b) => bookingTab(b, today) === tab) })).filter((g) => g.items.length > 0), [groups, tab, today]);
  const roleGroups = useMemo(() => tabGroups.map((g) => ({ ...g, items: query.role === "all" ? g.items : g.items.filter((b) => bookingRole(b, userId) === query.role) })).filter((g) => g.items.length > 0), [tabGroups, query.role, userId]);
  const roleTotal = roleGroups.reduce((n, g) => n + g.items.length, 0);
  const tabTotal = tabGroups.reduce((n, g) => n + g.items.length, 0);
  const roleCount = (role: AccountRole) => tabGroups.reduce((n, g) => n + g.items.filter((b) => bookingRole(b, userId) === role).length, 0);
  // A status whose group emptied (after an approval, say) shows All instead of nothing.
  const activeFilter = query.show !== "all" && roleGroups.some((g) => g.key === query.show) ? query.show : "all";
  const filteredGroups = roleGroups.filter((g) => activeFilter === "all" || g.key === activeFilter);
  const visibleGroups = tab === "requests"
    ? accountRequestSections(filteredGroups.flatMap((g) => g.items), userId).filter((g) => g.items.length > 0).map((g) => ({ ...g, fold: false }))
    : filteredGroups;
  const tabButtons = (onPick: (t: AccountTab) => void) => (
    <div className={d.tabs} role="group" aria-label="Requests or bookings" data-account-tabs="">
      {(["requests", "bookings", "history"] as const).map((t) => (
        <button key={t} type="button" className={d.tab} aria-pressed={tab === t} onClick={() => onPick(t)}>{ACCOUNT_TAB_LABEL[t]} <span className={d.filterCount}>{tabCount(t)}</span></button>
      ))}
    </div>
  );
  const waitingOnly = overview ? overview.waiting.filter((b) => !overview.approvals.some((a) => a.id === b.id)).length : 0;
  const unread = notes.filter((n) => !n.readAt).length;
  // While the first wallet load is pending, an otherwise empty overview would be premature.
  const overviewReady = overview !== null && !(overview.lead.kind === "empty" && wallet.status === "loading");
  const nextUpcoming = overview?.upcoming[0];
  const loadFailed = bookings === null && error !== "";
  // Arriving with #booking-<id> (or after the first load): unfold and show that row once.
  const revealed = useRef(false);
  const revealCleanup = useRef<(() => void) | null>(null);
  const reveal = (hash: string) => {
    revealCleanup.current?.();
    revealCleanup.current = focusAccountRequest(hash);
  };
  useEffect(() => () => revealCleanup.current?.(), []);
  useEffect(() => {
    if (revealed.current || bookings === null) return;
    revealed.current = true;
    reveal(window.location.hash);
  }, [bookings]);

  const renderNote = (n: Notification) => (
    <li key={n.id} className={styles.card}>
      <div>
        <h4>{n.title}{n.readAt ? null : <span className={`hd-badge ${styles.badge}`}>New</span>}</h4>
        <small>{n.body} · {formatTimestamp(n.createdAt)}</small>
      </div>
      {n.readAt ? null : <button type="button" className="hd-btn hd-btn--outline hd-btn--sm" disabled={busy !== null} onClick={() => markRead(n.id)}>Mark read</button>}
    </li>
  );

  const list = bookings === null || !overview ? (loadFailed ? <p className={styles.muted}>Bookings could not be loaded. Use Refresh to try again.</p> : <p role="status" className={styles.muted}>Loading bookings…</p>) : total === 0 ? (
    <p className={styles.muted}>No bookings yet. <Link href="/#catalogue">Browse the catalogue</Link>.</p>
  ) : (
    <>
      {tabButtons((t) => setFilters({ role: "all", show: "all" }, t))}
      {tab === "bookings" ? <div className={d.filters} role="group" aria-label="Whose bookings" data-role-filter="">
        {([["all", "All", tabTotal], ["renting", ACCOUNT_ROLE_LABEL.renting, roleCount("renting")], ["owner", ACCOUNT_ROLE_LABEL.owner, roleCount("owner")]] as const).map(([key, title, n]) => (
          <button key={key} type="button" className={d.filter} aria-pressed={query.role === key} onClick={() => setFilters({ role: key, show: query.show })}>{title} <span className={d.filterCount}>{n}</span></button>
        ))}
      </div> : null}
      <div className={d.filters} role="group" aria-label="Show bookings" data-status-filter="">
        {[{ key: "all" as const, title: "All", n: roleTotal }, ...roleGroups.map((g) => ({ key: g.key, title: g.title, n: g.items.length }))].map((f) => (
          <button key={f.key} type="button" className={d.filter} aria-pressed={activeFilter === f.key} onClick={() => setFilters({ role: query.role, show: f.key })}>{f.title} <span className={d.filterCount}>{f.n}</span></button>
        ))}
      </div>
      {roleTotal === 0 ? <p className={styles.muted}>No bookings here. <button type="button" className={d.linkButton} onClick={() => setFilters({ role: "all", show: "all" })}>Show all</button></p> : null}
      <div className={styles.groups}>
        {visibleGroups.map((g) => {
          const items = <ul className={d.rows}>{g.items.map((b) => <BookingRow key={b.id} b={b} userId={userId} today={today} busy={busy} act={act} detail />)}</ul>;
          return g.fold && activeFilter === "all" ? (
            <details key={g.key} className={styles.group}>
              <summary><h3 id={`bk-${g.key}`}>{g.title} <span className={styles.count}>({g.items.length})</span></h3></summary>
              {items}
            </details>
          ) : (
            <section key={g.key} className={styles.group} aria-labelledby={`bk-${g.key}`}>
              <h3 id={`bk-${g.key}`}>{g.title} <span className={styles.count}>({g.items.length})</span></h3>
              {items}
            </section>
          );
        })}
      </div>
    </>
  );

  if (view === "requests") {
    return (
      <RequestClock value={now}>
        <header className={d.head}>
          <div>
            <p className={d.back}><Link href="/account">← Your account</Link></p>
            <h1>Requests &amp; bookings{total > 0 ? <span className={d.headCount}> ({total})</span> : null}</h1>
            <p>Requests to review, requests you sent, confirmed bookings and rental history.</p>
          </div>
          <p className={d.headLinks}><button type="button" className="hd-btn hd-btn--outline hd-btn--sm" disabled={busy !== null} onClick={refresh}>{busy === "refresh" ? "Refreshing…" : "Refresh"}</button></p>
        </header>
        <div className={d.body}>
          {error ? <p role="alert" className={styles.error}>{error}</p> : null}
          <section id="requests" className={styles.section} aria-labelledby="bk" tabIndex={-1}>
            <h2 id="bk" className={d.srOnly}>All requests and bookings</h2>
            {list}
          </section>
        </div>
      </RequestClock>
    );
  }

  return (
    <RequestClock value={now}>
      <header className={d.head}>
        <div className={d.identity}>
          <ProfileAvatar id={userId} name={name} size="lg" />
          <div>
            <h1>Your account</h1>
            <p className={d.withTip}>Signed in as <strong>{name}</strong>.<InfoTip label="About this demo account">Fictional balances. Swish uses the test simulator. Notifications show here only, not by email or SMS.</InfoTip></p>
          </div>
        </div>
      </header>
      <nav className={d.nav} aria-label="Account sections">
        <ul>
          <li><a href="#account-overview">Overview</a></li>
          <li><a href={requestRows.length > 0 ? "#requests" : "#bookings"}>Requests &amp; bookings{overview && overview.approvals.length > 0 ? <span className={d.navCount} aria-label={`, ${plural(overview.approvals.length, "needs", "need")} approval`}>{overview.approvals.length}</span> : null}</a></li>
          <li><a href="#account-listings">My listings</a></li>
          <li><a href="#account-wallet">Wallet</a></li>
          <li><a href="#account-history">History{unread > 0 ? <span className={d.navCount} aria-label={`, ${unread} unread`}>{unread}</span> : null}</a></li>
        </ul>
      </nav>
      <div className={d.body}>
        {error ? <p role="alert" className={styles.error}>{error}</p> : null}
        <section id="account-overview" className={d.overview} aria-labelledby="overview-heading" tabIndex={-1}>
          <h2 id="overview-heading" className={d.srOnly}>Overview</h2>
          {loadFailed ? (
            <div className={d.bento}><div className={`${d.focus} ${d.loading}`}>
              <p className={d.eyebrow}>Overview unavailable</p>
              <p className={styles.muted}>Your bookings could not be loaded, so nothing is summarised here yet.</p>
              <div className={d.focusActions}><button type="button" className="hd-btn hd-btn--outline" disabled={busy !== null} onClick={refresh}>{busy === "refresh" ? "Trying again…" : "Try again"}</button></div>
            </div></div>
          ) : !overviewReady || !overview ? (
            <AccountSkeleton label="Loading your overview…" />
          ) : (
            <div className={d.bento}>
              <FocusCard overview={overview} userId={userId} today={today} wallet={wallet} previewIds={previewIds} busy={busy} act={act} reveal={reveal} />
              {/* Counts here come from a successful load, so a zero is confirmed: hide it. The wallet always shows. */}
              <div className={d.tiles} data-summary-tiles="">
              {overview.approvals.length > 0 ? <Tile label="To approve" value={overview.approvals.length} sub="Requests need your decision" href={requestsHref("owner", "approvals", "requests")} /> : null}
              {overview.upcoming.length > 0 ? <Tile label="Bookings" value={overview.upcoming.length} sub={nextUpcoming ? <>Next <Dates start={nextUpcoming.startDate} end={nextUpcoming.startDate} today={today} /></> : "Confirmed dates"} href="#bookings" /> : null}
              {waitingOnly > 0 ? <Tile label="Waiting" value={waitingOnly} sub="Awaiting the owner or payment" href={requestsHref("all", "waiting", "requests")} /> : null}
              <Tile label="Demo wallet"
                value={wallet.status === "ready" ? formatOre(wallet.balanceOre ?? 0) : wallet.status === "error" ? "Unavailable" : "Loading…"}
                sub={<>{wallet.status === "ready" ? "Available" : wallet.status === "error" ? "Open the wallet to retry" : "Checking balance"}{overview.pendingEarningsOre > 0 ? <> · {formatOre(overview.pendingEarningsOre)} pending, not withdrawable</> : null}</>}
                href="#account-wallet" />
              </div>
            </div>
          )}
        </section>
        {loaded && requestRows.length > 0 ? (
          <section id="requests" className={styles.section} aria-labelledby="rq" tabIndex={-1}>
            <h2 id="rq" className={d.srOnly}>Requests</h2>
            {requestSections.map((g, index) => <section key={g.key} aria-labelledby={`rq-${g.key}`} data-request-section={g.key}>
              <h3 id={`rq-${g.key}`}>{g.key === "outgoing" ? "My requests" : g.title} <span className={styles.count}>({g.items.length})</span> {index === 0 ? refreshButton : null}</h3>
              {g.key === "outgoing" ? <p className={styles.muted}>Waiting for a response</p> : null}
              <ul className={d.rows} data-booking-preview="requests">{g.items.slice(0, PREVIEW_LIMIT).map((b) => <BookingRow key={b.id} b={b} userId={userId} today={today} busy={busy} act={act} />)}</ul>
              {g.items.length > PREVIEW_LIMIT ? <p className={d.seeAll}><Link className="hd-btn hd-btn--outline" href={requestsHref(g.role, "all", "requests")} data-see-all-requests={g.key}>See all requests ({g.items.length})</Link></p> : null}
            </section>)}
          </section>
        ) : null}
        <section id="bookings" className={styles.section} aria-labelledby="bk" tabIndex={-1}>
          <h2 id="bk">Bookings{loaded && bookingRows.length > 0 ? <> <span className={styles.count}>({bookingRows.length})</span></> : null}{loaded && requestRows.length > 0 ? null : <> {refreshButton}</>}</h2>
          {!loaded ? (loadFailed ? <p className={styles.muted}>Bookings could not be loaded. Use Refresh to try again.</p> : <p role="status" className={styles.muted}>Loading bookings…</p>) : total === 0 ? (
            <p className={styles.muted}>No bookings yet. <Link href="/#catalogue">Browse the catalogue</Link>.</p>
          ) : (
            <>
              <div className={d.filters} role="group" aria-label="Whose bookings" data-preview-role="">
                {(["renting", "owner"] as const).map((role) => (
                  <button key={role} type="button" className={d.filter} aria-pressed={previewRole === role} onClick={() => setRoleChoice(role)}>{ACCOUNT_ROLE_LABEL[role]} <span className={d.filterCount}>{bookingRows.filter((b) => bookingRole(b, userId) === role).length}</span></button>
                ))}
              </div>
              {previewRows.length > 0
                ? bookingSections.map((g) => <section key={g.key} className={d.previewBlock} aria-labelledby={`booking-preview-${g.key}`} data-booking-date-group={g.key}>
                  <h3 id={`booking-preview-${g.key}`}>{g.title}</h3>
                  <ul className={d.rows} data-booking-preview="bookings">{g.items.map((b) => <BookingRow key={b.id} b={b} userId={userId} today={today} busy={busy} act={act} />)}</ul>
                </section>)
                : <p className={styles.muted}>{previewRole === "renting" ? "No bookings where you rent." : "No bookings of your items."}</p>}
              {previewRows.length > PREVIEW_LIMIT ? <p className={d.seeAll}><Link className="hd-btn hd-btn--outline" href={requestsHref(previewRole, "all", "bookings")} data-see-all-bookings="">See all bookings ({previewRows.length})</Link></p> : null}
              {historyRows.length > 0 ? <p className={d.seeAll}><Link href={requestsHref("all", "all", "history")} data-booking-history="">View rental history ({historyRows.length})</Link></p> : null}
            </>
          )}
        </section>
        <MyListings key={userId} userId={userId} mode="preview" />
        <WalletPanel id="account-wallet" refreshTick={tick} pendingEarningsOre={overview ? overview.pendingEarningsOre : 0} onWalletChange={setWallet} />
        {user && <AccountLocationSettings user={user} />}
        <section id="account-history" className={styles.section} aria-labelledby="history-heading" tabIndex={-1}>
          <h2 id="history-heading">Notifications</h2>
          <div className={d.history}>
            <section className={styles.group} aria-labelledby="nt">
              <h3 id="nt">Notifications {unread > 0 ? <span className={styles.count}>({unread} new)</span> : null}</h3>
              {notes.length === 0 ? <p className={styles.muted}>{loadFailed ? "Notifications could not be loaded. Use Refresh above to try again." : "No notifications."}</p> : <Preview items={notes} limit={3} render={renderNote} more={(n) => `Show ${plural(n, "older notification", "older notifications")}`} />}
            </section>
          </div>
        </section>
        <AccountRemovalControls />
      </div>
    </RequestClock>
  );
}

export function AccountDashboard() {
  return <AccountGuard returnTo="/account" title="Your account" className={d.shell}>{(user) => <Dashboard userId={user.id} name={user.name} user={user} view="overview" />}</AccountGuard>;
}

/** /account/requests: the full list, same data, actions and refresh rules as the overview. */
export function AccountRequests() {
  return <AccountGuard returnTo={REQUESTS_PATH} title="Requests & bookings" className={d.listShell}>{(user) => <Dashboard userId={user.id} name={user.name} view="requests" />}</AccountGuard>;
}
